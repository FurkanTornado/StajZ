import { Type } from "@sinclair/typebox";
import { CancelApplicationSchema, CreateApplicationSchema, SubmitApplicationSchema, UpdateApplicationSchema, UpdateProfileSchema,
  type ApplicationStatus, type CreateApplication, type UpdateApplication, type UpdateProfile } from "@stajz/contracts";
import { requireRole, type ActorContext } from "@stajz/identity";
import { InternshipFailure, InternshipsService, type ListQuery, type InternshipActor, type SubmissionEvidencePort } from "@stajz/internships";
import { PostgresInternshipsRepository, type createDatabase } from "@stajz/postgres";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { RouteModule } from "../http/route-context.js";
import { idempotencyKey, withIdempotency } from "../http/idempotency.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const querySchema = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  cursor: Type.Optional(Type.String({ maxLength: 100 })),
  status: Type.Optional(Type.String({ maxLength: 32 })),
  termId: Type.Optional(Type.String({ pattern: "^[0-9a-fA-F-]{36}$" })),
}, { additionalProperties: false });
const statuses = ["TASLAK","GONDERILDI","ON_INCELEMEDE","KOMISYON_INCELEMESINDE","DUZELTME_ISTENDI","ONAYLANDI","REDDEDILDI","IPTAL_EDILDI"];
function queryOf(request: FastifyRequest): ListQuery {
  const q = request.query as { limit?: number; cursor?: string; status?: ApplicationStatus; termId?: string };
  if ((q.status && !statuses.includes(q.status)) || (q.termId && !uuid.test(q.termId)) ||
      (q.cursor && !uuid.test(Buffer.from(q.cursor, "base64url").toString())))
    throw new InternshipFailure(400, "INVALID_INPUT", "Liste seçenekleri geçersiz.");
  const max = Number(process.env.PAGE_MAX_LIMIT ?? 100);
  const bound = Number.isSafeInteger(max) && max > 0 ? Math.min(max, 100) : 100;
  return { ...q, limit: Math.min(q.limit ?? 20, bound) };
}
function applicationId(request: FastifyRequest): string {
  const id = (request.params as { applicationId: string }).applicationId;
  if (!uuid.test(id)) throw new InternshipFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
  return id;
}
function role(actor: ActorContext, allowed: string[]) {
  const decision = requireRole(actor, allowed);
  if (!decision.allowed) throw new InternshipFailure(decision.statusCode, decision.error.code.toUpperCase(), decision.error.message);
}
export function createInternshipRoutes(database: ReturnType<typeof createDatabase>, evidence?: SubmissionEvidencePort): RouteModule {
  const repo = new PostgresInternshipsRepository(database.pool);
  const service = new InternshipsService(evidence);
  return (app, context) => {
    const run = (handler: (request: FastifyRequest, reply: FastifyReply, actor: InternshipActor) => Promise<unknown>, mutation = false, roles = ["student"]) =>
      async (request: FastifyRequest, reply: FastifyReply) => {
        reply.header("Cache-Control", "no-store");
        try {
          const session = mutation ? await context.authenticateMutation(request) : await context.authenticate(request);
          role(session.actor, roles);
          return await handler(request, reply, { ...session.actor, ...(session.user.departmentId ? { studentDepartmentId: session.user.departmentId } : {}) });
        } catch (error) {
          if (!(error instanceof InternshipFailure)) throw error;
          return reply.code(error.status).send({ error: { code: error.code, message: error.message, requestId: request.id,
            retryable: false, ...(error.fields.length ? { details: error.fields.map(field => ({ field, reason: "invalid" })) } : {}) } });
        }
      };
    const idem = async (request: FastifyRequest, reply: FastifyReply, actor: ActorContext, endpoint: string,
      work: Parameters<typeof repo.transaction>[0] extends (tx: infer T) => unknown ? (tx: T) => Promise<{ status: number; body: unknown }> : never) => {
      const key = idempotencyKey(request.headers["idempotency-key"]);
      const result = await repo.transaction(tx => withIdempotency(tx, { userId: actor.userId, endpoint, key }, request.body ?? {}, () => work(tx), context.now()));
      if (result.replayed) reply.header("Idempotent-Replayed", "true");
      return reply.code(result.status).send(result.body);
    };
    app.get("/api/v1/students/me/profile", run(async (_r,_p,a) => repo.transaction(async tx => {
      const profile = await service.profile(tx,a);
      return { ...profile, deadlineSummary: await tx.deadline(profile.departmentId, profile.activeTermId),
        internshipTypes: await tx.internshipTypes(profile.departmentId, profile.activeTermId) };
    })));
    app.patch("/api/v1/students/me/profile", { schema: { body: UpdateProfileSchema } },
      run(async (r,_p,a) => repo.transaction(tx => service.updateProfile(tx,a,r.body as UpdateProfile)), true));
    app.get("/api/v1/applications", { schema: { querystring: querySchema } },
      run(async (r,_p,a) => repo.transaction(tx => service.list(tx,a,queryOf(r)))));
    app.post("/api/v1/applications", { schema: { body: CreateApplicationSchema } },
      run(async (r,p,a) => idem(r,p,a,"applications.create",async tx => {
        const { id, status, version, policyVersionId, ruleSetVersionId, departmentId, termId, createdAt } = await service.create(tx,a,r.body as CreateApplication);
        return { status: 201, body: { id, status, version, policyVersionId, ruleSetVersionId, departmentId, termId, createdAt } };
      }), true));
    app.get("/api/v1/applications/:applicationId", run(async (r,_p,a) =>
      repo.transaction(tx => service.detail(tx,a,applicationId(r))), false, ["student","commission"]));
    app.patch("/api/v1/applications/:applicationId", { schema: { body: UpdateApplicationSchema } },
      run(async (r,_p,a) => repo.transaction(async tx => {
        const { studentId: _studentId, ...visible } = await service.update(tx,a,applicationId(r),r.body as UpdateApplication);
        return visible;
      }), true));
    app.post("/api/v1/applications/:applicationId/submit", { schema: { body: SubmitApplicationSchema } },
      run(async (r,p,a) => {
        const id = applicationId(r);
        const body = r.body as { expectedVersion: number; acknowledgeAiWarnings?: boolean; studentNote?: string };
        return idem(r,p,a,`applications.${id}.submit`,async tx => ({ status: 200, body: await service.submit(tx,a,id,body.expectedVersion,body.acknowledgeAiWarnings ?? false,r.id,body.studentNote) }));
      }, true));
    app.post("/api/v1/applications/:applicationId/cancel", { schema: { body: CancelApplicationSchema } },
      run(async (r,p,a) => {
        const id = applicationId(r);
        const body = r.body as { expectedVersion: number; reason?: string };
        return idem(r,p,a,`applications.${id}.cancel`,async tx => ({ status: 200, body: await service.cancel(tx,a,id,body.expectedVersion,body.reason,r.id) }));
      }, true));
    app.get("/api/v1/applications/:applicationId/events", { schema: { querystring: querySchema } },
      run(async (r,_p,a) => repo.transaction(tx => service.events(tx,a,applicationId(r),queryOf(r))), false, ["student","commission"]));
  };
}
