import { createHash, randomUUID } from "node:crypto";
import { Type } from "@sinclair/typebox";
import {
  assertChatAccess,
  buildRetrievalScopeFromSession,
  ChatDomainError,
  ChatService,
  resolveDefaultDepartmentIdForSession,
  type ChatRepositoryPort,
  type DocumentChecklistPort,
  type KnowledgeRetrievalPort,
  type PersonalToolsDataPort,
  type ToolCallAuditPort,
} from "@stajz/ai-chat";
import type { ChatCompletionPort, TaskProfile } from "@stajz/ai-core";
import {
  ApiErrorResponseSchema,
  ChatFeedbackQueueListResponseSchema,
  ChatFeedbackQueueStatusSchema,
  ChatMessageListResponseSchema,
  ChatThreadListResponseSchema,
  CreateChatFeedbackBodySchema,
  CreateChatFeedbackResponseSchema,
  CreateChatThreadBodySchema,
  CreateChatThreadResponseSchema,
  ResolveChatFeedbackQueueBodySchema,
  ResolveChatFeedbackQueueResponseSchema,
  SendChatMessageBodySchema,
  type ChatFeedbackQueueStatus,
  type ChatSseToolStatusEvent,
  type CreateChatFeedbackBody,
  type CreateChatThreadBody,
  type ResolveChatFeedbackQueueBody,
  type SendChatMessageBody,
} from "@stajz/contracts";
import {
  PostgresChatRepository,
  PostgresKnowledgeRetrievalRepository,
  PostgresPersonalToolsRepository,
  type createDatabase,
} from "@stajz/postgres";
import { HttpFailure } from "../http/failure.js";
import { idempotencyKey } from "../http/idempotency.js";
import type { RouteModule } from "../http/route-context.js";
import { readChatRouteConfig } from "./chat/config.js";
import { splitVerifiedTextIntoChunks, waitAbortable, writeSseEvent } from "./chat/sse.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

const ThreadParamsSchema = Type.Object(
  { threadId: Type.String({ pattern: UUID_PATTERN }) },
  { additionalProperties: false },
);

const MessageParamsSchema = Type.Object(
  { messageId: Type.String({ pattern: UUID_PATTERN }) },
  { additionalProperties: false },
);

const FeedbackParamsSchema = Type.Object(
  { feedbackId: Type.String({ pattern: UUID_PATTERN }) },
  { additionalProperties: false },
);

const PaginationQuerySchema = Type.Object(
  {
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  },
  { additionalProperties: false },
);

const FeedbackQueueQuerySchema = Type.Object(
  {
    departmentId: Type.Optional(Type.String({ pattern: UUID_PATTERN })),
    status: Type.Optional(ChatFeedbackQueueStatusSchema),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  },
  { additionalProperties: false },
);

export type ChatRoutesOptions = {
  readonly chatPort?: ChatCompletionPort;
  readonly taskProfile?: TaskProfile;
  readonly retrievalPort?: KnowledgeRetrievalPort;
  readonly chatRepository?: ChatRepositoryPort;
  readonly personalTools?: PersonalToolsDataPort;
  readonly documentChecklistPort?: DocumentChecklistPort;
  readonly toolAuditPort?: ToolCallAuditPort;
  readonly maxMessageLength?: number;
  readonly defaultPageLimit?: number;
  readonly maxPageLimit?: number;
  readonly retrievalLimit?: number;
  readonly deltaChunkSize?: number;
  readonly deltaDelayMs?: number;
  readonly turnLockTtlMs?: number;
  readonly maxToolCallsPerTurn?: number;
};

function toHttpFailure(error: unknown): never {
  if (error instanceof ChatDomainError) {
    throw new HttpFailure(error.statusCode, error.internalError, error.publicCode);
  }
  if (error instanceof Error && error.message === "INVALID_CURSOR") {
    throw new HttpFailure(400, {
      code: "invalid_input",
      message: "Sayfalama imleci geçersiz.",
      retryable: false,
    });
  }
  throw error;
}

function hashTurnPayload(trimmedContent: string): string {
  return createHash("sha256").update(JSON.stringify({ content: trimmedContent })).digest("hex");
}

function assertCommissionFeedbackQueueAccess(roles: readonly string[]): void {
  if (!roles.includes("commission") || roles.includes("admin")) {
    throw new HttpFailure(403, {
      code: "forbidden",
      message: "Olumsuz geri bildirim kuyruğuna yalnızca ilgili bölümün komisyon üyeleri erişebilir.",
      retryable: false,
    });
  }
}

export function createChatRoutes(
  database: ReturnType<typeof createDatabase>,
  options?: ChatRoutesOptions,
): RouteModule {
  const envConfig = readChatRouteConfig();
  const maxMessageLength = options?.maxMessageLength ?? envConfig.maxMessageLength;
  const defaultPageLimit = options?.defaultPageLimit ?? envConfig.defaultPageLimit;
  const maxPageLimit = options?.maxPageLimit ?? envConfig.maxPageLimit;
  const retrievalLimit = options?.retrievalLimit ?? envConfig.retrievalLimit;
  const deltaChunkSize = options?.deltaChunkSize ?? envConfig.deltaChunkSize;
  const deltaDelayMs = options?.deltaDelayMs ?? 0;
  const turnLockTtlMs = options?.turnLockTtlMs ?? envConfig.turnLockTtlMs;
  const maxToolCallsPerTurn = options?.maxToolCallsPerTurn ?? envConfig.maxToolCallsPerTurn;

  const defaultPostgresRepo = options?.chatRepository === undefined ? new PostgresChatRepository(database.db) : null;
  const chatRepository: ChatRepositoryPort = options?.chatRepository ?? defaultPostgresRepo!;
  const retrievalPort = options?.retrievalPort ?? new PostgresKnowledgeRetrievalRepository(database.pool);
  const personalTools: PersonalToolsDataPort | undefined =
    options?.personalTools ??
    (database.pool !== undefined
      ? new PostgresPersonalToolsRepository(database.pool, options?.documentChecklistPort)
      : undefined);
  const toolAuditPort: ToolCallAuditPort | undefined =
    options?.toolAuditPort ?? (defaultPostgresRepo !== null ? defaultPostgresRepo : undefined);

  const chatService = new ChatService({
    retrievalPort,
    ...(options?.chatPort === undefined ? {} : { chatPort: options.chatPort }),
    ...(personalTools === undefined ? {} : { personalTools }),
    ...(toolAuditPort === undefined ? {} : { toolAuditPort }),
    ...(options?.taskProfile === undefined ? {} : { taskProfile: options.taskProfile }),
    defaultRetrievalLimit: retrievalLimit,
    maxToolCallsPerTurn,
  });

  return (app, context) => {
    app.get<{ Querystring: { limit?: number; cursor?: string } }>(
      "/api/v1/chat/threads",
      {
        schema: {
          querystring: PaginationQuerySchema,
          response: {
            200: ChatThreadListResponseSchema,
            400: ApiErrorResponseSchema,
            401: ApiErrorResponseSchema,
            403: ApiErrorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        reply.header("cache-control", "no-store");
        const session = await context.authenticate(request);
        try {
          assertChatAccess(session);
          const requestedLimit = request.query.limit ?? defaultPageLimit;
          if (requestedLimit > maxPageLimit) {
            throw new HttpFailure(400, {
              code: "invalid_input",
              message: `Sayfa sınırı en fazla ${maxPageLimit} olabilir.`,
              retryable: false,
            });
          }
          const page = await chatRepository.listThreads({
            ownerUserId: session.actor.userId,
            limit: requestedLimit,
            ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
          });
          return {
            items: page.items.map((thread) => ({
              threadId: thread.threadId,
              title: thread.title,
              departmentId: thread.departmentId,
              termId: thread.termId,
              updatedAt: thread.updatedAt.toISOString(),
            })),
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
          };
        } catch (error) {
          toHttpFailure(error);
        }
      },
    );

    app.post<{ Body: CreateChatThreadBody }>(
      "/api/v1/chat/threads",
      {
        schema: {
          body: CreateChatThreadBodySchema,
          response: {
            201: CreateChatThreadResponseSchema,
            400: ApiErrorResponseSchema,
            401: ApiErrorResponseSchema,
            403: ApiErrorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        reply.header("cache-control", "no-store");
        const session = await context.authenticateMutation(request);
        try {
          assertChatAccess(session);
          const departmentId = resolveDefaultDepartmentIdForSession(session);
          const scope = await chatRepository.resolveScopeForDepartment(departmentId);
          if (scope === null) {
            throw new HttpFailure(400, {
              code: "invalid_input",
              message: "Bölüm için aktif akademik dönem bulunamadı.",
              retryable: false,
            });
          }
          const trimmedTitle = request.body.title?.trim();
          const title = trimmedTitle !== undefined && trimmedTitle.length > 0 ? trimmedTitle : null;
          const now = context.now();
          const created = await chatRepository.createThread({
            threadId: randomUUID(),
            ownerUserId: session.actor.userId,
            departmentId: scope.departmentId,
            termId: scope.termId,
            title,
            now,
          });
          return reply.code(201).send({
            threadId: created.threadId,
            title: created.title,
            departmentId: created.departmentId,
            termId: created.termId,
            createdAt: created.createdAt.toISOString(),
          });
        } catch (error) {
          toHttpFailure(error);
        }
      },
    );

    app.get<{
      Params: { threadId: string };
      Querystring: { limit?: number; cursor?: string };
    }>(
      "/api/v1/chat/threads/:threadId/messages",
      {
        schema: {
          params: ThreadParamsSchema,
          querystring: PaginationQuerySchema,
          response: {
            200: ChatMessageListResponseSchema,
            400: ApiErrorResponseSchema,
            401: ApiErrorResponseSchema,
            403: ApiErrorResponseSchema,
            404: ApiErrorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        reply.header("cache-control", "no-store");
        const session = await context.authenticate(request);
        try {
          assertChatAccess(session);
          const requestedLimit = request.query.limit ?? defaultPageLimit;
          if (requestedLimit > maxPageLimit) {
            throw new HttpFailure(400, {
              code: "invalid_input",
              message: `Sayfa sınırı en fazla ${maxPageLimit} olabilir.`,
              retryable: false,
            });
          }
          const thread = await chatRepository.findThreadById(request.params.threadId);
          if (thread === null || thread.ownerUserId !== session.actor.userId) {
            throw new HttpFailure(404, {
              code: "not_found",
              message: "Sohbet bulunamadı.",
              retryable: false,
            });
          }
          const page = await chatRepository.listMessages({
            threadId: thread.threadId,
            limit: requestedLimit,
            ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
          });
          return {
            items: page.items.map((message) => ({
              messageId: message.messageId,
              role: message.role,
              content: message.content,
              citations: [...message.citations],
              uncertaintyFlag: message.uncertaintyFlag,
              uncertaintyReason: message.uncertaintyReason,
              toolNamesUsed: [...message.toolNamesUsed],
              aiExecution: message.aiExecution,
              createdAt: message.createdAt.toISOString(),
            })),
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
          };
        } catch (error) {
          toHttpFailure(error);
        }
      },
    );

    app.post<{
      Params: { threadId: string };
      Body: SendChatMessageBody;
    }>(
      "/api/v1/chat/threads/:threadId/messages",
      {
        schema: {
          params: ThreadParamsSchema,
          body: SendChatMessageBodySchema,
        },
      },
      async (request, reply) => {
        reply.header("cache-control", "no-store");
        const session = await context.authenticateMutation(request);
        try {
          assertChatAccess(session);
        } catch (error) {
          toHttpFailure(error);
        }

        const idemKey = idempotencyKey(request.headers["idempotency-key"]);

        const rawContent = request.body.content;
        const trimmedContent = rawContent.trim();
        if (trimmedContent.length === 0) {
          throw new HttpFailure(400, {
            code: "invalid_input",
            message: "Mesaj içeriği boş olamaz.",
            retryable: false,
          });
        }
        if (rawContent.length > maxMessageLength) {
          throw new HttpFailure(400, {
            code: "invalid_input",
            message: `Mesaj en fazla ${maxMessageLength} karakter olabilir.`,
            retryable: false,
          });
        }

        const thread = await chatRepository.findThreadById(request.params.threadId);
        if (thread === null || thread.ownerUserId !== session.actor.userId) {
          throw new HttpFailure(404, {
            code: "not_found",
            message: "Sohbet bulunamadı.",
            retryable: false,
          });
        }

        // Verify session scope authorization before acquiring turn lock or opening SSE stream.
        try {
          buildRetrievalScopeFromSession(session, {
            institutionId: thread.institutionId,
            departmentId: thread.departmentId,
            termId: thread.termId,
            now: context.now(),
          });
        } catch (error) {
          toHttpFailure(error);
        }

        const requestHash = hashTurnPayload(trimmedContent);
        const startNow = context.now();
        const lockToken = randomUUID();
        const lockExpiresAt = new Date(startNow.getTime() + turnLockTtlMs);

        // Short DB transaction: acquires persistent cross-process turn lock or returns replay/conflict.
        const turnState = await chatRepository.beginTurn({
          turnId: randomUUID(),
          userId: session.actor.userId,
          threadId: thread.threadId,
          idempotencyKey: idemKey,
          requestHash,
          userMessageId: randomUUID(),
          userContent: trimmedContent,
          lockToken,
          lockExpiresAt,
          now: startNow,
        });

        if (turnState.kind === "key_reused") {
          throw new HttpFailure(
            409,
            {
              code: "conflict",
              message: "İşlem anahtarı farklı bir mesaj için kullanıldı.",
              retryable: false,
            },
            "IDEMPOTENCY_KEY_REUSED",
          );
        }

        if (turnState.kind === "in_progress") {
          throw new HttpFailure(
            409,
            {
              code: "conflict",
              message: "Bu sohbette önceki yanıt henüz tamamlanmadı. Lütfen tamamlanmasını bekleyin.",
              retryable: true,
            },
            "CHAT_TURN_IN_PROGRESS",
          );
        }

        const abortController = new AbortController();
        const onResponseClose = () => {
          if (!reply.raw.writableEnded) {
            abortController.abort();
          }
        };
        const onRequestAborted = () => {
          abortController.abort();
        };
        reply.raw.on("close", onResponseClose);
        request.raw.on("aborted", onRequestAborted);

        if (turnState.kind === "replay") {
          try {
            const saved = turnState.assistantMessage;
            reply.hijack();
            reply.raw.writeHead(200, {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-store",
              connection: "keep-alive",
              "x-accel-buffering": "no",
              "x-request-id": request.id,
              "idempotent-replayed": "true",
            });
            reply.raw.flushHeaders();

            if (
              !writeSseEvent(
                reply.raw,
                "meta",
                {
                  messageId: saved.messageId,
                  threadId: thread.threadId,
                  aiExecution: saved.aiExecution,
                },
                abortController.signal,
              )
            ) {
              return;
            }

            for (const toolEvent of turnState.toolStatusEvents) {
              if (!writeSseEvent(reply.raw, "tool_status", toolEvent, abortController.signal)) {
                return;
              }
            }

            for (const chunkText of splitVerifiedTextIntoChunks(saved.content, deltaChunkSize)) {
              if (!writeSseEvent(reply.raw, "delta", { text: chunkText }, abortController.signal)) {
                return;
              }
            }

            for (const citation of saved.citations) {
              if (!writeSseEvent(reply.raw, "citation", citation, abortController.signal)) {
                return;
              }
            }

            if (saved.uncertaintyFlag && saved.uncertaintyReason !== null) {
              if (
                !writeSseEvent(
                  reply.raw,
                  "uncertainty",
                  {
                    reason: saved.uncertaintyReason,
                    message: saved.content,
                  },
                  abortController.signal,
                )
              ) {
                return;
              }
            }

            if (saved.aiExecution !== null) {
              writeSseEvent(
                reply.raw,
                "done",
                {
                  messageId: saved.messageId,
                  uncertaintyFlag: saved.uncertaintyFlag,
                  uncertaintyReason: saved.uncertaintyReason,
                  aiExecution: saved.aiExecution,
                },
                abortController.signal,
              );
            }

            if (!reply.raw.writableEnded && !reply.raw.destroyed) {
              reply.raw.end();
            }
          } finally {
            reply.raw.off("close", onResponseClose);
            request.raw.off("aborted", onRequestAborted);
          }
          return;
        }

        // Renew the turn lease periodically while long model calls run, without keeping any DB transaction open.
        const renewIntervalMs = Math.max(200, Math.floor(turnLockTtlMs / 2));
        const renewTimer =
          turnLockTtlMs >= 400
            ? setInterval(() => {
                const now = context.now();
                void chatRepository
                  .renewTurnLock({
                    turnId: turnState.turnId,
                    lockToken: turnState.lockToken,
                    lockExpiresAt: new Date(now.getTime() + turnLockTtlMs),
                    now,
                  })
                  .catch(() => undefined);
              }, renewIntervalMs)
            : undefined;
        renewTimer?.unref?.();

        let turnSettled = false;

        try {
          reply.hijack();
          reply.raw.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store",
            connection: "keep-alive",
            "x-accel-buffering": "no",
            "x-request-id": request.id,
          });
          reply.raw.flushHeaders();

          const assistantMessageId = randomUUID();
          const collectedToolEvents: ChatSseToolStatusEvent[] = [];

          const outcome = await chatService.generateReply({
            session,
            threadId: thread.threadId,
            userMessageId: turnState.userMessageId,
            threadScope: {
              institutionId: thread.institutionId,
              departmentId: thread.departmentId,
              termId: thread.termId,
            },
            question: trimmedContent,
            now: context.now(),
            retrievalLimit,
            signal: abortController.signal,
            onToolStatus: (event) => {
              collectedToolEvents.push(event);
            },
          });

          if (outcome.kind === "aborted" || abortController.signal.aborted) {
            await chatRepository.failTurn({
              turnId: turnState.turnId,
              lockToken: turnState.lockToken,
              errorPayload: null,
              now: context.now(),
            });
            turnSettled = true;
            if (!reply.raw.writableEnded && !reply.raw.destroyed) {
              reply.raw.end();
            }
            return;
          }

          if (outcome.kind === "error") {
            writeSseEvent(
              reply.raw,
              "meta",
              {
                messageId: assistantMessageId,
                threadId: thread.threadId,
                aiExecution: outcome.aiExecution,
              },
              abortController.signal,
            );
            writeSseEvent(reply.raw, "error", outcome.error, abortController.signal);
            await chatRepository.failTurn({
              turnId: turnState.turnId,
              lockToken: turnState.lockToken,
              errorPayload: outcome.error,
              now: context.now(),
            });
            turnSettled = true;
            if (!reply.raw.writableEnded && !reply.raw.destroyed) {
              reply.raw.end();
            }
            return;
          }

          const { reply: verifiedReply } = outcome;
          const toolEventsToSend =
            verifiedReply.toolStatusEvents.length > 0 ? verifiedReply.toolStatusEvents : collectedToolEvents;

          // Audit has already completed above; only verified text is streamed as delta events.
          if (
            !writeSseEvent(
              reply.raw,
              "meta",
              {
                messageId: assistantMessageId,
                threadId: thread.threadId,
                aiExecution: verifiedReply.aiExecution,
              },
              abortController.signal,
            )
          ) {
            return;
          }

          for (const toolEvent of toolEventsToSend) {
            if (!writeSseEvent(reply.raw, "tool_status", toolEvent, abortController.signal)) {
              return;
            }
          }

          const deltaChunks = splitVerifiedTextIntoChunks(verifiedReply.content, deltaChunkSize);
          for (let index = 0; index < deltaChunks.length; index += 1) {
            const chunkText = deltaChunks[index];
            if (chunkText === undefined) continue;
            if (index > 0 && deltaDelayMs > 0) {
              const continued = await waitAbortable(deltaDelayMs, abortController.signal);
              if (!continued) return;
            }
            if (!writeSseEvent(reply.raw, "delta", { text: chunkText }, abortController.signal)) {
              return;
            }
          }

          for (const citation of verifiedReply.citations) {
            if (!writeSseEvent(reply.raw, "citation", citation, abortController.signal)) {
              return;
            }
          }

          if (verifiedReply.uncertaintyFlag && verifiedReply.uncertaintyReason !== null) {
            if (
              !writeSseEvent(
                reply.raw,
                "uncertainty",
                {
                  reason: verifiedReply.uncertaintyReason,
                  message: verifiedReply.content,
                },
                abortController.signal,
              )
            ) {
              return;
            }
          }

          if (abortController.signal.aborted || reply.raw.destroyed) {
            return;
          }

          // Persist atomically only after verification and uninterrupted stream delivery.
          const assistantCreatedAt = new Date(
            Math.max(context.now().getTime(), turnState.userCreatedAt.getTime() + 1),
          );
          const completed = await chatRepository.completeTurn({
            turnId: turnState.turnId,
            lockToken: turnState.lockToken,
            assistantMessage: {
              messageId: assistantMessageId,
              threadId: thread.threadId,
              role: "assistant",
              content: verifiedReply.content,
              citations: verifiedReply.citations,
              uncertaintyFlag: verifiedReply.uncertaintyFlag,
              uncertaintyReason: verifiedReply.uncertaintyReason,
              toolNamesUsed: verifiedReply.toolNamesUsed,
              aiExecution: verifiedReply.aiExecution,
              createdAt: assistantCreatedAt,
            },
            toolStatusEvents: toolEventsToSend,
            now: context.now(),
          });
          turnSettled = true;

          if (!completed) {
            writeSseEvent(
              reply.raw,
              "error",
              {
                code: "CHAT_TURN_LOCK_LOST",
                message: "Yanıt kilidi zaman aşımına uğradı. Lütfen tekrar deneyin.",
                retryable: true,
              },
              abortController.signal,
            );
          } else {
            writeSseEvent(
              reply.raw,
              "done",
              {
                messageId: assistantMessageId,
                uncertaintyFlag: verifiedReply.uncertaintyFlag,
                uncertaintyReason: verifiedReply.uncertaintyReason,
                aiExecution: verifiedReply.aiExecution,
              },
              abortController.signal,
            );
          }

          if (!reply.raw.writableEnded && !reply.raw.destroyed) {
            reply.raw.end();
          }
        } catch (error) {
          if (!turnSettled) {
            await chatRepository
              .failTurn({
                turnId: turnState.turnId,
                lockToken: turnState.lockToken,
                errorPayload: { code: "INTERNAL_ERROR" },
                now: context.now(),
              })
              .catch(() => undefined);
            turnSettled = true;
          }
          if (!reply.raw.headersSent) {
            toHttpFailure(error);
          }
          if (!abortController.signal.aborted && !reply.raw.writableEnded && !reply.raw.destroyed) {
            writeSseEvent(
              reply.raw,
              "error",
              {
                code: "INTERNAL_ERROR",
                message: "Yanıt akışı sırasında beklenmeyen bir hata oluştu.",
                retryable: true,
              },
              abortController.signal,
            );
            reply.raw.end();
          }
        } finally {
          if (renewTimer !== undefined) clearInterval(renewTimer);
          reply.raw.off("close", onResponseClose);
          request.raw.off("aborted", onRequestAborted);
          if (!turnSettled) {
            await chatRepository
              .failTurn({
                turnId: turnState.turnId,
                lockToken: turnState.lockToken,
                errorPayload: null,
                now: context.now(),
              })
              .catch(() => undefined);
          }
        }
      },
    );

    app.post<{
      Params: { messageId: string };
      Body: CreateChatFeedbackBody;
    }>(
      "/api/v1/chat/messages/:messageId/feedback",
      {
        schema: {
          params: MessageParamsSchema,
          body: CreateChatFeedbackBodySchema,
          response: {
            201: CreateChatFeedbackResponseSchema,
            400: ApiErrorResponseSchema,
            401: ApiErrorResponseSchema,
            403: ApiErrorResponseSchema,
            404: ApiErrorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        reply.header("cache-control", "no-store");
        const session = await context.authenticateMutation(request);
        try {
          assertChatAccess(session);
          const ownership = await chatRepository.findMessageOwnership(request.params.messageId);
          if (ownership === null || ownership.ownerUserId !== session.actor.userId) {
            throw new HttpFailure(404, {
              code: "not_found",
              message: "Mesaj bulunamadı.",
              retryable: false,
            });
          }
          if (ownership.role !== "assistant") {
            throw new HttpFailure(400, {
              code: "invalid_input",
              message: "Yalnızca asistan yanıtları için geri bildirim gönderilebilir.",
              retryable: false,
            });
          }
          const trimmedNote = request.body.note?.trim();
          const feedback = await chatRepository.createFeedback({
            feedbackId: randomUUID(),
            messageId: ownership.messageId,
            userId: session.actor.userId,
            departmentId: ownership.departmentId,
            containsPersonalTool: ownership.toolNamesUsed.length > 0,
            reason: request.body.reason,
            note: trimmedNote !== undefined && trimmedNote.length > 0 ? trimmedNote : null,
            createdAt: context.now(),
          });
          return reply.code(201).send({
            feedbackId: feedback.feedbackId,
            queuedForReview: feedback.queuedForReview,
          });
        } catch (error) {
          toHttpFailure(error);
        }
      },
    );

    // Commission-only negative feedback review queue (GR-002: admin MUST NOT access chat content).
    app.get<{
      Querystring: {
        departmentId?: string;
        status?: ChatFeedbackQueueStatus;
        limit?: number;
        cursor?: string;
      };
    }>(
      "/api/v1/knowledge/faq-corrections/feedback-queue",
      {
        schema: {
          querystring: FeedbackQueueQuerySchema,
          response: {
            200: ChatFeedbackQueueListResponseSchema,
            400: ApiErrorResponseSchema,
            401: ApiErrorResponseSchema,
            403: ApiErrorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        reply.header("cache-control", "no-store");
        const session = await context.authenticate(request);
        assertCommissionFeedbackQueueAccess(session.actor.roles);

        const requestedLimit = request.query.limit ?? defaultPageLimit;
        if (requestedLimit > maxPageLimit) {
          throw new HttpFailure(400, {
            code: "invalid_input",
            message: `Sayfa sınırı en fazla ${maxPageLimit} olabilir.`,
            retryable: false,
          });
        }

        let departmentIds: readonly string[];
        if (request.query.departmentId !== undefined) {
          if (!session.actor.assignedDepartmentIds.includes(request.query.departmentId)) {
            throw new HttpFailure(403, {
              code: "forbidden",
              message: "Atanmadığınız bölümün geri bildirim kuyruğuna erişemezsiniz.",
              retryable: false,
            });
          }
          departmentIds = [request.query.departmentId];
        } else {
          departmentIds = session.actor.assignedDepartmentIds;
        }

        try {
          return await chatRepository.listFeedbackQueue({
            departmentIds,
            ...(request.query.status === undefined ? {} : { status: request.query.status }),
            limit: requestedLimit,
            ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
          });
        } catch (error) {
          toHttpFailure(error);
        }
      },
    );

    app.post<{
      Params: { feedbackId: string };
      Body: ResolveChatFeedbackQueueBody;
    }>(
      "/api/v1/knowledge/faq-corrections/feedback-queue/:feedbackId/resolve",
      {
        schema: {
          params: FeedbackParamsSchema,
          body: ResolveChatFeedbackQueueBodySchema,
          response: {
            201: ResolveChatFeedbackQueueResponseSchema,
            400: ApiErrorResponseSchema,
            401: ApiErrorResponseSchema,
            403: ApiErrorResponseSchema,
            404: ApiErrorResponseSchema,
            409: ApiErrorResponseSchema,
            422: ApiErrorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        reply.header("cache-control", "no-store");
        const session = await context.authenticateMutation(request);
        assertCommissionFeedbackQueueAccess(session.actor.roles);

        const questionNormalized = request.body.questionNormalized.trim();
        const correctedAnswer = request.body.correctedAnswer.trim();
        if (questionNormalized.length === 0 || correctedAnswer.length === 0) {
          throw new HttpFailure(422, {
            code: "invalid_input",
            message: "Soru ve düzeltilmiş yanıt boş bırakılamaz.",
            retryable: false,
          });
        }

        if (!request.body.piiScrubbed) {
          throw new HttpFailure(
            422,
            {
              code: "invalid_input",
              message: "Kişisel veri temizliği onaylanmadan kuyruk kaydı kapatılamaz.",
              retryable: false,
            },
            "PII_SCRUB_REQUIRED",
          );
        }

        const result = await chatRepository.resolveFeedbackQueueItem({
          feedbackId: request.params.feedbackId,
          allowedDepartmentIds: session.actor.assignedDepartmentIds,
          actorUserId: session.actor.userId,
          questionNormalized,
          correctedAnswer,
          sourceKnowledgeVersionId: request.body.sourceKnowledgeVersionId ?? null,
          publish: request.body.publish === true,
          requestId: request.id,
          now: context.now(),
        });

        if (result.kind === "not_found") {
          throw new HttpFailure(404, {
            code: "not_found",
            message: "Geri bildirim kaydı bulunamadı.",
            retryable: false,
          });
        }

        if (result.kind === "already_resolved") {
          throw new HttpFailure(
            409,
            {
              code: "conflict",
              message: "Bu geri bildirim kaydı zaten kapatılmış.",
              retryable: false,
            },
            "FEEDBACK_ALREADY_RESOLVED",
          );
        }

        if (result.kind === "invalid_source_version") {
          throw new HttpFailure(
            422,
            {
              code: "invalid_input",
              message: "Bağlanan kaynak sürümü bu bölüm için kullanılamıyor.",
              retryable: false,
            },
            "INVALID_SOURCE_VERSION",
          );
        }

        return reply.code(201).send({
          feedbackId: result.feedbackId,
          queueStatus: "resolved",
          faqCorrectionId: result.faqCorrectionId,
          status: result.status,
          piiScrubbed: true,
          version: result.version,
          resolvedAt: result.resolvedAt.toISOString(),
          retrievalIndexUpdated: result.retrievalIndexUpdated,
        });
      },
    );
  };
}
