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

export type AiEndpointLocality = "mock" | "local" | "hosted";

export interface AiCallOptions {
  readonly signal?: AbortSignal;
}

export class AiPortError extends Error {
  readonly error: CommonError;
  readonly execution: AiExecution | undefined;

  constructor(error: CommonError, execution?: AiExecution) {
    super(error.message);
    this.name = "AiPortError";
    this.error = error;
    this.execution = execution;
  }
}

export interface PortBase {
  readonly capabilities: CapabilityDeclaration;
}

export interface ChatToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parametersSchema: Readonly<Record<string, unknown>>;
}

export interface ChatToolResultItem {
  readonly toolName: string;
  readonly status: "ok" | "unavailable" | "denied";
  readonly summary: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface ChatRequest {
  readonly prompt: string;
  readonly sources?: readonly { readonly id: string; readonly text: string }[];
  readonly allowedTools?: readonly ChatToolDefinition[];
  readonly toolResults?: readonly ChatToolResultItem[];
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
  complete(request: ChatRequest, profile: TaskProfile, options?: AiCallOptions): Promise<ChatResult>;
}

export interface StructuredExtractionPort extends PortBase {
  extract(request: ExtractionRequest, profile: TaskProfile, options?: AiCallOptions): Promise<StructuredExtractionResult>;
}

export interface VisionReviewPort extends PortBase {
  review(request: VisionReviewRequest, profile: TaskProfile, options?: AiCallOptions): Promise<VisionReviewResult>;
}

export interface EmbeddingPort extends PortBase {
  embed(request: EmbeddingRequest, profile: TaskProfile, options?: AiCallOptions): Promise<EmbeddingResult>;
}

export interface RerankingPort extends PortBase {
  rerank(request: RerankingRequest, profile: TaskProfile, options?: AiCallOptions): Promise<RerankingResult>;
}

export interface OcrPort extends PortBase {
  recognize(request: OcrRequest, profile: TaskProfile, options?: AiCallOptions): Promise<TextExtractionResult>;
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

export function assertTaskCapability(
  profile: TaskProfile,
  capabilities: CapabilityDeclaration,
  requirements?: {
    readonly toolCalls?: boolean;
    readonly structuredOutput?: boolean;
    readonly visionInput?: boolean;
  },
): void {
  if (!supportsTask(profile, capabilities)) {
    throw new AiPortError({
      code: "invalid_input",
      message: "Sağlayıcı istenen görev yeteneğini desteklemiyor.",
      retryable: false,
    });
  }
  if (requirements?.toolCalls === true && !capabilities.toolCalls) {
    throw new AiPortError({
      code: "invalid_input",
      message: "Sağlayıcı araç çağrısı yeteneğini desteklemiyor.",
      retryable: false,
    });
  }
  if (requirements?.structuredOutput === true && !capabilities.structuredOutput) {
    throw new AiPortError({
      code: "invalid_input",
      message: "Sağlayıcı yapılandırılmış çıktı yeteneğini desteklemiyor.",
      retryable: false,
    });
  }
  if (requirements?.visionInput === true && !capabilities.visionInput) {
    throw new AiPortError({
      code: "invalid_input",
      message: "Sağlayıcı görsel girdi yeteneğini desteklemiyor.",
      retryable: false,
    });
  }
}

export function assertDataTransferAllowed(profile: TaskProfile, locality: AiEndpointLocality): void {
  if (locality !== "hosted") return;
  if (!profile.allowExternalProcessing) {
    throw new AiPortError({
      code: "forbidden",
      message: "Harici yapay zekâ sağlayıcısına veri aktarımı bu profilde kapalıdır.",
      retryable: false,
    });
  }
  if (profile.dataClass === "personal" || profile.dataClass === "confidential") {
    throw new AiPortError({
      code: "forbidden",
      message: "Kişisel veya gizli veri açık izin olmadan harici sağlayıcıya aktarılamaz.",
      retryable: false,
    });
  }
}
