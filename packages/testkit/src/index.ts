import {
  AiPortError,
  type AiPorts,
  type CapabilityDeclaration,
  type TaskProfile,
} from "@stajz/ai-core";
import type { CommonError, Finding, TextExtractionResult } from "@stajz/contracts";
import { evaluateRule, type RuleContext, type RuleInput, type RuleValues } from "@stajz/rules";
import { fixtureContext } from "./fixtures/rule-fixtures.js";

export type MockBehavior = "success" | "uncertain" | "timeout" | "technical_error";

const allTaskTypes: CapabilityDeclaration["taskTypes"] = [
  "chat",
  "structured_extraction",
  "vision_review",
  "embedding",
  "reranking",
  "ocr",
];

const capabilities: CapabilityDeclaration = {
  taskTypes: allTaskTypes,
  structuredOutput: true,
  toolCalls: true,
  visionInput: true,
  streaming: true,
  embeddingDimensions: 3,
  contextWindowTokens: 4096,
  maxInputTokens: 2048,
};
const executionFor = (profile: TaskProfile) => ({ mode: "mock", isMock: true, providerId: profile.providerId, modelId: profile.modelId, modelVersion: "fixture-v1", taskProfileId: profile.id, taskProfileVersion: profile.version } as const);

function failureFor(behavior: "timeout" | "technical_error"): CommonError {
  return behavior === "timeout"
    ? { code: "timeout", message: "Mock işlem zaman aşımına uğradı.", retryable: true }
    : { code: "unavailable", message: "Mock teknik hata üretti.", retryable: true };
}

function throwIfFailure(behavior: MockBehavior): void {
  if (behavior === "timeout" || behavior === "technical_error") {
    throw new AiPortError(failureFor(behavior));
  }
}

const uncertainFinding: Finding = {
  id: "mock:1:EK1-01",
  ruleId: "EK1-01",
  ruleVersion: "mock-v1",
  document: { id: "mock-document", type: "pdf", version: 1 },
  status: "uncertain",
  sourceType: "ai",
  blocksSubmission: false,
  aiExecution: { mode: "mock", isMock: true, providerId: "mock", modelId: "mock-model", modelVersion: "fixture-v1", taskProfileId: "vision-review", taskProfileVersion: "1" },
  explanation: "Mock sağlayıcı değeri kesinleştiremedi.",
  location: { kind: "document" },
};

export function createMockAiPorts(behavior: MockBehavior = "success"): AiPorts {
  return {
    chat: {
      capabilities,
      async complete(_request, profile) {
        throwIfFailure(behavior);
        const execution = executionFor(profile);
        return behavior === "uncertain"
          ? { status: "uncertain", execution, sourceIds: [] }
          : { status: "pass", execution, text: "Sentetik yanıt.", sourceIds: ["source-1"] };
      },
    },
    extraction: {
      capabilities,
      async extract(_request, profile) {
        throwIfFailure(behavior);
        const execution = executionFor(profile);
        return behavior === "uncertain"
          ? { status: "uncertain", execution, fields: [{ name: "studentNumber", value: null, confidence: "uncertain", source: { kind: "document" } }] }
          : { status: "pass", execution, fields: [{ name: "studentNumber", value: "202313709999", confidence: "certain", source: { kind: "document" } }] };
      },
    },
    vision: {
      capabilities,
      async review(_request, profile) {
        throwIfFailure(behavior);
        const execution = executionFor(profile);
        return behavior === "uncertain"
          ? { status: "uncertain", execution, findings: [{ ...uncertainFinding, aiExecution: execution }] }
          : { status: "pass", execution, findings: [] };
      },
    },
    embedding: {
      capabilities,
      async embed(_request, profile) {
        throwIfFailure(behavior);
        const execution = executionFor(profile);
        return behavior === "uncertain"
          ? { status: "uncertain", execution, vectors: [], dimensions: 3 }
          : { status: "pass", execution, vectors: [[0.1, 0.2, 0.3]], dimensions: 3 };
      },
    },
    reranking: {
      capabilities,
      async rerank(_request, profile) {
        throwIfFailure(behavior);
        const execution = executionFor(profile);
        return behavior === "uncertain"
          ? { status: "uncertain", execution, ranked: [] }
          : { status: "pass", execution, ranked: [{ id: "candidate-1", score: 0.9 }] };
      },
    },
    ocr: {
      capabilities,
      async recognize(request, profile) {
        throwIfFailure(behavior);
        const execution = executionFor(profile);
        const document = { id: request.document.id, type: request.document.type, version: request.document.version } as const;
        return behavior === "uncertain"
          ? {
              status: "uncertain",
              execution,
              document,
              method: "ocr",
              explanation: "Sentetik OCR sonucu belirsiz.",
              alternatives: ["A", "8"],
            }
          : {
              status: "success",
              execution,
              document,
              method: "ocr",
              text: "Sentetik OCR metni.",
              segments: [{ text: "Sentetik OCR metni.", location: { kind: "page_region", page: 1, x: 0.1, y: 0.1, width: 0.5, height: 0.1 } }],
            };
      },
    },
  };
}

export interface PortContractCase {
  readonly name: string;
  readonly taskType: TaskProfile["taskType"];
  readonly portKey: keyof AiPorts;
  readonly invoke: (ports: AiPorts, profile: TaskProfile) => Promise<unknown>;
  readonly outcomeStatus: (value: unknown) => "pass" | "uncertain" | "technical_error";
}

export const portContractCases: readonly PortContractCase[] = [
  {
    name: "ChatCompletionPort",
    taskType: "chat",
    portKey: "chat",
    invoke: (ports, profile) => ports.chat.complete({ prompt: "Sentetik soru" }, profile),
    outcomeStatus: (value) => (value as { status: "pass" | "uncertain" | "technical_error" }).status,
  },
  {
    name: "StructuredExtractionPort",
    taskType: "structured_extraction",
    portKey: "extraction",
    invoke: (ports, profile) => ports.extraction.extract({ text: "studentNumber=202313709999", schemaId: "student-number-v1" }, profile),
    outcomeStatus: (value) => (value as { status: "pass" | "uncertain" | "technical_error" }).status,
  },
  {
    name: "VisionReviewPort",
    taskType: "vision_review",
    portKey: "vision",
    invoke: (ports, profile) => ports.vision.review({ document: { id: "mock-document", version: 1 }, page: 1, instruction: "Sentetik inceleme" }, profile),
    outcomeStatus: (value) => (value as { status: "pass" | "uncertain" | "technical_error" }).status,
  },
  {
    name: "EmbeddingPort",
    taskType: "embedding",
    portKey: "embedding",
    invoke: (ports, profile) => ports.embedding.embed({ texts: ["Sentetik metin"] }, profile),
    outcomeStatus: (value) => (value as { status: "pass" | "uncertain" | "technical_error" }).status,
  },
  {
    name: "RerankingPort",
    taskType: "reranking",
    portKey: "reranking",
    invoke: (ports, profile) => ports.reranking.rerank({ query: "Sentetik sorgu", candidates: [{ id: "candidate-1", text: "Sentetik aday" }] }, profile),
    outcomeStatus: (value) => (value as { status: "pass" | "uncertain" | "technical_error" }).status,
  },
  {
    name: "OcrPort",
    taskType: "ocr",
    portKey: "ocr",
    invoke: (ports, profile) => ports.ocr.recognize({ document: { id: "mock-document", type: "pdf", version: 1 } }, profile),
    outcomeStatus: (value) => {
      const status = (value as TextExtractionResult).status;
      return status === "success" ? "pass" : status;
    },
  },
];

export function makeTaskProfile(taskType: TaskProfile["taskType"], dataClass: TaskProfile["dataClass"] = "personal"): TaskProfile {
  return {
    id: `test-${taskType}`,
    version: "1",
    providerId: "mock",
    modelId: "mock-model",
    endpointProfileId: "mock-endpoint",
    taskType,
    dataClass,
    requiredCapability: taskType,
    timeoutMs: 5000,
    maxInputTokens: 1000,
    maxOutputTokens: 500,
    allowExternalProcessing: false,
  };
}

const fieldKeys = new Map<string, keyof RuleValues>([
  ["student.email", "studentEmail"],
  ["student.phone", "studentPhone"],
]);

export function extractFieldsFromPlainText(text: string): Partial<RuleValues> {
  const fields: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const splitAt = line.indexOf("=");
    if (splitAt < 1) continue;
    const field = fieldKeys.get(line.slice(0, splitAt).trim());
    if (field !== undefined) fields[field] = line.slice(splitAt + 1).trim();
  }
  return fields as Partial<RuleValues>;
}

export function runPlainTextFixture(text: string, context: RuleContext = fixtureContext): { fields: Partial<RuleValues>; finding: Finding } {
  const fields = extractFieldsFromPlainText(text);
  const input: RuleInput = { values: fields };
  return { fields, finding: evaluateRule("EK1-04", input, context) };
}
