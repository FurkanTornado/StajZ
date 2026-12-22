import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import type { AiExecution, CommonError, Finding, TextExtractionResult } from "@stajz/contracts";

export const DataClassSchema = Type.Union([
  Type.Literal("public"),
  Type.Literal("internal"),
  Type.Literal("confidential"),
  Type.Literal("personal"),
]);
export type DataClass = Static<typeof DataClassSchema>;

export const AiTaskTypeSchema = Type.Union([
  Type.Literal("chat"),
  Type.Literal("structured_extraction"),
  Type.Literal("vision_review"),
  Type.Literal("embedding"),
  Type.Literal("reranking"),
  Type.Literal("ocr"),
]);
export type AiTaskType = Static<typeof AiTaskTypeSchema>;

export const CapabilityDeclarationSchema = Type.Object(
  {
    taskTypes: Type.Array(AiTaskTypeSchema, { minItems: 1 }),
    structuredOutput: Type.Boolean(),
    toolCalls: Type.Boolean(),
    visionInput: Type.Boolean(),
    streaming: Type.Boolean(),
    embeddingDimensions: Type.Optional(Type.Integer({ minimum: 1 })),
    contextWindowTokens: Type.Optional(Type.Integer({ minimum: 1 })),
    maxInputTokens: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: false },
);
export type CapabilityDeclaration = Static<typeof CapabilityDeclarationSchema>;

export const TaskProfileSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    version: Type.String({ minLength: 1 }),
    taskType: AiTaskTypeSchema,
    providerId: Type.String({ minLength: 1 }),
    modelId: Type.String({ minLength: 1 }),
    endpointProfileId: Type.String({ minLength: 1 }),
    dataClass: DataClassSchema,
    requiredCapability: AiTaskTypeSchema,
    timeoutMs: Type.Integer({ minimum: 1, maximum: 300_000 }),
    maxInputTokens: Type.Optional(Type.Integer({ minimum: 1 })),
    maxOutputTokens: Type.Optional(Type.Integer({ minimum: 1 })),
    allowExternalProcessing: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type TaskProfile = Static<typeof TaskProfileSchema>;

export class AiPortError extends Error {
  readonly error: CommonError;

  constructor(error: CommonError) {
    super(error.message);
    this.name = "AiPortError";
    this.error = error;
  }
}

export interface PortBase {
  readonly capabilities: CapabilityDeclaration;
}

export interface ChatRequest {
  readonly prompt: string;
  readonly sources?: readonly { readonly id: string; readonly text: string }[];
}

export interface ChatResult {
  readonly status: "pass" | "uncertain";
  readonly execution: AiExecution;
  readonly text?: string;
  readonly sourceIds: readonly string[];
  readonly toolCallCandidate?: { readonly name: string; readonly arguments: unknown };
}

export interface ExtractionRequest {
  readonly text: string;
  readonly schemaId: string;
}

export interface StructuredField {
  readonly name: string;
  readonly value: string | null;
  readonly confidence: "certain" | "uncertain";
  readonly source: Finding["location"];
}

export interface StructuredExtractionResult {
  readonly status: "pass" | "uncertain";
  readonly execution: AiExecution;
  readonly fields: readonly StructuredField[];
}

export interface VisionReviewRequest {
  readonly document: { readonly id: string; readonly version: number };
  readonly page: number;
  readonly instruction: string;
}

export interface VisionReviewResult {
  readonly status: "pass" | "uncertain";
  readonly execution: AiExecution;
  readonly findings: readonly Finding[];
}

export interface EmbeddingRequest {
  readonly texts: readonly string[];
}

export interface EmbeddingResult {
  readonly status: "pass" | "uncertain";
  readonly execution: AiExecution;
  readonly vectors: readonly (readonly number[])[];
  readonly dimensions: number;
}

export interface RerankingRequest {
  readonly query: string;
  readonly candidates: readonly { readonly id: string; readonly text: string }[];
}

export interface RerankingResult {
  readonly status: "pass" | "uncertain";
  readonly execution: AiExecution;
  readonly ranked: readonly { readonly id: string; readonly score: number }[];
}

export interface OcrRequest {
  readonly document: { readonly id: string; readonly type: "pdf" | "jpeg" | "png"; readonly version: number };
}

export interface ChatCompletionPort extends PortBase {
  complete(request: ChatRequest, profile: TaskProfile): Promise<ChatResult>;
}

export interface StructuredExtractionPort extends PortBase {
  extract(request: ExtractionRequest, profile: TaskProfile): Promise<StructuredExtractionResult>;
}

export interface VisionReviewPort extends PortBase {
  review(request: VisionReviewRequest, profile: TaskProfile): Promise<VisionReviewResult>;
}

export interface EmbeddingPort extends PortBase {
  embed(request: EmbeddingRequest, profile: TaskProfile): Promise<EmbeddingResult>;
}

export interface RerankingPort extends PortBase {
  rerank(request: RerankingRequest, profile: TaskProfile): Promise<RerankingResult>;
}

export interface OcrPort extends PortBase {
  recognize(request: OcrRequest, profile: TaskProfile): Promise<TextExtractionResult>;
}

export interface AiPorts {
  readonly chat: ChatCompletionPort;
  readonly extraction: StructuredExtractionPort;
  readonly vision: VisionReviewPort;
  readonly embedding: EmbeddingPort;
  readonly reranking: RerankingPort;
  readonly ocr: OcrPort;
}

export function supportsTask(profile: TaskProfile, capabilities: CapabilityDeclaration): boolean {
  return capabilities.taskTypes.includes(profile.taskType) &&
    capabilities.taskTypes.includes(profile.requiredCapability);
}
