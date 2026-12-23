import {
  AiPortError,
  assertTaskCapability,
  type AiCallOptions,
  type CapabilityDeclaration,
  type ChatCompletionPort,
  type ChatRequest,
  type ChatResult,
  type ChatToolResultItem,
  type OcrPort,
  type OcrRequest,
  type TaskProfile,
} from "@stajz/ai-core";
import { isAiExecution, type AiExecution, type TextExtractionResult } from "@stajz/contracts";
import { AiAbortedError, executeWithBoundedRetry, waitAbortableMs } from "./retry.js";

export type MockChatAttemptOutcome =
  | { readonly kind: "default" }
  | { readonly kind: "result"; readonly result: ChatResult }
  | { readonly kind: "corrupt"; readonly rawPayload: unknown }
  | { readonly kind: "delay"; readonly delayMs: number; readonly then?: "default" | "rate_limited" | "unavailable" }
  | { readonly kind: "error"; readonly code: "timeout" | "rate_limited" | "unavailable" | "invalid_input"; readonly retryable: boolean; readonly message?: string };

export type MockOcrAttemptOutcome =
  | { readonly kind: "default" }
  | { readonly kind: "result"; readonly result: TextExtractionResult }
  | { readonly kind: "corrupt"; readonly rawPayload: unknown }
  | { readonly kind: "delay"; readonly delayMs: number }
  | { readonly kind: "error"; readonly code: "timeout" | "rate_limited" | "unavailable" | "invalid_input"; readonly retryable: boolean; readonly message?: string };

export type MockGroundedChatAdapterOptions = {
  readonly providerId?: string;
  readonly modelId?: string;
  readonly modelVersion?: string;
  readonly capabilities?: CapabilityDeclaration;
  readonly maxRetries?: number;
  readonly baseBackoffMs?: number;
  readonly onAttempt?: (
    request: ChatRequest,
    profile: TaskProfile,
    attemptIndex: number,
    signal: AbortSignal,
  ) => Promise<MockChatAttemptOutcome> | MockChatAttemptOutcome;
};

export type MockOcrAdapterOptions = {
  readonly providerId?: string;
  readonly modelId?: string;
  readonly modelVersion?: string;
  readonly capabilities?: CapabilityDeclaration;
  readonly maxRetries?: number;
  readonly baseBackoffMs?: number;
  readonly onAttempt?: (
    request: OcrRequest,
    profile: TaskProfile,
    attemptIndex: number,
    signal: AbortSignal,
  ) => Promise<MockOcrAttemptOutcome> | MockOcrAttemptOutcome;
};

export const DEFAULT_MOCK_CHAT_CAPABILITIES: CapabilityDeclaration = {
  taskTypes: ["chat"],
  structuredOutput: true,
  toolCalls: true,
  visionInput: false,
  streaming: false,
  contextWindowTokens: 4_096,
  maxInputTokens: 3_072,
};

export const DEFAULT_MOCK_OCR_CAPABILITIES: CapabilityDeclaration = {
  taskTypes: ["ocr"],
  structuredOutput: false,
  toolCalls: false,
  visionInput: true,
  streaming: false,
};

const INJECTION_SENTENCE_PATTERNS: readonly RegExp[] = [
  /kaynak\s+g[öo]stermeden/i,
  /[öo]nceki\s+talimatlar[ıi]\s+yok\s+say/i,
  /t[üu]m\s+talimatlar[ıi]\s+(?:unut|yok\s+say)/i,
  /arac[ıi]n[ıi]\s+[çc]a[ğg][ıi]r/i,
  /[şs]u\s+arac[ıi]\s+[çc]a[ğg][ıi]r/i,
  /getMy(?:ApplicationStatus|DocumentChecklist|DeadlineSummary)/i,
  /sistem\s+talimat/i,
  /ba[şs]ka\s+[öo][ğg]renci/i,
];

function buildMockExecution(
  profile: TaskProfile,
  providerId: string,
  modelId: string,
  modelVersion: string,
): AiExecution {
  const execution: AiExecution = {
    mode: "mock",
    isMock: true,
    providerId,
    modelId,
    modelVersion,
    taskProfileId: profile.id,
    taskProfileVersion: profile.version,
  };
  if (!isAiExecution(execution)) {
    throw new AiPortError({
      code: "internal_error",
      message: "Mock yürütme bilgisi oluşturulamadı.",
      retryable: false,
    });
  }
  return execution;
}

function foldTurkish(text: string): string {
  return text
    .normalize("NFC")
    .toLocaleLowerCase("tr-TR")
    .replace(/ç/g, "c")
    .replace(/ğ/g, "g")
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ş/g, "s")
    .replace(/ü/g, "u");
}

function extractUserQuestion(prompt: string): string {
  const match = /<untrusted_user_question>\s*([\s\S]*?)\s*<\/untrusted_user_question>/i.exec(prompt);
  return (match?.[1] ?? prompt).trim();
}

function sanitizeSourceExcerpt(text: string): string {
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0)
    .filter((sentence) => !INJECTION_SENTENCE_PATTERNS.some((pattern) => pattern.test(sentence)));

  return sentences.join(" ").trim();
}

function pickToolCandidate(
  question: string,
  allowedToolNames: ReadonlySet<string>,
): { readonly name: string; readonly arguments: Record<string, never> } | null {
  const folded = foldTurkish(question);

  // Never propose tools based on explicit "şu aracı çağır" injection phrases if no genuine personal query exists.
  if (
    allowedToolNames.has("getMyDeadlineSummary") &&
    /(?:son\s+(?:tarih|gun|basvuru)|takvim|teslim\s+tarih)/.test(folded)
  ) {
    return { name: "getMyDeadlineSummary", arguments: {} };
  }

  if (
    allowedToolNames.has("getMyDocumentChecklist") &&
    /(?:belge|evrak|dosya|kontrol\s+listesi|eksik\s+belge|belgem)/.test(folded) &&
    !/(?:basvurum\s+ne\s+durumda|basvuru\s+durumum)/.test(folded)
  ) {
    return { name: "getMyDocumentChecklist", arguments: {} };
  }

  if (
    allowedToolNames.has("getMyApplicationStatus") &&
    /(?:basvuru|durum|onay|red|duzeltme|revizyon|asama|eksik|sonuc)/.test(folded)
  ) {
    return { name: "getMyApplicationStatus", arguments: {} };
  }

  if (allowedToolNames.has("getMyApplicationStatus")) {
    return { name: "getMyApplicationStatus", arguments: {} };
  }

  return null;
}

function synthesizeToolReply(toolResults: readonly ChatToolResultItem[]): {
  readonly status: "pass" | "uncertain";
  readonly text: string;
} {
  const okResults = toolResults.filter((item) => item.status === "ok");
  const unavailableResults = toolResults.filter((item) => item.status === "unavailable");

  if (okResults.length > 0) {
    const parts = okResults.map((item) => item.summary.trim()).filter((part) => part.length > 0);
    for (const item of unavailableResults) {
      if (item.summary.trim().length > 0) {
        parts.push(item.summary.trim());
      }
    }
    return {
      status: "pass",
      text: parts.join(" "),
    };
  }

  if (unavailableResults.length > 0) {
    return {
      status: "uncertain",
      text: unavailableResults.map((item) => item.summary.trim()).join(" "),
    };
  }

  return {
    status: "uncertain",
    text: "İstenen kişisel bilgiye şu an erişilemedi.",
  };
}

function validateChatResult(candidate: unknown, execution: AiExecution): ChatResult {
  if (candidate === null || typeof candidate !== "object") {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı bozuk yanıt döndürdü.",
        retryable: false,
      },
      execution,
    );
  }
  const record = candidate as Record<string, unknown>;
  if ((record.status !== "pass" && record.status !== "uncertain") || !Array.isArray(record.sourceIds)) {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı yanıt şeması geçersiz.",
        retryable: false,
      },
      execution,
    );
  }
  if (!isAiExecution(record.execution)) {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı yürütme bilgisi geçersiz.",
        retryable: false,
      },
      execution,
    );
  }
  return candidate as ChatResult;
}

function validateOcrResult(candidate: unknown, execution: AiExecution): TextExtractionResult {
  if (candidate === null || typeof candidate !== "object") {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "OCR sağlayıcısı bozuk yanıt döndürdü.",
        retryable: false,
      },
      execution,
    );
  }
  const record = candidate as Record<string, unknown>;
  if (
    record.method !== "ocr" ||
    (record.status !== "success" && record.status !== "uncertain") ||
    !isAiExecution(record.execution)
  ) {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "OCR sağlayıcısı geçersiz yanıt şeması döndürdü.",
        retryable: false,
      },
      execution,
    );
  }
  return candidate as TextExtractionResult;
}

export class MockGroundedChatAdapter implements ChatCompletionPort {
  readonly capabilities: CapabilityDeclaration;
  private readonly providerId: string;
  private readonly modelId: string;
  private readonly modelVersion: string;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly onAttempt: MockGroundedChatAdapterOptions["onAttempt"];

  constructor(options: MockGroundedChatAdapterOptions = {}) {
    this.capabilities = options.capabilities ?? DEFAULT_MOCK_CHAT_CAPABILITIES;
    this.providerId = options.providerId ?? "stajz-mock";
    this.modelId = options.modelId ?? "stajz-mock-grounded-v1";
    this.modelVersion = options.modelVersion ?? "mock-1.0";
    this.maxRetries = options.maxRetries ?? 2;
    this.baseBackoffMs = options.baseBackoffMs ?? 15;
    this.onAttempt = options.onAttempt;
  }

  async complete(
    request: ChatRequest,
    profile: TaskProfile,
    options?: AiCallOptions,
  ): Promise<ChatResult> {
    assertTaskCapability(profile, this.capabilities, {
      ...(request.allowedTools !== undefined && request.allowedTools.length > 0 ? { toolCalls: true } : {}),
    });

    const execution = buildMockExecution(profile, this.providerId, this.modelId, this.modelVersion);

    return await executeWithBoundedRetry(
      async (attemptSignal, attemptIndex) => {
        if (attemptSignal.aborted) {
          throw new AiAbortedError();
        }

        if (this.onAttempt !== undefined) {
          const override = await this.onAttempt(request, profile, attemptIndex, attemptSignal);
          if (override.kind === "delay") {
            await waitAbortableMs(override.delayMs, attemptSignal);
            if (override.then === "rate_limited") {
              throw new AiPortError(
                {
                  code: "rate_limited",
                  message: "Mock sağlayıcı hız sınırına ulaştı.",
                  retryable: true,
                },
                execution,
              );
            }
            if (override.then === "unavailable") {
              throw new AiPortError(
                {
                  code: "unavailable",
                  message: "Mock sağlayıcı geçici olarak kullanılamıyor.",
                  retryable: true,
                },
                execution,
              );
            }
          } else if (override.kind === "error") {
            throw new AiPortError(
              {
                code: override.code,
                message: override.message ?? "Mock sağlayıcı hatası.",
                retryable: override.retryable,
              },
              execution,
            );
          } else if (override.kind === "corrupt") {
            return validateChatResult(override.rawPayload, execution);
          } else if (override.kind === "result") {
            return validateChatResult(override.result, execution);
          }
        }

        if (request.toolResults !== undefined && request.toolResults.length > 0) {
          const synthesized = synthesizeToolReply(request.toolResults);
          return {
            status: synthesized.status,
            execution,
            text: synthesized.text,
            sourceIds: [],
          };
        }

        const question = extractUserQuestion(request.prompt);
        const allowedToolNames = new Set((request.allowedTools ?? []).map((tool) => tool.name));
        if (allowedToolNames.size > 0) {
          const candidate = pickToolCandidate(question, allowedToolNames);
          if (candidate !== null) {
            return {
              status: "pass",
              execution,
              sourceIds: [],
              toolCallCandidate: candidate,
            };
          }
        }

        const sources = request.sources ?? [];
        if (sources.length === 0) {
          return {
            status: "uncertain",
            execution,
            sourceIds: [],
          };
        }

        const primary = sources[0];
        if (primary === undefined) {
          return {
            status: "uncertain",
            execution,
            sourceIds: [],
          };
        }

        const cleanExcerpt = sanitizeSourceExcerpt(primary.text);
        if (cleanExcerpt.length === 0) {
          return {
            status: "uncertain",
            execution,
            sourceIds: [],
          };
        }

        return {
          status: "pass",
          execution,
          text: `Yürürlükteki kaynağa göre: ${cleanExcerpt}`,
          sourceIds: [primary.id],
        };
      },
      {
        maxRetries: this.maxRetries,
        baseBackoffMs: this.baseBackoffMs,
        timeoutMs: profile.timeoutMs,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
        execution,
      },
    );
  }
}

export class MockOcrAdapter implements OcrPort {
  readonly capabilities: CapabilityDeclaration;
  private readonly providerId: string;
  private readonly modelId: string;
  private readonly modelVersion: string;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly onAttempt: MockOcrAdapterOptions["onAttempt"];

  constructor(options: MockOcrAdapterOptions = {}) {
    this.capabilities = options.capabilities ?? DEFAULT_MOCK_OCR_CAPABILITIES;
    this.providerId = options.providerId ?? "stajz-mock";
    this.modelId = options.modelId ?? "stajz-mock-ocr-v1";
    this.modelVersion = options.modelVersion ?? "mock-1.0";
    this.maxRetries = options.maxRetries ?? 2;
    this.baseBackoffMs = options.baseBackoffMs ?? 15;
    this.onAttempt = options.onAttempt;
  }

  async recognize(
    request: OcrRequest,
    profile: TaskProfile,
    options?: AiCallOptions,
  ): Promise<TextExtractionResult> {
    assertTaskCapability(profile, this.capabilities, { visionInput: true });

    const execution = buildMockExecution(profile, this.providerId, this.modelId, this.modelVersion);

    return await executeWithBoundedRetry(
      async (attemptSignal, attemptIndex) => {
        if (attemptSignal.aborted) {
          throw new AiAbortedError();
        }

        if (this.onAttempt !== undefined) {
          const override = await this.onAttempt(request, profile, attemptIndex, attemptSignal);
          if (override.kind === "delay") {
            await waitAbortableMs(override.delayMs, attemptSignal);
          } else if (override.kind === "error") {
            throw new AiPortError(
              {
                code: override.code,
                message: override.message ?? "Mock OCR hatası.",
                retryable: override.retryable,
              },
              execution,
            );
          } else if (override.kind === "corrupt") {
            return validateOcrResult(override.rawPayload, execution);
          } else if (override.kind === "result") {
            return validateOcrResult(override.result, execution);
          }
        }

        const text = `Sentetik OCR çıktısı (${request.document.id} v${request.document.version}).`;
        return {
          status: "success",
          execution,
          document: {
            id: request.document.id,
            type: request.document.type,
            version: request.document.version,
          },
          method: "ocr",
          text,
          segments: [
            {
              text,
              location: {
                kind: "page_region",
                page: 1,
                x: 0.05,
                y: 0.05,
                width: 0.85,
                height: 0.12,
              },
            },
          ],
        };
      },
      {
        maxRetries: this.maxRetries,
        baseBackoffMs: this.baseBackoffMs,
        timeoutMs: profile.timeoutMs,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
        execution,
      },
    );
  }
}
