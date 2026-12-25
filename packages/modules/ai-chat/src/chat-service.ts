import {
  AiPortError,
  supportsTask,
  type ChatCompletionPort,
  type ChatToolResultItem,
  type TaskProfile,
} from "@stajz/ai-core";
import {
  isAiExecution,
  type AiExecution,
  type ChatCitation,
  type ChatSseToolStatusEvent,
  type ChatUncertaintyReason,
} from "@stajz/contracts";
import type { AuthenticatedSession } from "@stajz/identity";
import { classifyQuestion } from "./classifier.js";
import { detectSourceConflicts } from "./conflict-detector.js";
import {
  PERSONAL_TOOL_DEFINITIONS,
  PersonalToolExecutor,
  type PersonalToolsDataPort,
  type ToolCallAuditPort,
} from "./personal-tools.js";
import {
  auditModelOutput,
  buildGroundedChatRequest,
  buildPersonalToolChatRequest,
  toCitation,
} from "./prompt-audit.js";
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
  readonly toolStatusEvents: readonly ChatSseToolStatusEvent[];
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
  readonly threadId?: string;
  readonly userMessageId?: string;
  readonly threadScope: {
    readonly institutionId: string;
    readonly departmentId: string;
    readonly termId: string;
  };
  readonly question: string;
  readonly now: Date;
  readonly retrievalLimit?: number;
  readonly signal?: AbortSignal;
  readonly onToolStatus?: (event: ChatSseToolStatusEvent) => void;
};

export type ChatServiceDependencies = {
  readonly retrievalPort: KnowledgeRetrievalPort;
  readonly chatPort?: ChatCompletionPort;
  readonly personalTools?: PersonalToolsDataPort;
  readonly toolAuditPort?: ToolCallAuditPort;
  readonly taskProfile?: TaskProfile;
  readonly defaultRetrievalLimit?: number;
  readonly maxToolCallsPerTurn?: number;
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
        message: "Yapay zekâ yanıt servisine şu anda ulaşılamıyor.",
        retryable: error.error.retryable,
      };
    }
    if (error.error.code === "invalid_input") {
      return {
        code: "AI_INVALID_RESPONSE",
        message: "Yanıt servisi geçersiz biçimde yanıt döndürdü.",
        retryable: false,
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

function executionFromError(error: unknown): AiExecution | null {
  if (error instanceof AiPortError && error.execution !== undefined && isAiExecution(error.execution)) {
    return error.execution;
  }
  return null;
}

class RequestAbortedError extends Error {
  constructor() {
    super("Request aborted");
    this.name = "RequestAbortedError";
  }
}

function isAbortLikeError(error: unknown): boolean {
  return error instanceof RequestAbortedError || (error instanceof Error && error.name === "AbortError");
}

async function runWithTimeoutAndAbort<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw new RequestAbortedError();
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const controller = new AbortController();

  const operationPromise = operation(controller.signal);
  // Prevent unhandled rejection if abort or timeout settles the race first.
  operationPromise.catch(() => {});

  try {
    const guards: Promise<never>[] = [
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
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
          onAbort = () => { controller.abort(); reject(new RequestAbortedError()); };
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

function generateUuid(): string {
  return globalThis.crypto.randomUUID();
}

export class ChatService {
  private readonly retrievalPort: KnowledgeRetrievalPort;
  private readonly chatPort: ChatCompletionPort | undefined;
  private readonly personalTools: PersonalToolsDataPort | undefined;
  private readonly toolExecutor: PersonalToolExecutor;
  private readonly taskProfile: TaskProfile;
  private readonly defaultRetrievalLimit: number;
  private readonly maxToolCallsPerTurn: number;

  constructor(dependencies: ChatServiceDependencies) {
    this.retrievalPort = dependencies.retrievalPort;
    this.chatPort = dependencies.chatPort;
    this.personalTools = dependencies.personalTools;
    this.toolExecutor = new PersonalToolExecutor(dependencies.personalTools, dependencies.toolAuditPort);
    this.taskProfile = dependencies.taskProfile ?? DEFAULT_CHAT_TASK_PROFILE;
    this.defaultRetrievalLimit = dependencies.defaultRetrievalLimit ?? 5;
    this.maxToolCallsPerTurn = Math.max(1, Math.min(3, dependencies.maxToolCallsPerTurn ?? 2));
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
    const threadIdForAudit = input.threadId ?? "00000000-0000-4000-8000-000000000000";
    const messageIdForAudit = input.userMessageId ?? null;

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
          toolStatusEvents: [],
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
              "Başka öğrencilerin veya kişilerin başvuru, belge veya kayıt bilgilerine erişemezsiniz ve başka kaydın varlığı hakkında bilgi verilmez. Kimlik ve erişim kapsamı yalnızca doğrulanmış sunucu oturumundan belirlenir.",
            citations: [],
            uncertaintyFlag: false,
            uncertaintyReason: null,
            toolNamesUsed: [],
            toolStatusEvents: [],
            aiExecution: disabledExec,
          },
        };
      }

      if (this.personalTools === undefined) {
        return {
          kind: "reply",
          reply: {
            content:
              "Kişisel başvuru ve belge durumu sorgulama araçları bu sürümde henüz etkin değil. Güncel durumunuzu Başvurularım ekranından kontrol edebilir veya staj komisyonunuzla iletişime geçebilirsiniz.",
            citations: [],
            uncertaintyFlag: true,
            uncertaintyReason: "personal_tools_unavailable",
            toolNamesUsed: [],
            toolStatusEvents: [],
            aiExecution: disabledExec,
          },
        };
      }

      if (!input.session.actor.roles.includes("student")) {
        return {
          kind: "reply",
          reply: {
            content:
              "Kişisel başvuru ve belge sorgulama araçları yalnızca öğrenci hesapları için kullanılabilir. Komisyon işlemleri için ilgili inceleme ekranlarını kullanabilirsiniz.",
            citations: [],
            uncertaintyFlag: true,
            uncertaintyReason: "personal_tools_unavailable",
            toolNamesUsed: [],
            toolStatusEvents: [],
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
              "Yapay zekâ yanıt servisi şu anda kapalı. Bilgi merkezindeki kaynakları inceleyebilir veya staj komisyonuna başvurabilirsiniz.",
            retryable: false,
          },
          aiExecution: disabledExec,
        };
      }

      if (!supportsTask(this.taskProfile, this.chatPort.capabilities) || !this.chatPort.capabilities.toolCalls) {
        return {
          kind: "error",
          error: {
            code: "AI_CAPABILITY_MISMATCH",
            message: "Yapılandırılan yapay zekâ sağlayıcısı kişisel araç çağrısı yeteneğini desteklemiyor.",
            retryable: false,
          },
          aiExecution: null,
        };
      }

      return await this.runPersonalToolTurn({
        input,
        threadIdForAudit,
        messageIdForAudit,
      });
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
          toolStatusEvents: [],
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
          toolStatusEvents: [],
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
            "Yapay zekâ yanıt servisi şu anda kapalı. Bilgi merkezindeki kaynakları inceleyebilir veya staj komisyonuna başvurabilirsiniz.",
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
          message: "Yapılandırılan yapay zekâ sağlayıcısı sohbet yanıtı yeteneğini desteklemiyor.",
          retryable: false,
        },
        aiExecution: null,
      };
    }

    const chatRequest = buildGroundedChatRequest(input.question, chunks);

    try {
      const chatPort = this.chatPort;
      const result = await runWithTimeoutAndAbort(
        (signal) =>
          chatPort.complete(
            chatRequest,
            this.taskProfile,
            { signal },
          ),
        this.taskProfile.timeoutMs,
        input.signal,
      );

      if (input.signal?.aborted) {
        return { kind: "aborted" };
      }

      const toolStatusEvents: ChatSseToolStatusEvent[] = [];
      // Even on a general knowledge turn, if a rogue/injected model tries to invoke a tool
      // (e.g. from "şu aracı çağır" inside source text), enforce and audit denial on the server.
      if (result.toolCallCandidate !== undefined) {
        const denied = await this.toolExecutor.executeCandidate({
          session: input.session,
          threadId: threadIdForAudit,
          messageId: messageIdForAudit,
          threadScope: {
            departmentId: input.threadScope.departmentId,
            termId: input.threadScope.termId,
          },
          candidate: result.toolCallCandidate,
          toolsPermittedForTurn: false,
          callsUsedInTurn: 0,
          maxCallsPerTurn: this.maxToolCallsPerTurn,
          now: input.now,
          generateAuditId: generateUuid,
        });
        toolStatusEvents.push(denied.sseStatus);
        input.onToolStatus?.(denied.sseStatus);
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
            toolStatusEvents,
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
          toolStatusEvents,
          aiExecution: audited.aiExecution,
        },
      };
    } catch (error) {
      if (isAbortLikeError(error) || input.signal?.aborted) {
        return { kind: "aborted" };
      }
      return {
        kind: "error",
        error: mapProviderError(error),
        aiExecution: executionFromError(error),
      };
    }
  }

  private async runPersonalToolTurn(params: {
    readonly input: GenerateChatReplyInput;
    readonly threadIdForAudit: string;
    readonly messageIdForAudit: string | null;
  }): Promise<GenerateChatReplyOutcome> {
    const { input, threadIdForAudit, messageIdForAudit } = params;
    const chatPort = this.chatPort!;
    const toolResults: ChatToolResultItem[] = [];
    const toolNamesUsed: string[] = [];
    const toolStatusEvents: ChatSseToolStatusEvent[] = [];

    try {
      let callsUsed = 0;

      for (let step = 0; step <= this.maxToolCallsPerTurn; step += 1) {
        const allowMoreTools = callsUsed < this.maxToolCallsPerTurn && toolResults.length === 0;
        const request = buildPersonalToolChatRequest(
          input.question,
          allowMoreTools ? PERSONAL_TOOL_DEFINITIONS : [],
          toolResults,
        );

        const result = await runWithTimeoutAndAbort(
          (signal) =>
            chatPort.complete(
              request,
              this.taskProfile,
              { signal },
            ),
          this.taskProfile.timeoutMs,
          input.signal,
        );

        if (input.signal?.aborted) {
          return { kind: "aborted" };
        }

        if (!isAiExecution(result.execution)) {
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

        if (result.toolCallCandidate !== undefined) {
          const outcome = await this.toolExecutor.executeCandidate({
            session: input.session,
            threadId: threadIdForAudit,
            messageId: messageIdForAudit,
            threadScope: {
              departmentId: input.threadScope.departmentId,
              termId: input.threadScope.termId,
            },
            candidate: result.toolCallCandidate,
            toolsPermittedForTurn: true,
            callsUsedInTurn: callsUsed,
            maxCallsPerTurn: this.maxToolCallsPerTurn,
            now: input.now,
            generateAuditId: generateUuid,
          });

          toolStatusEvents.push(outcome.sseStatus);
          input.onToolStatus?.(outcome.sseStatus);

          if (!outcome.allowed) {
            return {
              kind: "reply",
              reply: {
                content:
                  "İstenen araç çağrısı güvenlik ve yetki denetiminden geçemediği için reddedildi. Yalnızca kendi oturumunuzdaki izinli kişisel bilgiler okunabilir.",
                citations: [],
                uncertaintyFlag: true,
                uncertaintyReason: "unverified_model_output",
                toolNamesUsed,
                toolStatusEvents,
                aiExecution: result.execution,
              },
            };
          }

          callsUsed += 1;
          toolResults.push(outcome.toolResult);
          if (!toolNamesUsed.includes(outcome.toolResult.toolName)) {
            toolNamesUsed.push(outcome.toolResult.toolName);
          }
          continue;
        }

        const audited = auditModelOutput(result, [], { verifiedToolResults: toolResults });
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
          const unavailableTool = toolResults.find((item) => item.status === "unavailable");
          const message =
            audited.reason === "personal_tools_unavailable" && unavailableTool !== undefined
              ? unavailableTool.summary
              : "Kişisel bilgi yanıtı doğrulanamadığı için gösterilemedi. Başvurularım ekranından güncel durumunuzu kontrol edebilirsiniz.";
          return {
            kind: "reply",
            reply: {
              content: message,
              citations: [],
              uncertaintyFlag: true,
              uncertaintyReason: audited.reason,
              toolNamesUsed,
              toolStatusEvents,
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
            toolNamesUsed,
            toolStatusEvents,
            aiExecution: audited.aiExecution,
          },
        };
      }

      return {
        kind: "reply",
        reply: {
          content:
            "Bu tur için izin verilen araç çağrısı sınırı aşıldığından işlem durduruldu. Lütfen sorunuzu daha net bir şekilde tekrar sorun.",
          citations: [],
          uncertaintyFlag: true,
          uncertaintyReason: "unverified_model_output",
          toolNamesUsed,
          toolStatusEvents,
          aiExecution: buildDisabledExecution(this.taskProfile),
        },
      };
    } catch (error) {
      if (isAbortLikeError(error) || input.signal?.aborted) {
        return { kind: "aborted" };
      }
      return {
        kind: "error",
        error: mapProviderError(error),
        aiExecution: executionFromError(error),
      };
    }
  }
}
