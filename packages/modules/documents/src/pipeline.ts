import {
  DocumentReadError,
  readDocument,
  type DocumentReadErrorReason,
  type DocumentReadLimits,
  type DocumentSecurityNote,
  type SafePreviewContent,
  type UncertainCellInfo,
} from "@stajz/adapter-documents";
const PDF_SCAN_COVERAGE_THRESHOLD = 0.88;
type PdfImageRegion = NonNullable<Awaited<ReturnType<typeof readDocument>>["pdfImages"]>[number];

function normalizePdfLabel(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("tr-TR").replace(/\s*\/\s*/g, "/");
}

function combinedImageArea(images: readonly PdfImageRegion[], page: number): number {
  const regions = images.filter((image) => image.location.page === page).map(({ location }) => ({
    x0: location.x, y0: location.y, x1: location.x + location.width, y1: location.y + location.height,
  }));
  const xs = [...new Set(regions.flatMap(({ x0, x1 }) => [x0, x1]))].sort((a, b) => a - b);
  let area = 0;
  for (let index = 0; index < xs.length - 1; index += 1) {
    const left = xs[index]!;
    const right = xs[index + 1]!;
    const intervals = regions.filter((region) => region.x0 < right && region.x1 > left).map(({ y0, y1 }) => [y0, y1] as const).sort((a, b) => a[0] - b[0]);
    let covered = 0;
    let start: number | undefined;
    let end = 0;
    for (const [y0, y1] of intervals) {
      if (start === undefined) { start = y0; end = y1; }
      else if (y0 <= end) end = Math.max(end, y1);
      else { covered += end - start; start = y0; end = y1; }
    }
    if (start !== undefined) covered += end - start;
    area += (right - left) * covered;
  }
  return area;
}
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
import { evaluateRule, K_RULE_IDS, type KRuleId, type RuleContext, type RuleValues } from "@stajz/rules";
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
  type ExtractableFieldKey,
  type FieldConflict,
  type FieldReadingSource,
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

function findingRequiresHumanReview(finding: Finding): boolean {
  return (
    finding.status === "uncertain" ||
    finding.status === "technical_error" ||
    (finding.status === "issue" && (finding.sourceType === "ai" || finding.aiExecution !== undefined || ["EK1-19", "EK1-20", "EK1-22"].includes(finding.ruleId)))
  );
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

  const requiresHumanReview = findings.some(findingRequiresHumanReview);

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
    requiresHumanReview: findingRequiresHumanReview(finding),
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

function isBlankValue(value: string | undefined): boolean {
  if (value === undefined) return true;
  return ["", "-", "—", "yok"].includes(value.trim().toLocaleLowerCase("tr-TR"));
}

function normalizeForSourceCompare(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/g, " ");
}

const STAMP_FIELD_PAIRS: Readonly<Partial<Record<KRuleId, readonly [ExtractableFieldKey, ExtractableFieldKey]>>> = {
  "EK1-05": ["companyName", "companyStampName"],
  "EK1-06": ["activityArea", "companyStampActivityArea"],
  "EK1-07": ["companyPhone", "companyStampPhone"],
  "EK1-08": ["companyEmail", "companyStampEmail"],
  "EK1-15": ["authorityName", "authorityStampName"],
  "EK1-16": ["authorityTitle", "authorityStampTitle"],
  "EK1-17": ["authorityEmail", "authorityStampEmail"],
  "EK1-18": ["authorityPhone", "authorityStampPhone"],
};

const SINGLE_FIELD_RULES: Readonly<Partial<Record<KRuleId, ExtractableFieldKey>>> = {
  "EK1-01": "studentNumber",
  "EK1-02": "studentName",
  "EK1-11": "abroadInternship",
  "EK1-13": "saturdayWork",
  "EK1-14": "paidInternship",
};

function effectiveFieldSource(
  field: ExtractableFieldKey,
  extraction: FieldExtractionResult,
): FieldReadingSource | undefined {
  const uncertainSrcs = extraction.uncertainSources.get(field);
  if (uncertainSrcs?.has("ocr_text")) return "ocr_text";
  if (uncertainSrcs?.has("structured_extraction")) return "structured_extraction";

  const readings = extraction.readingsByField.get(field) ?? [];
  if (readings.length === 0) return undefined;

  const uniqueValues = new Set(readings.map((reading) => normalizeForSourceCompare(reading.value)));
  const hasDocText = readings.some((reading) => reading.source === "document_text");
  // When document text and AI agree on the exact value, document text stays authoritative.
  if (uniqueValues.size <= 1 && hasDocText) return "document_text";
  if (readings.some((reading) => reading.source === "ocr_text")) return "ocr_text";
  if (readings.some((reading) => reading.source === "structured_extraction")) return "structured_extraction";
  return hasDocText ? "document_text" : undefined;
}

function resolveMissingFieldsForRule(
  ruleId: KRuleId,
  baseFinding: Finding,
  extraction: FieldExtractionResult,
  values: RuleValues,
  document: DocumentReference,
  fieldLocations: Partial<Record<keyof RuleValues, Finding["location"]>>,
  ruleContext: RuleContext,
): (keyof RuleValues)[] {
  const has = (field: ExtractableFieldKey): boolean => extraction.explicitFields.has(field);
  const probe = (overrides: Partial<RuleValues>): Finding["status"] =>
    evaluateRule(ruleId, { values: { ...values, ...overrides }, document, fieldLocations }, ruleContext).status;

  // EK1-26 must report uncertain when a dependent field is absent, even if dependentRuleInputStatus is not_applicable.
  if (ruleId === "EK1-26") {
    const missingDeps = (["internshipStart", "internshipEnd", "saturdayWork"] as const).filter((field) => !has(field));
    if (missingDeps.length > 0) return [...missingDeps];
    if (
      baseFinding.status === "issue" &&
      !has("declaredInternshipDays") &&
      probe({ declaredInternshipDays: `${ruleContext.profile.requiredInternshipWorkdays} gün` }) !== "issue"
    ) {
      return ["declaredInternshipDays"];
    }
    return [];
  }

  if (baseFinding.status !== "issue") return [];

  const singleField = SINGLE_FIELD_RULES[ruleId];
  if (singleField !== undefined) {
    return has(singleField) ? [] : [singleField as keyof RuleValues];
  }

  const stampPair = STAMP_FIELD_PAIRS[ruleId];
  if (stampPair !== undefined) {
    const [mainField] = stampPair;
    if (!has(mainField)) return [mainField as keyof RuleValues];
    if (
      ruleId === "EK1-18" &&
      !has("companyPhone") &&
      probe({ companyPhone: "0200 000 00 00" }) === "pass"
    ) {
      return ["companyPhone"];
    }
    return [];
  }

  if (ruleId === "EK1-03") {
    if (!has("nationalId")) return ["nationalId"];
    if (!has("nationality") && probe({ nationality: "Test" }) === "pass") return ["nationality"];
    return [];
  }

  if (ruleId === "EK1-04") {
    const missingEmail = !has("studentEmail");
    const missingPhone = !has("studentPhone");
    if (missingEmail && missingPhone) return ["studentEmail", "studentPhone"];
    if (missingEmail && probe({ studentEmail: "test@example.test" }) === "pass") return ["studentEmail"];
    if (missingPhone && probe({ studentPhone: "05000000000" }) === "pass") return ["studentPhone"];
    return [];
  }

  if (ruleId === "EK1-12") {
    const missingStart = !has("internshipStart");
    const missingEnd = !has("internshipEnd");
    if (missingStart && missingEnd) return ["internshipStart", "internshipEnd"];
    if (missingStart && probe({ internshipStart: "01.01.2020" }) === "pass") return ["internshipStart"];
    if (missingEnd && probe({ internshipEnd: "31.12.2099" }) === "pass") return ["internshipEnd"];
    return [];
  }

  if (ruleId === "EK1-21") {
    const missingApproval = !has("studentApprovalDate");
    const missingStart = !has("internshipStart");
    if (missingApproval && missingStart) return ["studentApprovalDate", "internshipStart"];
    if (missingApproval && probe({ studentApprovalDate: "01.01.1900" }) !== "issue") return ["studentApprovalDate"];
    if (missingStart && probe({ internshipStart: "31.12.2099" }) !== "issue") return ["internshipStart"];
    return [];
  }

  return [];
}

function affectingFieldsForRule(
  ruleId: KRuleId,
  values: RuleValues,
  extraction: FieldExtractionResult,
  document: DocumentReference,
  fieldLocations: Partial<Record<keyof RuleValues, Finding["location"]>>,
  ruleContext: RuleContext,
): ExtractableFieldKey[] {
  const singleField = SINGLE_FIELD_RULES[ruleId];
  if (singleField !== undefined) return [singleField];

  const stampPair = STAMP_FIELD_PAIRS[ruleId];
  if (stampPair !== undefined) {
    const [mainField, stampField] = stampPair;
    if (isBlankValue(values[mainField as keyof RuleValues] as string | undefined)) {
      return [mainField, stampField];
    }
    if (
      ruleId === "EK1-18" &&
      /^(?:dahili\s*)?\d{1,6}$/iu.test((values.authorityPhone ?? "").trim())
    ) {
      const companyPhoneSource = effectiveFieldSource("companyPhone", extraction);
      const companyPhoneAlonePasses =
        companyPhoneSource === "document_text" &&
        !extraction.uncertainFields.has("companyPhone") &&
        evaluateRule(
          "EK1-18",
          { values: { ...values, companyStampPhone: "" }, document, fieldLocations },
          ruleContext,
        ).status === "pass";
      return companyPhoneAlonePasses
        ? ["authorityPhone", "companyPhone"]
        : ["authorityPhone", "companyPhone", "companyStampPhone"];
    }
    return [mainField];
  }

  if (ruleId === "EK1-03") {
    const match = values.nationalId?.trim().match(/^(\d{11})(?:\s*\/\s*([\p{L}. ]+))?$/u);
    const digits = match?.[1];
    const suffixNationality = match?.[2]?.replace(/[.\s]/g, "");
    if (digits !== undefined && digits.startsWith("99") && isBlankValue(suffixNationality)) {
      return ["nationalId", "nationality"];
    }
    return ["nationalId"];
  }

  if (ruleId === "EK1-04") return ["studentEmail", "studentPhone"];
  if (ruleId === "EK1-12") return ["internshipStart", "internshipEnd"];
  if (ruleId === "EK1-21") return ["studentApprovalDate", "internshipStart"];
  if (ruleId === "EK1-26") {
    const deps: ExtractableFieldKey[] = ["internshipStart", "internshipEnd", "saturdayWork"];
    const depUncertain = deps.some((dep) => values.uncertainFields?.includes(dep as keyof RuleValues));
    const daysReached = !depUncertain && evaluateRule(
      "EK1-26",
      { values: { ...values, declaredInternshipDays: "" }, document, fieldLocations },
      ruleContext,
    ).status === "issue";
    return daysReached ? [...deps, "declaredInternshipDays"] : deps;
  }

  return [];
}

function evaluateKRuleWithGuards(
  ruleId: KRuleId,
  fieldExtraction: FieldExtractionResult,
  values: RuleValues,
  document: DocumentReference,
  fieldLocations: Partial<Record<keyof RuleValues, Finding["location"]>>,
  ruleContext: RuleContext,
  ocrExecution: AiExecution | undefined,
  extractionExecution: AiExecution | undefined,
): Finding {
  const baseFinding = evaluateRule(ruleId, { values, document, fieldLocations }, ruleContext);
  const missingFields = resolveMissingFieldsForRule(
    ruleId,
    baseFinding,
    fieldExtraction,
    values,
    document,
    fieldLocations,
    ruleContext,
  );

  let finding = baseFinding;
  let finalValues = values;
  if (missingFields.length > 0) {
    const mergedUncertain = [...new Set([...(values.uncertainFields ?? []), ...missingFields])];
    finalValues = { ...values, uncertainFields: mergedUncertain };
    const missingFinding = evaluateRule(ruleId, { values: finalValues, document, fieldLocations }, ruleContext);
    finding = {
      ...missingFinding,
      blocksSubmission: false,
      explanation: "İlgili alan belgede bulunamadı; insan incelemesine yönlendirildi.",
    };
  }

  const affecting = affectingFieldsForRule(ruleId, finalValues, fieldExtraction, document, fieldLocations, ruleContext);
  const sources = affecting.map((field) => effectiveFieldSource(field, fieldExtraction));
  const aiExecution = sources.includes("ocr_text")
    ? ocrExecution
    : sources.includes("structured_extraction")
      ? extractionExecution
      : undefined;

  if (aiExecution !== undefined) {
    return {
      ...finding,
      // AI-sourced K rule values keep deterministic_rule sourceType but must not block submission.
      blocksSubmission: false,
      aiExecution,
    };
  }
  return finding;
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
  const pageCount = preview.kind === "pdf"
    ? preview.pageCount
    : preview.kind === "image"
      ? 1
      : undefined;
  let textExtraction: TextExtractionResult = readResult.extraction;
  let ocrSourceOverride: "ocr_text" | undefined;
  let ocrExecution: AiExecution | undefined;
  const unplacedOcrSegments: { text: string; location: Finding["location"] }[] = [];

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
      ocrExecution = ocrResult.execution;
      if (ocrResult.status === "uncertain") {
        textExtraction = ocrResult;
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
        const loc = sanitizeLocationForDocument(segment.location, document, pageCount);
        return { text: segment.text, location: loc };
      });
      textExtraction = {
        ...ocrResult,
        segments: sanitizedSegments,
      };

      if (preview.kind === "pdf") {
        const segmentsByPage = new Map<number, { text: string; location: Extract<Finding["location"], { kind: "page_region" }> }[]>();
        for (let pageNumber = 1; pageNumber <= preview.pageCount; pageNumber += 1) {
          segmentsByPage.set(pageNumber, []);
        }
        for (const segment of sanitizedSegments) {
          if (segment.location.kind === "page_region" && segment.location.page >= 1 && segment.location.page <= preview.pageCount) {
            segmentsByPage.get(segment.location.page)?.push({
              text: segment.text,
              location: segment.location,
            });
          } else {
            unplacedOcrSegments.push({ text: segment.text, location: { kind: "document" } });
          }
        }
        preview = {
          kind: "pdf",
          pageCount: preview.pageCount,
          hasEmbeddedText: false,
          pages: Array.from({ length: preview.pageCount }, (_, idx) => {
            const page = idx + 1;
            return {
              page,
              segments: segmentsByPage.get(page) ?? [],
            };
          }),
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
    unplacedOcrSegments,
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
      const untrustedText = buildUntrustedPlainText(preview, unplacedOcrSegments);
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
      fieldExtraction = mergeStructuredExtraction(fieldExtraction, aiResult, document, pageCount);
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
    const finding = evaluateKRuleWithGuards(
      ruleId,
      fieldExtraction,
      values,
      document,
      fieldLocations,
      ruleContext,
      ocrExecution,
      extractionExecution,
    );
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
          pageCount,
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

  if (document.type === "pdf" && preview.kind === "pdf" && readResult.pdfImageInspectionComplete === false) {
    pFindings = pFindings.map((finding) => ["EK1-19", "EK1-20", "EK1-22"].includes(finding.ruleId) && finding.status !== "issue" && finding.status !== "technical_error"
      ? { ...finding, status: "uncertain", sourceType: "deterministic_rule", blocksSubmission: false, explanation: "PDF içindeki resimler teknik nedenle incelenemedi. İnsan incelemesi gerekir; bu bir sahtecilik kararı değildir.", location: { kind: "document" } }
      : finding);
  }
  if (document.type === "pdf" && readResult.pdfImages !== undefined && readResult.pdfImages.length > 0 && preview.kind === "pdf") {
    const areaByPage = new Map<number, number>();
    for (const page of preview.pages) areaByPage.set(page.page, combinedImageArea(readResult.pdfImages, page.page));
    const targeted = new Map<string, { status: "issue" | "uncertain"; location: Finding["location"] }>();
    for (const image of readResult.pdfImages) {
      const page = preview.pages.find((candidate) => candidate.page === image.location.page);
      const headings = page?.segments ?? [];
      const imageBox = image.location;
      const hasHeading = (phrase: string): boolean => headings.some((segment) => normalizePdfLabel(segment.text).includes(phrase) && segment.location.kind === "page_region" && segment.location.y <= imageBox.y + imageBox.height + 0.18 && segment.location.y + segment.location.height >= imageBox.y - 0.08);
      const scan = (areaByPage.get(imageBox.page) ?? 0) >= PDF_SCAN_COVERAGE_THRESHOLD;
      const isStampBox = hasHeading("imza/kaşe");
      const isStudentBox = hasHeading("öğrencinin onayı");
      if (isStampBox) for (const ruleId of ["EK1-19", "EK1-20"]) targeted.set(ruleId, { status: scan ? "uncertain" : "issue", location: imageBox });
      if (isStudentBox) targeted.set("EK1-22", { status: scan ? "uncertain" : "issue", location: imageBox });
      if (scan && (isStampBox || isStudentBox)) for (const ruleId of ["EK1-19", "EK1-20", "EK1-22"]) targeted.set(ruleId, { status: "uncertain", location: imageBox });
    }
    pFindings = pFindings.map((finding) => {
      const code = targeted.get(finding.ruleId);
      if (code === undefined) return finding;
      if (code.status === "issue") return {
        id: finding.id, ruleId: finding.ruleId, ruleVersion, document, status: "issue",
        sourceType: "deterministic_rule", blocksSubmission: false,
        explanation: "İmza veya kaşe alanında PDF’e eklenmiş resim bulundu. Bu görsel bulgu insan incelemesini destekler; sahtecilik kararı değildir.",
        location: code.location,
      };
      if (code.status === "uncertain" && finding.status === "issue") return finding;
      if (code.status === "uncertain" && finding.status === "technical_error") return finding;
      const status = finding.status === "issue" || finding.status === "technical_error" ? finding.status : "uncertain";
      return {
        id: finding.id, ruleId: finding.ruleId, ruleVersion, document, status,
        sourceType: "deterministic_rule", blocksSubmission: false,
        explanation: status === "issue" ? "İmza veya kaşe alanında PDF’e eklenmiş resim bulundu. Bu görsel bulgu insan incelemesini destekler; sahtecilik kararı değildir." : "PDF sayfasındaki resim nedeniyle imza veya kaşe alanı güvenle değerlendirilemedi. İnsan incelemesi gerekir; bu görsel bulgu sahtecilik kararı değildir.",
        location: code.location,
      };
    });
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
