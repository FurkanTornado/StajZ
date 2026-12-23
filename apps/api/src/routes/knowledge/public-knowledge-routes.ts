import { Type } from "@sinclair/typebox";
import {
  ApiErrorResponseSchema,
  KnowledgeCalendarResponseSchema,
  KnowledgeDocumentDetailResponseSchema,
  KnowledgeDocumentListResponseSchema,
  KnowledgeScopesResponseSchema,
  UuidSchema,
} from "@stajz/contracts";
import type { FastifyInstance } from "fastify";
import type { RouteContext } from "../../http/route-context.js";
import { runKnowledge, type KnowledgeServices } from "./helpers.js";

const listDocumentsQuerySchema = Type.Object({
  departmentId: Type.Optional(UuidSchema),
  termId: Type.Optional(UuidSchema),
  docType: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
}, { additionalProperties: false });

const docIdParamsSchema = Type.Object({
  knowledgeDocId: UuidSchema,
}, { additionalProperties: false });

const docVersionParamsSchema = Type.Object({
  knowledgeDocId: UuidSchema,
  versionId: UuidSchema,
}, { additionalProperties: false });

const calendarQuerySchema = Type.Object({
  departmentId: Type.Optional(UuidSchema),
  termId: Type.Optional(UuidSchema),
}, { additionalProperties: false });

export function registerPublicKnowledgeRoutes(
  app: FastifyInstance,
  context: RouteContext,
  services: KnowledgeServices,
): void {
  app.get("/api/v1/knowledge/scopes", {
    schema: {
      response: {
        200: KnowledgeScopesResponseSchema,
      },
    },
  }, async () => runKnowledge(() => services.knowledge.listPublicScopes()));

  app.get<{
    Querystring: { departmentId?: string; termId?: string; docType?: string; limit?: number; cursor?: string };
  }>("/api/v1/knowledge/documents", {
    schema: {
      querystring: listDocumentsQuerySchema,
      response: {
        200: KnowledgeDocumentListResponseSchema,
        400: ApiErrorResponseSchema,
      },
    },
  }, async (request) => runKnowledge(() => services.knowledge.listPublicDocuments(request.query, context.now())));

  app.get<{
    Params: { knowledgeDocId: string };
  }>("/api/v1/knowledge/documents/:knowledgeDocId", {
    schema: {
      params: docIdParamsSchema,
      response: {
        200: KnowledgeDocumentDetailResponseSchema,
        400: ApiErrorResponseSchema,
        404: ApiErrorResponseSchema,
      },
    },
  }, async (request) => runKnowledge(() => services.knowledge.getPublicDocumentDetail(request.params.knowledgeDocId, context.now())));

  app.get<{
    Params: { knowledgeDocId: string; versionId: string };
  }>("/api/v1/knowledge/documents/:knowledgeDocId/versions/:versionId/download", {
    schema: {
      params: docVersionParamsSchema,
    },
  }, async (request, reply) => {
    const file = await runKnowledge(() =>
      services.knowledge.downloadPublicVersionText(request.params.knowledgeDocId, request.params.versionId, context.now()));
    reply.header("content-disposition", `attachment; filename="${file.filename}"`);
    reply.header("x-content-type-options", "nosniff");
    return reply.type("text/plain; charset=utf-8").send(file.content);
  });

  app.get<{
    Querystring: { departmentId?: string; termId?: string };
  }>("/api/v1/knowledge/calendar", {
    schema: {
      querystring: calendarQuerySchema,
      response: {
        200: KnowledgeCalendarResponseSchema,
        400: ApiErrorResponseSchema,
        404: ApiErrorResponseSchema,
      },
    },
  }, async (request) => runKnowledge(() => services.calendars.getPublicCalendar(request.query)));
}
