import { randomUUID } from "node:crypto";
import { Type } from "@sinclair/typebox";
import {
  assertChatAccess,
  buildRetrievalScopeFromSession,
  ChatDomainError,
  ChatService,
  resolveDefaultDepartmentIdForSession,
  type ChatRepositoryPort,
  type KnowledgeRetrievalPort,
} from "@stajz/ai-chat";
import type { ChatCompletionPort, TaskProfile } from "@stajz/ai-core";
import {
  ApiErrorResponseSchema,
  ChatMessageListResponseSchema,
  ChatThreadListResponseSchema,
  CreateChatFeedbackBodySchema,
  CreateChatFeedbackResponseSchema,
  CreateChatThreadBodySchema,
  CreateChatThreadResponseSchema,
  SendChatMessageBodySchema,
  type CreateChatFeedbackBody,
  type CreateChatThreadBody,
  type SendChatMessageBody,
} from "@stajz/contracts";
import {
  PostgresChatRepository,
  PostgresKnowledgeRetrievalRepository,
  type createDatabase,
} from "@stajz/postgres";
import { HttpFailure } from "../http/failure.js";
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

const PaginationQuerySchema = Type.Object(
  {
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
  readonly maxMessageLength?: number;
  readonly defaultPageLimit?: number;
  readonly maxPageLimit?: number;
  readonly retrievalLimit?: number;
  readonly deltaChunkSize?: number;
  readonly deltaDelayMs?: number;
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

  const chatRepository = options?.chatRepository ?? new PostgresChatRepository(database.db);
  const retrievalPort = options?.retrievalPort ?? new PostgresKnowledgeRetrievalRepository(database.pool);
  const chatService = new ChatService({
    retrievalPort,
    ...(options?.chatPort === undefined ? {} : { chatPort: options.chatPort }),
    ...(options?.taskProfile === undefined ? {} : { taskProfile: options.taskProfile }),
    defaultRetrievalLimit: retrievalLimit,
  });

  // Per-thread in-flight turn lock: rejects a concurrent second message on the same thread with 409.
  const activeTurns = new Set<string>();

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

        // Verify session scope authorization before entering SSE stream.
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

        if (activeTurns.has(thread.threadId)) {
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

        activeTurns.add(thread.threadId);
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

        try {
          const userCreatedAt = context.now();
          await chatRepository.appendMessage({
            messageId: randomUUID(),
            threadId: thread.threadId,
            role: "user",
            content: trimmedContent,
            citations: [],
            uncertaintyFlag: false,
            uncertaintyReason: null,
            toolNamesUsed: [],
            aiExecution: null,
            createdAt: userCreatedAt,
          });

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
          const outcome = await chatService.generateReply({
            session,
            threadScope: {
              institutionId: thread.institutionId,
              departmentId: thread.departmentId,
              termId: thread.termId,
            },
            question: trimmedContent,
            now: context.now(),
            retrievalLimit,
            signal: abortController.signal,
          });

          if (outcome.kind === "aborted" || abortController.signal.aborted) {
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
            if (!reply.raw.writableEnded && !reply.raw.destroyed) {
              reply.raw.end();
            }
            return;
          }

          const { reply: verifiedReply } = outcome;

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

          // Persist only after verification and uninterrupted stream delivery so an aborted turn is never saved as completed.
          const assistantCreatedAt = new Date(
            Math.max(context.now().getTime(), userCreatedAt.getTime() + 1),
          );
          await chatRepository.appendMessage({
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
          });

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
          if (!reply.raw.writableEnded && !reply.raw.destroyed) {
            reply.raw.end();
          }
        } catch (error) {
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
          reply.raw.off("close", onResponseClose);
          request.raw.off("aborted", onRequestAborted);
          activeTurns.delete(thread.threadId);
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
          const trimmedNote = request.body.note?.trim();
          const feedback = await chatRepository.createFeedback({
            feedbackId: randomUUID(),
            messageId: ownership.messageId,
            userId: session.actor.userId,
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
  };
}
