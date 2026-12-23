import {
  AiPortError,
  supportsTask,
  type ChatCompletionPort,
  type TaskProfile,
} from "@stajz/ai-core";
import type { AiExecution, ChatCitation, ChatUncertaintyReason } from "@stajz/contracts";
import type { AuthenticatedSession } from "@stajz/identity";
import { classifyQuestion } from "./classifier.js";
import { detectSourceConflicts } from "./conflict-detector.js";
import { auditModelOutput, buildGroundedChatRequest, toCitation } from "./prompt-audit.js";
import {
  buildRetrievalScopeFromSession,
  type KnowledgeRetrievalPort,
  type RetrievedKnowledgeChunk,
} from "./retrieval.js";

export const DEFAULT_CHAT_TASK_PROFILE: TaskProfile = {
  id: "chat-grounded-v1",
  version: "1",
  taskType: "chat",
  providerId: "unconfigured",
  modelId: "unconfigured",
  endpointProfileId: "disabled",
  dataClass: "internal",
  requiredCapability: "chat",
  timeoutMs: 15_000,
  maxInputTokens: 4_096,
  maxOutputTokens: 1_024,
  allowExternalProcessing: false,
};

export type VerifiedChatReply = {
  readonly content: string;
  readonly citations: readonly ChatCitation[];
  readonly uncertaintyFlag: boolean;
  readonly uncertaintyReason: ChatUncertaintyReason | null;
  readonly toolNamesUsed: readonly string[];
  readonly aiExecution: AiExecution;
};

export type ControlledChatError = {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
};

export type GenerateChatReplyOutcome =
  | { readonly kind: "reply"; readonly reply: VerifiedChatReply }
  | { readonly kind: "error"; readonly error: ControlledChatError; readonly aiExecution: AiExecution | null }
  | { readonly kind: "aborted" };

export type GenerateChatReplyInput = {
  readonly session: AuthenticatedSession;
  readonly threadScope: {
    readonly institutionId: string;
    readonly departmentId: string;
    readonly termId: string;
  };
  readonly question: string;
  readonly now: Date;
  readonly retrievalLimit?: number;
  readonly signal?: AbortSignal;
};

export type ChatServiceDependencies = {
  readonly retrievalPort: KnowledgeRetrievalPort;
  readonly chatPort?: ChatCompletionPort;
  readonly taskProfile?: TaskProfile;
  readonly defaultRetrievalLimit?: number;
};

export function buildDisabledExecution(profile: TaskProfile): AiExecution {
  return {
    mode: "disabled",
    isMock: false,
    providerId: null,
    modelId: null,
    modelVersion: null,
    taskProfileId: profile.id,
    taskProfileVersion: profile.version,
  };
}

function mapProviderError(error: unknown): ControlledChatError {
  if (error instanceof AiPortError) {
    if (error.error.code === "timeout") {
      return {
        code: "AI_TIMEOUT",
        message: "Yanıt servisi zaman aşımına uğradı. Lütfen tekrar deneyin.",
        retryable: true,
      };
    }
    if (error.error.code === "rate_limited") {
      return {
        code: "AI_RATE_LIMITED",
        message: "Yanıt servisi şu anda yoğun. Lütfen kısa süre sonra tekrar deneyin.",
        retryable: true,
      };
    }
    if (error.error.code === "unavailable") {
      return {
        code: "AI_UNAVAILABLE",
        message: "Yapay zeka yanıt servisine şu anda ulaşılamıyor.",
        retryable: error.error.retryable,
      };
    }
    return {
      code: "AI_PROVIDER_ERROR",
      message: "Yanıt üretilirken teknik bir hata oluştu.",
      retryable: error.error.retryable,
    };
  }

  return {
    code: "AI_PROVIDER_ERROR",
    message: "Yanıt üretilirken teknik bir hata oluştu.",
    retryable: true,
  };
}

class RequestAbortedError extends Error {
  constructor() {
    super("Request aborted");
    this.name = "RequestAbortedError";
  }
}

async function runWithTimeoutAndAbort<T>(
  operation: () => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw new RequestAbortedError();
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const operationPromise = operation();
  // Prevent unhandled rejection if abort or timeout settles the race first.
  operationPromise.catch(() => {});

  try {
    const guards: Promise<never>[] = [
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new AiPortError({
              code: "timeout",
              message: "Yanıt servisi zaman aşımına uğradı.",
              retryable: true,
            }),
          );
        }, timeoutMs);
      }),
    ];

    if (signal !== undefined) {
      guards.push(
        new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(new RequestAbortedError());
          signal.addEventListener("abort", onAbort, { once: true });
        }),
      );
    }

    return await Promise.race([operationPromise, ...guards]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal !== undefined && onAbort !== undefined) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

function formatConflictMessage(chunks: readonly RetrievedKnowledgeChunk[]): string {
  const sourceLabels = chunks.map(
    (chunk) => `${chunk.title} (sürüm ${chunk.version}, ${chunk.pageOrSectionRef})`,
  );
  return `Yürürlükteki kaynaklar arasında çelişki bulunduğu için tek bir cevap seçilemedi: ${sourceLabels.join(" ve ")}. Güncel uygulama için lütfen bölüm staj komisyonuna danışın.`;
}

export class ChatService {
  private readonly retrievalPort: KnowledgeRetrievalPort;
  private readonly chatPort: ChatCompletionPort | undefined;
  private readonly taskProfile: TaskProfile;
  private readonly defaultRetrievalLimit: number;

  constructor(dependencies: ChatServiceDependencies) {
    this.retrievalPort = dependencies.retrievalPort;
    this.chatPort = dependencies.chatPort;
    this.taskProfile = dependencies.taskProfile ?? DEFAULT_CHAT_TASK_PROFILE;
    this.defaultRetrievalLimit = dependencies.defaultRetrievalLimit ?? 5;
  }

  async generateReply(input: GenerateChatReplyInput): Promise<GenerateChatReplyOutcome> {
    const scope = buildRetrievalScopeFromSession(input.session, {
      institutionId: input.threadScope.institutionId,
      departmentId: input.threadScope.departmentId,
      termId: input.threadScope.termId,
      now: input.now,
    });

    if (input.signal?.aborted) {
      return { kind: "aborted" };
    }

    const disabledExec = buildDisabledExecution(this.taskProfile);
    const classification = classifyQuestion(input.question);

    if (classification.kind === "out_of_scope") {
      const content =
        classification.topicHint === "ime"
          ? "Bu asistan yalnızca zorunlu staj süreçleri kapsamındaki soruları yanıtlar; İşletmede Mesleki Eğitim (İME) kapsam dışındadır. Zorunlu staj yönergesi, belgeler, süre ve takvim hakkında soru sorabilirsiniz."
          : "Bu soru staj kapsamı dışındadır. Zorunlu staj yönergesi, staj belgeleri, süre kuralları ve bölüm duyuruları hakkında yardımcı olabilirim.";
      return {
        kind: "reply",
        reply: {
          content,
          citations: [],
          uncertaintyFlag: true,
          uncertaintyReason: "out_of_scope",
          toolNamesUsed: [],
          aiExecution: disabledExec,
        },
      };
    }

    if (classification.kind === "personal") {
      if (classification.subKind === "cross_student") {
        return {
          kind: "reply",
          reply: {
            content:
              "Başka öğrencilerin başvuru, belge veya sicil bilgilerine erişemezsiniz. Kimlik ve erişim kapsamı yalnızca doğrulanmış sunucu oturumundan belirlenir.",
            citations: [],
            uncertaintyFlag: false,
            uncertaintyReason: null,
            toolNamesUsed: [],
            aiExecution: disabledExec,
          },
        };
      }

      return {
        kind: "reply",
        reply: {
          content:
            "Kişisel başvuru ve belge durumu sorgulama araçları bu sürümde henüz etkin değil. Güncel durumunuzu Başvurularım ekranından kontrol edebilir veya staj komisyonunuzla iletişime geçebilirsiniz.",
          citations: [],
          uncertaintyFlag: true,
          uncertaintyReason: "personal_tools_unavailable",
          toolNamesUsed: [],
          aiExecution: disabledExec,
        },
      };
    }

    const limit = input.retrievalLimit ?? this.defaultRetrievalLimit;
    const chunks = await this.retrievalPort.retrieve({
      query: input.question,
      institutionId: scope.institutionId,
      departmentId: scope.departmentId,
      termId: scope.termId,
      effectiveDate: scope.effectiveDate,
      limit,
    });

    if (input.signal?.aborted) {
      return { kind: "aborted" };
    }

    if (chunks.length === 0) {
      return {
        kind: "reply",
        reply: {
          content:
            "Bu soruyla eşleşen yürürlükte ve yetkili bir bilgi kaynağı bulunamadı. Tahmin yürütmeden doğru bilgi alabilmeniz için lütfen bölüm staj komisyonuna başvurun.",
          citations: [],
          uncertaintyFlag: true,
          uncertaintyReason: "no_source",
          toolNamesUsed: [],
          aiExecution: disabledExec,
        },
      };
    }

    const conflict = detectSourceConflicts(chunks);
    if (conflict.hasConflict) {
      return {
        kind: "reply",
        reply: {
          content: formatConflictMessage(conflict.conflictingChunks),
          citations: conflict.conflictingChunks.map(toCitation),
          uncertaintyFlag: true,
          uncertaintyReason: "conflicting_sources",
          toolNamesUsed: [],
          aiExecution: disabledExec,
        },
      };
    }

    if (this.chatPort === undefined) {
      return {
        kind: "error",
        error: {
          code: "AI_DISABLED",
          message:
            "Yapay zeka yanıt servisi şu anda kapalı. Bilgi merkezindeki kaynakları inceleyebilir veya staj komisyonuna başvurabilirsiniz.",
          retryable: false,
        },
        aiExecution: disabledExec,
      };
    }

    if (!supportsTask(this.taskProfile, this.chatPort.capabilities)) {
      return {
        kind: "error",
        error: {
          code: "AI_CAPABILITY_MISMATCH",
          message: "Yapılandırılan yapay zeka sağlayıcısı sohbet yanıtı yeteneğini desteklemiyor.",
          retryable: false,
        },
        aiExecution: null,
      };
    }

    const chatRequest = buildGroundedChatRequest(input.question, chunks);

    try {
      const chatPort = this.chatPort;
      const result = await runWithTimeoutAndAbort(
        () => chatPort.complete(chatRequest, this.taskProfile),
        this.taskProfile.timeoutMs,
        input.signal,
      );

      if (input.signal?.aborted) {
        return { kind: "aborted" };
      }

      const audited = auditModelOutput(result, chunks);
      if (audited.kind === "invalid_execution") {
        return {
          kind: "error",
          error: {
            code: "AI_INVALID_RESPONSE",
            message: "Yanıt servisi geçersiz yürütme bilgisi döndürdü.",
            retryable: true,
          },
          aiExecution: null,
        };
      }

      if (audited.kind === "uncertain") {
        return {
          kind: "reply",
          reply: {
            content:
              "Model yanıtı yürürlükteki yetkili kaynaklarla doğrulanamadığı için gösterilemedi. Lütfen ilgili kaynakları inceleyin veya bölüm staj komisyonuna başvurun.",
            citations: [],
            uncertaintyFlag: true,
            uncertaintyReason: audited.reason,
            toolNamesUsed: [],
            aiExecution: audited.aiExecution,
          },
        };
      }

      return {
        kind: "reply",
        reply: {
          content: audited.content,
          citations: audited.citations,
          uncertaintyFlag: false,
          uncertaintyReason: null,
          toolNamesUsed: [],
          aiExecution: audited.aiExecution,
        },
      };
    } catch (error) {
      if (error instanceof RequestAbortedError || input.signal?.aborted) {
        return { kind: "aborted" };
      }
      // ChatCompletionPort / AiPortError does not expose the connected provider's execution mode
      // (mock/local/hosted) on failure; never mislabel a connected provider as "disabled" or fabricate a mode.
      return {
        kind: "error",
        error: mapProviderError(error),
        aiExecution: null,
      };
    }
  }
}
