import { randomUUID } from "node:crypto";
import { Type } from "@sinclair/typebox";
import { requireRole, type ActorContext } from "@stajz/identity";
import { InternshipFailure, transition } from "@stajz/internships";
import { PostgresInternshipsRepository, type createDatabase, type PostgresInternshipsTransaction } from "@stajz/postgres";
import type { FastifyRequest, FastifyReply } from "fastify";
import type { RouteModule } from "../http/route-context.js";
import { idempotencyKey, withIdempotency } from "../http/idempotency.js";

const uuidPattern = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const uuid = Type.String({ pattern: uuidPattern });
const text = Type.String({ minLength: 1, maxLength: 1000 });
const optionalText = Type.Optional(Type.String({ maxLength: 1000 }));
const snapshot = Type.Array(Type.Object({ documentId: uuid, versionId: uuid }, { additionalProperties: false }), { maxItems: 100 });
const base = { expectedVersion: Type.Integer({ minimum: 1 }), expectedDocumentVersions: snapshot, internalNote: optionalText };
const revisionSchema = Type.Object({ ...base, reason: text, items: Type.Array(Type.Object({
  ruleId: Type.Optional(Type.String({ maxLength: 80 })), documentVersionId: Type.Optional(uuid),
  locationRef: Type.Optional(Type.Unknown()), note: text,
}, { additionalProperties: false }), { minItems: 1, maxItems: 100 }) }, { additionalProperties: false });
const decisionSchema = Type.Object({ ...base, decision: Type.Union([Type.Literal("approve"),Type.Literal("reject")]), reason: optionalText }, { additionalProperties: false });
const cancelSchema = Type.Object({ expectedVersion: Type.Integer({ minimum: 1 }), reason: text, internalNote: optionalText }, { additionalProperties: false });
const querySchema = Type.Object({
  status: Type.Optional(Type.String()), departmentId: Type.Optional(uuid), termId: Type.Optional(uuid),
  hasAiWarning: Type.Optional(Type.String()), hasUncertain: Type.Optional(Type.String()), hasTechnicalError: Type.Optional(Type.String()),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })), cursor: Type.Optional(uuid),
}, { additionalProperties: false });
type Snapshot = { documentId: string; versionId: string };
type Item = { ruleId?: string; documentVersionId?: string; locationRef?: unknown; note: string };
type Body = { expectedVersion: number; expectedDocumentVersions?: Snapshot[]; reason?: string; internalNote?: string; decision?: "approve" | "reject"; items?: Item[] };
function fail(status: number, code: string, message: string): never { throw new InternshipFailure(status,code,message); }
function checkRole(actor: ActorContext, roles: string[]) {
  const result = requireRole(actor,roles);
  if (!result.allowed) fail(result.statusCode,result.error.code.toUpperCase(),result.error.message);
}
function idOf(r: FastifyRequest) {
  const id = (r.params as { applicationId: string }).applicationId;
  if (!new RegExp(uuidPattern).test(id)) fail(404,"NOT_FOUND","Kayıt bulunamadı.");
  return id;
}
async function scoped(tx: PostgresInternshipsTransaction, actor: ActorContext, id: string, lock = false) {
  const app = await tx.application(id,lock);
  if (!app || !actor.assignedDepartmentIds.includes(app.departmentId) || !app.submittedAt)
    fail(404,"NOT_FOUND","Kayıt bulunamadı.");
  return app;
}
async function current(tx: PostgresInternshipsTransaction, id: string): Promise<Snapshot[]> {
  const { rows } = await tx.client.query(`SELECT d.id AS document_id,d.current_version_id AS version_id FROM documents d
    JOIN document_versions v ON v.id=d.current_version_id AND v.is_current WHERE d.application_id=$1 ORDER BY d.id`, [id]);
  return rows.map(r => ({ documentId: r.document_id, versionId: r.version_id }));
}
function equalSnapshot(a: Snapshot[], b: Snapshot[]) {
  return a.length === b.length && new Set(b.map(v => v.documentId)).size === b.length &&
    a.every(v => b.some(w => w.documentId === v.documentId && w.versionId === v.versionId));
}

export function createCommissionRoutes(database: ReturnType<typeof createDatabase>): RouteModule {
  const repo = new PostgresInternshipsRepository(database.pool);
  return (app, context) => {
    const run = (handler: (r: FastifyRequest,p: FastifyReply,a: ActorContext) => Promise<unknown>, mutation = false, roles = ["commission"]) =>
      async (r: FastifyRequest,p: FastifyReply) => {
        p.header("Cache-Control","no-store");
        try {
          const session = mutation ? await context.authenticateMutation(r) : await context.authenticate(r);
          checkRole(session.actor,roles);
          return await handler(r,p,session.actor);
        } catch (e) {
          if (!(e instanceof InternshipFailure)) throw e;
          return p.code(e.status).send({ error: { code:e.code,message:e.message,requestId:r.id,retryable:false } });
        }
      };
    app.get("/api/v1/commission/applications", { schema: { querystring: querySchema } }, run(async (r,_p,a) => {
      const q = r.query as { status?: string; departmentId?: string; termId?: string; hasAiWarning?: string; hasUncertain?: string; hasTechnicalError?: string; limit?: number; cursor?: string };
      const statuses = ["GONDERILDI","ON_INCELEMEDE","KOMISYON_INCELEMESINDE","DUZELTME_ISTENDI","ONAYLANDI","REDDEDILDI","IPTAL_EDILDI"];
      if ((q.status && !statuses.includes(q.status)) || [q.hasAiWarning,q.hasUncertain,q.hasTechnicalError].some(v => v !== undefined && !["true","false"].includes(v)))
        fail(400,"INVALID_INPUT","Liste seçenekleri geçersiz.");
      if (q.departmentId && !a.assignedDepartmentIds.includes(q.departmentId)) fail(403,"FORBIDDEN","Bölüm yetkiniz yok.");
      const limit = q.limit ?? 20;
      const { rows } = await database.pool.query(`WITH entries AS (
        SELECT a.id,a.status,u.display_name AS student_display_name,p.student_number,a.department_id,dep.name AS department_name,a.term_id,
          a.company_draft->>'name' AS company_name,a.submitted_at,a.version,
          coalesce(s.doc_count,0)::int AS current_document_count,coalesce(s.blocking,0)::int AS blocking_issues_count,
          coalesce(s.ai,0)::int AS ai_warnings_count,coalesce(s.uncertain,0)::int AS uncertain_count,
          coalesce(s.technical,0)::int AS technical_error_count,
          CASE WHEN a.status='KOMISYON_INCELEMESINDE' THEN 0 ELSE 1 END AS priority
        FROM internship_applications a JOIN users u ON u.id=a.student_id JOIN student_profiles p ON p.user_id=a.student_id JOIN departments dep ON dep.id=a.department_id
        LEFT JOIN LATERAL (
          SELECT count(DISTINCT d.id) AS doc_count,
            count(f.id) FILTER (WHERE f.blocks_submission AND f.status='issue') AS blocking,
            count(f.id) FILTER (WHERE f.status='issue' AND NOT f.blocks_submission) AS ai,
            count(f.id) FILTER (WHERE f.status='uncertain') AS uncertain,
            count(DISTINCT dv.id) FILTER (WHERE ar.status='failed' OR ar.status='cancelled' OR f.status='technical_error') AS technical
          FROM documents d JOIN document_versions dv ON dv.id=d.current_version_id AND dv.is_current
          LEFT JOIN analysis_runs ar ON ar.document_version_id=dv.id AND ar.is_latest_for_version
          LEFT JOIN findings f ON f.analysis_run_id=ar.id WHERE d.application_id=a.id
        ) s ON true
        WHERE a.department_id=ANY($1::uuid[]) AND a.submitted_at IS NOT NULL
          AND ($2::text IS NULL OR a.status=$2) AND ($3::uuid IS NULL OR a.department_id=$3)
          AND ($4::uuid IS NULL OR a.term_id=$4)
      ) SELECT * FROM entries e WHERE ($5::boolean IS NULL OR (ai_warnings_count>0)=$5)
        AND ($6::boolean IS NULL OR (uncertain_count>0)=$6) AND ($7::boolean IS NULL OR (technical_error_count>0)=$7)
        AND ($8::uuid IS NULL OR EXISTS (SELECT 1 FROM entries c WHERE c.id=$8 AND
          (e.priority>c.priority OR (e.priority=c.priority AND (e.submitted_at,e.id)<(c.submitted_at,c.id)))))
        ORDER BY priority,submitted_at DESC,id DESC LIMIT $9`,
        [a.assignedDepartmentIds,q.status ?? null,q.departmentId ?? null,q.termId ?? null,
          q.hasAiWarning ?? null,q.hasUncertain ?? null,q.hasTechnicalError ?? null,q.cursor ?? null,limit+1]);
      const hasMore = rows.length > limit;
      const items = rows.slice(0,limit).map(x => ({ id:x.id,status:x.status,studentDisplayName:x.student_display_name,
        studentNumber:x.student_number,departmentId:x.department_id,departmentName:x.department_name,termId:x.term_id,companyName:x.company_name,
        submittedAt:x.submitted_at,version:x.version,currentDocumentCount:x.current_document_count,
        blockingIssuesCount:x.blocking_issues_count,aiWarningsCount:x.ai_warnings_count,uncertainCount:x.uncertain_count,technicalErrorCount:x.technical_error_count }));
      const departments = await database.pool.query("SELECT id,name FROM departments WHERE id=ANY($1::uuid[]) ORDER BY name",[a.assignedDepartmentIds]);
      return { items,departments:departments.rows,hasMore,nextCursor:hasMore ? items[items.length-1]?.id : null };
    }));
    const write = (kind: "revision" | "decision" | "cancel") => run(async (r,p,a) => {
      const id = idOf(r), body = r.body as Body;
      const key = idempotencyKey(r.headers["idempotency-key"]);
      const result = await repo.transaction(async tx => {
        const appRow = await scoped(tx,a,id,true);
        return withIdempotency(tx,{ userId:a.userId,endpoint:"commission."+id+"."+kind,key },body,async () => {
          const docs = await current(tx,id);
          if (kind !== "cancel" && !equalSnapshot(docs,body.expectedDocumentVersions ?? []))
            fail(409,"DOCUMENT_VERSION_MISMATCH","Belge sürümleri değişti. Güncel veriyi yükleyin.");
          if (appRow.version !== body.expectedVersion) fail(409,"VERSION_CONFLICT","Başvuru değişti. Güncel veriyi yükleyin.");
          const transitionId = kind === "revision" ? "T06" : kind === "cancel" ? (appRow.status === "DUZELTME_ISTENDI" ? "T12" : "T11") : body.decision === "approve" ? "T09" : "T10";
          const status = transition(appRow.status,transitionId);
          const decisionType = kind === "decision" ? body.decision! : kind;
          const reason = body.reason?.trim() || (decisionType === "approve" ? "Akademik onay" : "");
          if (!reason || (kind === "revision" && (!body.items?.length || body.items.some(i => !i.note.trim()))))
            fail(422,"INVALID_INPUT","Gerekçe ve gerekli maddeler boş olamaz.");
          if (body.items?.some(i => i.documentVersionId && !docs.some(d => d.versionId === i.documentVersionId)))
            fail(422,"INVALID_INPUT","Madde güncel belge sürümüne ait olmalı.");
          const decisionId = randomUUID(), decidedAt = new Date().toISOString();
          await tx.client.query(`INSERT INTO review_decisions(id,application_id,decision_type,actor_user_id,reason,internal_note,created_at)
            VALUES($1,$2,$3,$4,$5,$6,$7)`, [decisionId,id,decisionType,a.userId,reason,body.internalNote ?? null,decidedAt]);
          for (const d of docs) await tx.client.query("INSERT INTO review_decision_document_versions(decision_id,document_id,version_id) VALUES($1,$2,$3)",[decisionId,d.documentId,d.versionId]);
          for (const item of body.items ?? []) await tx.client.query(`INSERT INTO review_revision_items(id,decision_id,rule_id,document_version_id,location_ref,note)
            VALUES($1,$2,$3,$4,$5,$6)`,[randomUUID(),decisionId,item.ruleId ?? null,item.documentVersionId ?? null,item.locationRef ? JSON.stringify(item.locationRef) : null,item.note.trim()]);
          const next = { ...appRow,status,version:appRow.version+1,updatedAt:decidedAt, ...(status === "IPTAL_EDILDI" ? { cancelledAt:decidedAt } : {}) };
          if (!await tx.updateApplication(next,appRow.version)) fail(409,"VERSION_CONFLICT","Başvuru değişti.");
          await tx.event({ id:randomUUID(),applicationId:id,transitionId,fromStatus:appRow.status,toStatus:status,actorUserId:a.userId,actorRole:"commission",reason });
          await tx.client.query(`INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,department_id,request_id,metadata)
            VALUES($1,$2,'commission',$3,'application',$4,$5,$6,$7)`,[randomUUID(),a.userId,"application."+transitionId,id,appRow.departmentId,r.id,JSON.stringify({ decisionId })]);
          return { status:200,body:{ id,status,version:next.version,decisionId,decidedAt,...(kind !== "cancel" ? { reviewedDocumentVersions:docs } : {}) } };
        },context.now());
      });
      if (result.replayed) p.header("Idempotent-Replayed","true");
      return p.code(result.status).send(result.body);
    },true);
    app.post("/api/v1/commission/applications/:applicationId/request-revision",{ schema:{ body:revisionSchema } },write("revision"));
    app.post("/api/v1/commission/applications/:applicationId/decision",{ schema:{ body:decisionSchema } },write("decision"));
    app.post("/api/v1/commission/applications/:applicationId/cancel",{ schema:{ body:cancelSchema } },write("cancel"));
    app.get("/api/v1/commission/applications/:applicationId/decisions",run(async (r,_p,a) => repo.transaction(async tx => {
      const id = idOf(r);
      await scoped(tx,a,id);
      const { rows } = await tx.client.query(`SELECT d.*,u.display_name,
        coalesce((SELECT json_agg(json_build_object('documentId',s.document_id,'versionId',s.version_id) ORDER BY s.document_id)
          FROM review_decision_document_versions s WHERE s.decision_id=d.id),'[]'::json) AS docs,
        coalesce((SELECT json_agg(json_build_object('ruleId',i.rule_id,'documentVersionId',i.document_version_id,'locationRef',i.location_ref,'note',i.note) ORDER BY i.id)
          FROM review_revision_items i WHERE i.decision_id=d.id),'[]'::json) AS items
        FROM review_decisions d JOIN users u ON u.id=d.actor_user_id WHERE d.application_id=$1 ORDER BY d.created_at DESC,d.id DESC`,[id]);
      return { items:rows.map(d => ({ decisionId:d.id,decisionType:d.decision_type,reason:d.reason,internalNote:d.internal_note,
        reviewedDocumentVersions:d.docs,actorDisplayName:d.display_name,items:d.items,createdAt:d.created_at })) };
    })));
  };
}
