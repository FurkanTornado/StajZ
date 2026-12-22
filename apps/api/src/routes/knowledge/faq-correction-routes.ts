import { Type } from "@sinclair/typebox";
import {
  ApiErrorResponseSchema,
  CreateFaqCorrectionBodySchema,
  CreateFaqCorrectionResponseSchema,
  FaqCorrectionListResponseSchema,
  FaqCorrectionStatusSchema,
  UpdateFaqCorrectionBodySchema,
  UpdateFaqCorrectionResponseSchema,
  UuidSchema,
  type CreateFaqCorrectionBody,
  type FaqCorrectionStatus,
  type UpdateFaqCorrectionBody,
} from "@stajz/contracts";
import type { FastifyInstance } from "fastify";
import type { RouteContext } from "../../http/route-context.js";
import { resolveExpectedVersion, runKnowledge, setNoStore, type KnowledgeServices } from "./helpers.js";

const listFaqQuerySchema = Type.Object({
  status: Type.Optional(FaqCorrectionStatusSchema),
  departmentId: Type.Optional(UuidSchema),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
}, { additionalProperties: false });

const correctionParamsSchema = Type.Object({
  correctionId: UuidSchema,
}, { additionalProperties: false });

export function registerFaqCorrectionRoutes(
  app: FastifyInstance,
  context: RouteContext,
  services: KnowledgeServices,
): void {
  app.get<{
    Querystring: { status?: FaqCorrectionStatus; departmentId?: string; limit?: number; cursor?: string };
  }>("/api/v1/knowledge/faq-corrections", {
    schema: {
      querystring: listFaqQuerySchema,
      response: {
        200: FaqCorrectionListResponseSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticate(request);
    return await runKnowledge(() => services.faqCorrections.listFaqCorrections(session.actor, request.query));
  });

  app.post<{
    Body: CreateFaqCorrectionBody;
  }>("/api/v1/knowledge/faq-corrections", {
    schema: {
      body: CreateFaqCorrectionBodySchema,
      response: {
        201: CreateFaqCorrectionResponseSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
        422: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticateMutation(request);
    const created = await runKnowledge(() =>
      services.faqCorrections.createFaqCorrection({
        actor: session.actor,
        requestId: request.id,
        now: context.now(),
      }, request.body));
    return reply.code(201).send(created);
  });

  app.patch<{
    Params: { correctionId: string };
    Body: UpdateFaqCorrectionBody;
  }>("/api/v1/knowledge/faq-corrections/:correctionId", {
    schema: {
      params: correctionParamsSchema,
      body: UpdateFaqCorrectionBodySchema,
      response: {
        200: UpdateFaqCorrectionResponseSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
        404: ApiErrorResponseSchema,
        409: ApiErrorResponseSchema,
        422: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticateMutation(request);
    const expectedVersion = resolveExpectedVersion(request.body.expectedVersion, request.headers["if-match"]);
    return await runKnowledge(() =>
      services.faqCorrections.updateFaqCorrection(
        { actor: session.actor, requestId: request.id, now: context.now() },
        request.params.correctionId,
        { ...request.body, expectedVersion },
      ));
  });
}
