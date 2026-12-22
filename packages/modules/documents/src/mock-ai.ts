import {
  AiPortError,
  type CapabilityDeclaration,
  type OcrPort,
  type StructuredExtractionPort,
  type StructuredField,
  type TaskProfile,
  type VisionReviewPort,
} from "@stajz/ai-core";
import type { AiExecution, Finding, FindingLocation, TextExtractionResult } from "@stajz/contracts";
import type { PRuleId } from "./field-catalog.js";
import { parseUntrustedAssignment } from "./field-extractor.js";

const mockCapabilities: CapabilityDeclaration = {
  taskTypes: ["structured_extraction", "vision_review", "ocr"],
  structuredOutput: true,
  toolCalls: false,
  visionInput: true,
  streaming: false,
  contextWindowTokens: 4096,
  maxInputTokens: 2048,
};

function mockExecution(profile: TaskProfile, modelVersion = "mock-g09-v1"): AiExecution {
  return {
    mode: "mock",
    isMock: true,
    providerId: profile.providerId,
    modelId: profile.modelId,
    modelVersion,
    taskProfileId: profile.id,
    taskProfileVersion: profile.version,
  };
}

export function createMockAiTaskProfiles(version = "1"): {
  readonly ocr: TaskProfile;
  readonly extraction: TaskProfile;
  readonly vision: TaskProfile;
} {
  const make = (taskType: "ocr" | "structured_extraction" | "vision_review"): TaskProfile => ({
    id: `mock-${taskType}-profile`,
    version,
    taskType,
    providerId: "mock",
    modelId: `mock-${taskType}-model`,
    endpointProfileId: "mock-local-none",
    dataClass: "personal",
    requiredCapability: taskType,
    timeoutMs: 5_000,
    maxInputTokens: 2_048,
    maxOutputTokens: 1_024,
    allowExternalProcessing: false,
  });
  return {
    ocr: make("ocr"),
    extraction: make("structured_extraction"),
    vision: make("vision_review"),
  };
}

export interface MockOcrOptions {
  readonly mode?: "success" | "uncertain" | "timeout" | "unavailable";
  readonly segments?: readonly {
    readonly text: string;
    readonly location: Extract<FindingLocation, { kind: "page_region" }>;
  }[];
  readonly explanation?: string;
  readonly alternatives?: readonly string[];
}

export function createMockOcrPort(options: MockOcrOptions = {}): OcrPort {
  const mode = options.mode ?? "success";
  return {
    capabilities: mockCapabilities,
    async recognize(request, profile): Promise<TextExtractionResult> {
      if (mode === "timeout") {
        throw new AiPortError({ code: "timeout", message: "Mock OCR zaman aşımına uğradı.", retryable: true });
      }
      if (mode === "unavailable") {
        throw new AiPortError({ code: "unavailable", message: "Mock OCR servisi kullanılamıyor.", retryable: true });
      }
      const execution = mockExecution(profile);
      const document = {
        id: request.document.id,
        type: request.document.type,
        version: request.document.version,
      } as const;
      if (mode === "uncertain") {
        return {
          status: "uncertain",
          execution,
          document,
          method: "ocr",
          explanation: options.explanation ?? "Belge okunabilirliği yetersiz; insan incelemesi ve yeniden yükleme önerilir.",
          alternatives: options.alternatives ? [...options.alternatives] : [],
        };
      }
      const segments = options.segments ? [...options.segments] : [];
      return {
        status: "success",
        execution,
        document,
        method: "ocr",
        text: segments.map((segment) => segment.text).join("\n"),
        segments,
      };
    },
  };
}

export interface MockStructuredExtractionOptions {
  readonly mode?: "success" | "uncertain" | "timeout" | "unavailable";
  readonly extraFields?: readonly StructuredField[];
}

export function createMockStructuredExtractionPort(
  options: MockStructuredExtractionOptions = {},
): StructuredExtractionPort {
  const mode = options.mode ?? "success";
  return {
    capabilities: mockCapabilities,
    async extract(request, profile) {
      if (mode === "timeout") {
        throw new AiPortError({ code: "timeout", message: "Mock alan çıkarımı zaman aşımına uğradı.", retryable: true });
      }
      if (mode === "unavailable") {
        throw new AiPortError({ code: "unavailable", message: "Mock alan çıkarımı servisi kullanılamıyor.", retryable: true });
      }
      const execution = mockExecution(profile);
      if (mode === "uncertain") {
        return {
          status: "uncertain",
          execution,
          fields: options.extraFields ? [...options.extraFields] : [],
        };
      }

      const fields: StructuredField[] = [];
      for (const line of request.text.split(/\r?\n/)) {
        // Untrusted lines that do not match the allowlisted field catalog are ignored.
        const parsed = parseUntrustedAssignment(line);
        if (parsed !== undefined) {
          fields.push({
            name: parsed.field,
            value: parsed.value,
            confidence: "certain",
            source: { kind: "document" },
          });
        }
      }
      if (options.extraFields !== undefined) {
        fields.push(...options.extraFields);
      }
      return {
        status: "pass",
        execution,
        fields,
      };
    },
  };
}

export interface MockVisionFindingInput {
  readonly ruleId: PRuleId;
  readonly status: "pass" | "issue" | "uncertain";
  readonly explanation: string;
  readonly location?: FindingLocation;
}

export interface MockVisionReviewOptions {
  readonly mode?: "success" | "uncertain" | "timeout" | "unavailable";
  readonly ruleFindings?: readonly MockVisionFindingInput[];
  readonly defaultLocations?: Partial<Record<PRuleId, FindingLocation>>;
}

export function createMockVisionReviewPort(
  options: MockVisionReviewOptions = {},
): VisionReviewPort {
  const mode = options.mode ?? "success";
  return {
    capabilities: mockCapabilities,
    async review(request, profile) {
      if (mode === "timeout") {
        throw new AiPortError({ code: "timeout", message: "Mock görsel inceleme zaman aşımına uğradı.", retryable: true });
      }
      if (mode === "unavailable") {
        throw new AiPortError({ code: "unavailable", message: "Mock görsel inceleme servisi kullanılamıyor.", retryable: true });
      }
      const execution = mockExecution(profile);
      const explicitFindings: Finding[] = (options.ruleFindings ?? []).map((item) => ({
        id: `${request.document.id}:${request.document.version}:${item.ruleId}`,
        ruleId: item.ruleId,
        ruleVersion: profile.version,
        document: { id: request.document.id, type: "pdf", version: request.document.version },
        status: item.status,
        sourceType: "ai",
        blocksSubmission: false,
        aiExecution: execution,
        explanation: item.explanation,
        location: item.location ?? options.defaultLocations?.[item.ruleId] ?? { kind: "document" },
      }));
      const covered = new Set(explicitFindings.map((finding) => finding.ruleId));
      const fallbackStatus = mode === "uncertain" ? "uncertain" : "pass";
      for (const [ruleId, location] of Object.entries(options.defaultLocations ?? {}) as [PRuleId, FindingLocation | undefined][]) {
        if (location === undefined || covered.has(ruleId)) continue;
        explicitFindings.push({
          id: `${request.document.id}:${request.document.version}:${ruleId}`,
          ruleId,
          ruleVersion: profile.version,
          document: { id: request.document.id, type: "pdf", version: request.document.version },
          status: fallbackStatus,
          sourceType: "ai",
          blocksSubmission: false,
          aiExecution: execution,
          explanation: fallbackStatus === "pass"
            ? "Mock görsel incelemede olumsuz gösterge bulunmadı. Görsel bulgu sahtecilik kararı değildir; belgeler arası imza/kaşe karşılaştırması kapsam dışıdır."
            : "Mock görsel inceleme sonucu belirsiz; insan incelemesine yönlendirildi. Görsel bulgu sahtecilik kararı değildir; belgeler arası imza/kaşe karşılaştırması kapsam dışıdır.",
          location,
        });
      }

      return {
        status: mode === "uncertain" ? "uncertain" : "pass",
        execution,
        findings: explicitFindings,
      };
    },
  };
}
