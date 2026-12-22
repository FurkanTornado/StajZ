import {
  DocumentReadError,
  readDocument,
  type DocumentReadErrorReason,
  type DocumentReadLimits,
  type DocumentSecurityNote,
  type SafePreviewContent,
  type UncertainCellInfo,
} from "@stajz/adapter-documents";
import {
  AiPortError,
  supportsTask,
  type OcrPort,
  type StructuredExtractionPort,
  type TaskProfile,
  type VisionReviewPort,
} from "@stajz/ai-core";
import { isFinding } from "@stajz/contracts";
import type {
  AiExecution,
  CommonError,
  DocumentReference,
  Finding,
  TextExtractionResult,
} from "@stajz/contracts";
import { evaluateRule, K_RULE_IDS, type RuleContext, type RuleValues } from "@stajz/rules";
import {
  disabledAiExecution,
  evaluateMRule,
  evaluateMRulesTechnicalError,
  evaluatePRulesNotApplicableForOffice,
  evaluatePRulesTechnicalError,
  isTrustedExecution,
  normalizeVisionFindings,
  systemTechnicalErrorFinding,
} from "./ek1-ai-rules.js";
import {
  EXTRACTABLE_RULE_VALUE_KEYS,
  M_RULE_IDS,
  P_RULE_IDS,
  type FieldConflict,
} from "./field-catalog.js";
import {
  buildUntrustedPlainText,
  extractFieldsFromPreview,
  mergeStructuredExtraction,
  sanitizeLocationForDocument,
  type FieldExtractionResult,
} from "./field-extractor.js";

export interface VerificationAiConfig {
  readonly disabled?: boolean;
  readonly ocr?: OcrPort;
  readonly extraction?: StructuredExtractionPort;
  readonly vision?: VisionReviewPort;
  readonly profiles?: {
    readonly ocr?: TaskProfile;
    readonly extraction?: TaskProfile;
    readonly vision?: TaskProfile;
  };
}

export interface VerifyDocumentInput {
  readonly bytes: Uint8Array;
  readonly document: DocumentReference;
  readonly filename?: string;
  readonly declaredMimeType?: string;
  readonly ruleContext: RuleContext;
  readonly readLimits?: Partial<DocumentReadLimits>;
  readonly ai?: VerificationAiConfig;
  /** Trusted server-recorded upload date/timestamp; never extracted from document text. */
  readonly uploadedAt?: string;
}

export interface VerifiedFinding {
  readonly finding: Finding;
  readonly requiresHumanReview: boolean;
}

export interface VerificationSummary {
  readonly passCount: number;
  readonly issueCount: number;
  readonly uncertainCount: number;
  readonly notApplicableCount: number;
  readonly technicalErrorCount: number;
  readonly blockingRuleIds: readonly string[];
  readonly requiresHumanReview: boolean;
  readonly aiExecutions: readonly AiExecution[];
}

export type VerifyDocumentResult =
  | {
      readonly outcome: "rejected";
      readonly document: DocumentReference;
      readonly error: CommonError;
      readonly reason: DocumentReadErrorReason;
      readonly preview: null;
      readonly extraction: null;
      readonly needsOcr: false;
      readonly findings: readonly [];
      readonly entries: readonly [];
      readonly conflicts: readonly [];
      readonly uncertainCells: readonly [];
      readonly securityNotes: readonly [];
      readonly summary: VerificationSummary;
    }
  | {
      readonly outcome: "completed" | "not_applicable" | "partial_error";
      readonly document: DocumentReference;
      readonly preview: SafePreviewContent;
      readonly extraction: TextExtractionResult;
      readonly needsOcr: boolean;
      readonly findings: readonly Finding[];
      readonly entries: readonly VerifiedFinding[];
      readonly conflicts: readonly FieldConflict[];
      readonly uncertainCells: readonly UncertainCellInfo[];
      readonly securityNotes: readonly DocumentSecurityNote[];
      readonly summary: VerificationSummary;
    };

function emptySummary(): VerificationSummary {
  return {
    passCount: 0,
    issueCount: 0,
    uncertainCount: 0,
    notApplicableCount: 0,
    technicalErrorCount: 0,
    blockingRuleIds: [],
    requiresHumanReview: false,
    aiExecutions: [],
  };
}

function summarize(findings: readonly Finding[]): VerificationSummary {
  let passCount = 0;
  let issueCount = 0;
  let uncertainCount = 0;
  let notApplicableCount = 0;
  let technicalErrorCount = 0;
  const blockingRuleIds: string[] = [];
  const executionKeys = new Set<string>();
  const aiExecutions: AiExecution[] = [];

  for (const finding of findings) {
    switch (finding.status) {
      case "pass": passCount += 1; break;
      case "issue": issueCount += 1; break;
      case "uncertain": uncertainCount += 1; break;
      case "not_applicable": notApplicableCount += 1; break;
      case "technical_error": technicalErrorCount += 1; break;
    }
    if (finding.blocksSubmission) blockingRuleIds.push(finding.ruleId);
    if (finding.aiExecution !== undefined) {
      const key = JSON.stringify(finding.aiExecution);
      if (!executionKeys.has(key)) {
        executionKeys.add(key);
        aiExecutions.push(finding.aiExecution);
      }
    }
  }

  const requiresHumanReview = findings.some(
    (finding) =>
      finding.status === "uncertain" ||
      finding.status === "technical_error" ||
      (finding.sourceType === "ai" && finding.status === "issue"),
  );

  return {
    passCount,
    issueCount,
    uncertainCount,
    notApplicableCount,
    technicalErrorCount,
    blockingRuleIds,
    requiresHumanReview,
    aiExecutions,
  };
}

function toEntries(findings: readonly Finding[]): VerifiedFinding[] {
  return findings.map((finding) => ({
    finding,
    requiresHumanReview:
      finding.status === "uncertain" ||
      finding.status === "technical_error" ||
      (finding.sourceType === "ai" && finding.status === "issue"),
  }));
}

function assertValidFinding(finding: Finding): Finding {
  const ruleId = finding.ruleId;
  if (!isFinding(finding)) {
    throw new Error(`Üretilen bulgu sözleşmeye uymuyor: ${ruleId}`);
  }
  return finding;
}

function buildRuleValuesAndLocations(
  extraction: FieldExtractionResult,
  trustedUploadedAt: string | undefined,
): { values: RuleValues; fieldLocations: Partial<Record<keyof RuleValues, Finding["location"]>> } {
  const values: Record<string, unknown> = {};
  const fieldLocations: Record<string, Finding["location"]> = {};
  const uncertainFields: (keyof RuleValues)[] = [];

  for (const key of EXTRACTABLE_RULE_VALUE_KEYS) {
    const val = extraction.values[key];
    if (val !== undefined) values[key] = val;
    const loc = extraction.fieldLocations[key];
    if (loc !== undefined) fieldLocations[key] = loc;
    if (extraction.uncertainFields.has(key)) uncertainFields.push(key);
  }

  if (trustedUploadedAt !== undefined) {
    values.uploadedAt = trustedUploadedAt;
  }
  if (uncertainFields.length > 0) {
    values.uncertainFields = uncertainFields;
  }
  return {
    values: values as RuleValues,
    fieldLocations: fieldLocations as Partial<Record<keyof RuleValues, Finding["location"]>>,
  };
}

function allActiveRuleIds(): readonly string[] {
  return [...K_RULE_IDS, ...M_RULE_IDS, ...P_RULE_IDS].sort();
}

export async function verifyDocument(input: VerifyDocumentInput): Promise<VerifyDocumentResult> {
  const { document, ruleContext } = input;
  const ruleVersion = ruleContext.profile.version;

  let readResult;
  try {
    readResult = await readDocument(input.bytes, document, {
      ...(input.filename === undefined ? {} : { filename: input.filename }),
      ...(input.declaredMimeType === undefined ? {} : { declaredMimeType: input.declaredMimeType }),
      ...(input.readLimits === undefined ? {} : { limits: input.readLimits }),
    });
  } catch (error) {
    if (error instanceof DocumentReadError) {
      return {
        outcome: "rejected",
        document,
        error: error.error,
        reason: error.reason,
        preview: null,
        extraction: null,
        needsOcr: false,
        findings: [],
        entries: [],
        conflicts: [],
        uncertainCells: [],
        securityNotes: [],
        summary: emptySummary(),
      };
    }
    return {
      outcome: "rejected",
      document,
      error: { code: "internal_error", message: "Belge güvenli biçimde okunamadı.", retryable: false },
      reason: "corrupt_archive",
      preview: null,
      extraction: null,
      needsOcr: false,
      findings: [],
      entries: [],
      conflicts: [],
      uncertainCells: [],
      securityNotes: [],
      summary: emptySummary(),
    };
  }

  const aiDisabled = input.ai?.disabled === true;
  let preview: SafePreviewContent = readResult.preview;
  let textExtraction: TextExtractionResult = readResult.extraction;
  let ocrSourceOverride: "ocr_text" | undefined;

  // Step 2: Run OCR only when a PDF has no embedded text or the file is an image.
  if (readResult.needsOcr) {
    const ocrPort = input.ai?.ocr;
    const ocrProfile = input.ai?.profiles?.ocr;
    const visualDocType = document.type === "pdf" || document.type === "jpeg" || document.type === "png"
      ? document.type
      : undefined;

    if (aiDisabled || ocrPort === undefined || ocrProfile === undefined || visualDocType === undefined || !supportsTask(ocrProfile, ocrPort.capabilities)) {
      const exec = disabledAiExecution(ocrProfile?.id ?? "ocr", ocrProfile?.version ?? "0");
      const reason = aiDisabled
        ? "AI/OCR servisi kapalı olduğundan görüntü veya taranmış PDF okunamadı."
        : "OCR servisi yapılandırılmadığından veya yeteneği uymadığından belge okunamadı.";
      const findings = allActiveRuleIds().map((ruleId) =>
        assertValidFinding(systemTechnicalErrorFinding(ruleId, ruleVersion, document, reason, { kind: "document" }, exec)),
      );
      return {
        outcome: "partial_error",
        document,
        preview,
        extraction: textExtraction,
        needsOcr: true,
        findings,
        entries: toEntries(findings),
        conflicts: [],
        uncertainCells: readResult.uncertainCells,
        securityNotes: readResult.securityNotes,
        summary: summarize(findings),
      };
    }

    try {
      const ocrResult = await ocrPort.recognize(
        { document: { id: document.id, type: visualDocType, version: document.version } },
        ocrProfile,
      );
      if (ocrResult.method !== "ocr" || !isTrustedExecution(ocrResult.execution, ocrProfile)) {
        throw new AiPortError({
          code: "unavailable",
          message: "OCR yanıtı yürütme sözleşmesiyle uyuşmuyor.",
          retryable: false,
        });
      }
      textExtraction = ocrResult;
      if (ocrResult.status === "uncertain") {
        // Blurry/unreadable OCR must produce uncertain findings, never issue.
        const findings = allActiveRuleIds().map((ruleId) =>
          assertValidFinding({
            id: `${document.id}:${document.version}:${ruleId}`,
            ruleId,
            ruleVersion,
            document,
            status: "uncertain",
            sourceType: "ai",
            blocksSubmission: false,
            aiExecution: ocrResult.execution,
            explanation: `${ocrResult.explanation} İnsan incelemesi ve yeniden yükleme gerekir.`,
            location: { kind: "document" },
          }),
        );
        return {
          outcome: "completed",
          document,
          preview,
          extraction: textExtraction,
          needsOcr: true,
          findings,
          entries: toEntries(findings),
          conflicts: [],
          uncertainCells: readResult.uncertainCells,
          securityNotes: readResult.securityNotes,
          summary: summarize(findings),
        };
      }

      const sanitizedSegments = ocrResult.segments.map((segment) => {
        const loc = sanitizeLocationForDocument(segment.location, document);
        return { text: segment.text, location: loc };
      });
      if (preview.kind === "pdf") {
        preview = {
          kind: "pdf",
          pageCount: preview.pageCount,
          hasEmbeddedText: false,
          pages: [
            {
              page: 1,
              segments: sanitizedSegments
                .filter((segment): segment is { text: string; location: Extract<Finding["location"], { kind: "page_region" }> } =>
                  segment.location.kind === "page_region",
                ),
            },
          ],
        };
      } else if (preview.kind === "image") {
        preview = {
          kind: "image",
          width: preview.width,
          height: preview.height,
          segments: sanitizedSegments,
        };
      }
      ocrSourceOverride = "ocr_text";
    } catch (error) {
      const message = error instanceof AiPortError
        ? error.error.message
        : "OCR servisi teknik hata üretti.";
      const findings = allActiveRuleIds().map((ruleId) =>
        assertValidFinding(systemTechnicalErrorFinding(ruleId, ruleVersion, document, message, { kind: "document" })),
      );
      return {
        outcome: "partial_error",
        document,
        preview,
        extraction: textExtraction,
        needsOcr: true,
        findings,
        entries: toEntries(findings),
        conflicts: [],
        uncertainCells: readResult.uncertainCells,
        securityNotes: readResult.securityNotes,
        summary: summarize(findings),
      };
    }
  }

  // Step 3: Deterministic field and source-location extraction from safe preview.
  let fieldExtraction = extractFieldsFromPreview(
    preview,
    document,
    readResult.uncertainCells,
    ocrSourceOverride,
  );

  // Step 4: Optional/mock structured extraction port for M rules and cross-checking.
  const extractionPort = input.ai?.extraction;
  const extractionProfile = input.ai?.profiles?.extraction;
  let extractionExecution: AiExecution | undefined;
  let extractionStatus: "pass" | "uncertain" = "pass";
  let extractionErrorReason: string | undefined;
  let extractionErrorExecution: AiExecution | undefined;

  if (aiDisabled) {
    extractionErrorReason = "AI servisi kapalı; M kuralları çalıştırılamadı.";
    extractionErrorExecution = disabledAiExecution(
      extractionProfile?.id ?? "structured_extraction",
      extractionProfile?.version ?? "0",
    );
  } else if (extractionPort === undefined || extractionProfile === undefined) {
    extractionErrorReason = "Yapı çıkarım portu yapılandırılmadı; M kuralları çalıştırılamadı.";
    extractionErrorExecution = disabledAiExecution(
      extractionProfile?.id ?? "structured_extraction",
      extractionProfile?.version ?? "0",
    );
  } else if (!supportsTask(extractionProfile, extractionPort.capabilities)) {
    extractionErrorReason = "Yapı çıkarım portu gerekli yeteneği desteklemiyor.";
  } else {
    try {
      const untrustedText = buildUntrustedPlainText(preview);
      const aiResult = await extractionPort.extract(
        { text: untrustedText, schemaId: "ek1-v1" },
        extractionProfile,
      );
      if (!isTrustedExecution(aiResult.execution, extractionProfile)) {
        throw new AiPortError({
          code: "unavailable",
          message: "Yapı çıkarım yanıtı yürütme sözleşmesiyle uyuşmuyor.",
          retryable: false,
        });
      }
      extractionExecution = aiResult.execution;
      extractionStatus = aiResult.status;
      fieldExtraction = mergeStructuredExtraction(fieldExtraction, aiResult, document);
    } catch (error) {
      extractionErrorReason = error instanceof AiPortError
        ? error.error.message
        : "Yapı çıkarım servisi teknik hata üretti.";
    }
  }

  // Step 5: Evaluate M rules; consistent EK-1A stops EK-1 evaluation cleanly.
  const mFindings: Finding[] = extractionExecution !== undefined
    ? M_RULE_IDS.map((ruleId) => {
        if (extractionStatus === "uncertain") {
          return {
            id: `${document.id}:${document.version}:${ruleId}`,
            ruleId,
            ruleVersion,
            document,
            status: "uncertain" as const,
            sourceType: "ai" as const,
            blocksSubmission: false,
            aiExecution: extractionExecution,
            explanation: "Yapı çıkarım servisi belirsiz sonuç döndürdü; insan incelemesine yönlendirildi.",
            location: { kind: "document" as const },
          };
        }
        return evaluateMRule(ruleId, fieldExtraction, document, ruleVersion, extractionExecution);
      })
    : evaluateMRulesTechnicalError(
        ruleVersion,
        document,
        extractionErrorReason ?? "Yapı çıkarım servisi çalıştırılamadı.",
        extractionErrorExecution,
      );

  const ek100 = mFindings.find((finding) => finding.ruleId === "EK1-00");
  if (ek100 !== undefined && ek100.status === "not_applicable") {
    const validated = [assertValidFinding(ek100)];
    return {
      outcome: "not_applicable",
      document,
      preview,
      extraction: textExtraction,
      needsOcr: readResult.needsOcr,
      findings: validated,
      entries: toEntries(validated),
      conflicts: fieldExtraction.conflicts,
      uncertainCells: readResult.uncertainCells,
      securityNotes: readResult.securityNotes,
      summary: summarize(validated),
    };
  }

  // Step 6: Deterministic K rules ALWAYS run even if AI is disabled or fails.
  const { values, fieldLocations } = buildRuleValuesAndLocations(fieldExtraction, input.uploadedAt);
  const kFindings: Finding[] = K_RULE_IDS.map((ruleId) => {
    const finding = evaluateRule(ruleId, { values, document, fieldLocations }, ruleContext);
    return assertValidFinding(finding);
  });

  // Step 7: Visual P rules (PDF/image only per ADR-001).
  let pFindings: Finding[];
  if (document.type === "docx" || document.type === "xlsx") {
    pFindings = evaluatePRulesNotApplicableForOffice(ruleVersion, document);
  } else {
    const visionPort = input.ai?.vision;
    const visionProfile = input.ai?.profiles?.vision;
    if (aiDisabled) {
      pFindings = evaluatePRulesTechnicalError(
        ruleVersion,
        document,
        "AI servisi kapalı; görsel inceleme (P) kuralları çalıştırılamadı.",
        disabledAiExecution(visionProfile?.id ?? "vision_review", visionProfile?.version ?? "0"),
      );
    } else if (visionPort === undefined || visionProfile === undefined) {
      pFindings = evaluatePRulesTechnicalError(
        ruleVersion,
        document,
        "Görsel inceleme portu yapılandırılmadı; P kuralları çalıştırılamadı.",
        disabledAiExecution(visionProfile?.id ?? "vision_review", visionProfile?.version ?? "0"),
      );
    } else if (!supportsTask(visionProfile, visionPort.capabilities)) {
      pFindings = evaluatePRulesTechnicalError(
        ruleVersion,
        document,
        "Görsel inceleme portu gerekli yeteneği desteklemiyor.",
      );
    } else {
      try {
        const visionResult = await visionPort.review(
          {
            document: { id: document.id, version: document.version },
            page: 1,
            instruction: "EK-19, EK-20 ve EK-22 kaşe/imza ön incelemesi (sahtecilik kararı değildir).",
          },
          visionProfile,
        );
        if (!isTrustedExecution(visionResult.execution, visionProfile)) {
          throw new AiPortError({
            code: "unavailable",
            message: "Görsel inceleme yanıtı yürütme sözleşmesiyle uyuşmuyor.",
            retryable: false,
          });
        }
        pFindings = normalizeVisionFindings(
          visionResult.findings,
          visionResult.status,
          document,
          ruleVersion,
          visionResult.execution,
        );
      } catch (error) {
        pFindings = evaluatePRulesTechnicalError(
          ruleVersion,
          document,
          error instanceof AiPortError
            ? error.error.message
            : "Görsel inceleme servisi teknik hata üretti.",
        );
      }
    }
  }

  const allFindings = [...kFindings, ...mFindings, ...pFindings]
    .map(assertValidFinding)
    .sort((a, b) => a.ruleId.localeCompare(b.ruleId, "en"));

  const hasTechnicalError = allFindings.some((finding) => finding.status === "technical_error");

  return {
    outcome: hasTechnicalError ? "partial_error" : "completed",
    document,
    preview,
    extraction: textExtraction,
    needsOcr: readResult.needsOcr,
    findings: allFindings,
    entries: toEntries(allFindings),
    conflicts: fieldExtraction.conflicts,
    uncertainCells: readResult.uncertainCells,
    securityNotes: readResult.securityNotes,
    summary: summarize(allFindings),
  };
}
