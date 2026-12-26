import { createHash } from "node:crypto";
import { Type } from "@sinclair/typebox";
import { DocumentReadError, readDocument, type DocumentStoragePort, type MalwareScannerPort } from "@stajz/adapter-documents";
import { AnalysisJobResponseSchema, AnalysisJobStartBodySchema, AnalysisJobStartResponseSchema, ApiErrorResponseSchema,
  ApplicationDocumentsResponseSchema, ApplicationFindingsResponseSchema, DocumentPreviewResponseSchema, DocumentVersionsResponseSchema,
  FindingsResponseSchema, UploadDocumentResponseSchema } from "@stajz/contracts";
import { compareApplicationToDocument, DocumentFailure, DocumentsService } from "@stajz/documents";
import { canSubmitApplication } from "@stajz/internships";
import { PostgresDocumentsRepository, type createDatabase } from "@stajz/postgres";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { ActorContext } from "@stajz/identity";
import { HttpFailure } from "../http/failure.js";
import { readMultipartUpload } from "../http/multipart.js";
import { idempotencyKey, withIdempotency } from "../http/idempotency.js";
import type { RouteModule } from "../http/route-context.js";

export interface DocumentAnalysisQueue { enqueue(analysisRunId: string): Promise<string>; }
export type DocumentRouteDependencies = { storage: DocumentStoragePort; scanner?: MalwareScannerPort; queue?: DocumentAnalysisQueue };
const UuidParams = Type.Object({ applicationId: Type.String({ format: "uuid" }) }, { additionalProperties: false });
const DocumentParams = Type.Object({ documentId: Type.String({ format: "uuid" }) }, { additionalProperties: false });
const VersionParams = Type.Object({ versionId: Type.String({ format: "uuid" }) }, { additionalProperties: false });
const JobParams = Type.Object({ jobId: Type.String({ minLength: 1, maxLength: 200 }) }, { additionalProperties: false });
const FindingsQuery = Type.Object({
  status: Type.Optional(Type.Union([Type.Literal("pass"), Type.Literal("issue"), Type.Literal("uncertain"), Type.Literal("not_applicable"), Type.Literal("technical_error")])),
  sourceType: Type.Optional(Type.Union([Type.Literal("deterministic_rule"), Type.Literal("ai"), Type.Literal("system")])),
}, { additionalProperties: false });

function actorFromSession(actor: ActorContext) {
  return { userId: actor.userId, roles: actor.roles, assignedDepartmentIds: actor.assignedDepartmentIds };
}
function sendDocumentError(error: unknown, reply: FastifyReply, request: FastifyRequest) {
  if (error instanceof DocumentFailure) {
    return reply.code(error.status).send({ error: { code: error.code, message: error.message, requestId: request.id, retryable: error.status >= 500 } });
  }
  if (error instanceof HttpFailure) return reply.code(error.statusCode).send({ error: { code: error.publicCode ?? error.internalError.code.toUpperCase(), message: error.internalError.message, requestId: request.id, retryable: error.internalError.retryable } });
  throw error;
}
function contentDisposition(filename: string) {
  const fallback = filename.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "document";
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export function createDocumentRoutes(database: ReturnType<typeof createDatabase>, dependencies: DocumentRouteDependencies): RouteModule {
  const repository = new PostgresDocumentsRepository(database.pool);
  const documents = new DocumentsService(repository, dependencies.storage, dependencies.scanner);
  return (app, context) => {
    app.get<{ Params: { applicationId: string } }>("/api/v1/applications/:applicationId/documents", {
      schema: { params: UuidParams, response: { 200: ApplicationDocumentsResponseSchema, 401: ApiErrorResponseSchema, 403: ApiErrorResponseSchema, 404: ApiErrorResponseSchema } },
    }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      try { const session = await context.authenticate(request); return await documents.listApplicationDocuments(actorFromSession(session.actor), request.params.applicationId); }
      catch (error) { return sendDocumentError(error, reply, request); }
    });

    app.post<{ Params: { applicationId: string } }>("/api/v1/applications/:applicationId/documents", {
      schema: { params: UuidParams, response: { 202: UploadDocumentResponseSchema, 400: ApiErrorResponseSchema, 401: ApiErrorResponseSchema, 403: ApiErrorResponseSchema, 404: ApiErrorResponseSchema, 409: ApiErrorResponseSchema, 413: ApiErrorResponseSchema, 415: ApiErrorResponseSchema, 422: ApiErrorResponseSchema, 503: ApiErrorResponseSchema } },
    }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      let session;
      try {
        session = await context.authenticateMutation(request);
        const actor = actorFromSession(session.actor);
        await documents.assertCanUpload(actor, request.params.applicationId);
        if (!dependencies.queue) throw new DocumentFailure(503, "ANALYSIS_QUEUE_UNAVAILABLE", "Belge analizi kuyruğu kullanılamıyor.");
        const key = idempotencyKey(request.headers["idempotency-key"]);
        const upload = await readMultipartUpload(request, ["applicationDocumentType", "documentId"]);
        const applicationDocumentType = upload.fields.applicationDocumentType;
        if (!applicationDocumentType || applicationDocumentType.length > 80) throw new DocumentFailure(400, "INVALID_INPUT", "Belge türü form alanı gerekli.");
        const documentId = upload.fields.documentId;
        if (documentId !== undefined && !/^[0-9a-f-]{36}$/i.test(documentId)) throw new DocumentFailure(400, "INVALID_INPUT", "Belge kimliği geçersiz.");
        const sha256 = createHash("sha256").update(upload.bytes).digest("hex");
        const requestSummary = { sha256, applicationDocumentType, documentId: documentId ?? null };
        const result = await repository.transaction(tx => withIdempotency({ client: tx.client },
          { userId: actor.userId, endpoint: `applications.${request.params.applicationId}.documents.upload`, key }, requestSummary,
          async () => {
            const created = await documents.upload(tx, actor, request.params.applicationId, { applicationDocumentType, ...(documentId ? { documentId } : {}), filename: upload.filename, declaredMimeType: upload.mimeType, bytes: upload.bytes });
            return { status: 202, body: { documentId: created.documentId, versionId: created.versionId, versionNumber: created.versionNumber,
              isCurrent: true as const, scanStatus: "clean" as const, analysisRunId: created.analysisRunId, analysisStatus: "queued" as const, reused: false } };
          }, context.now()));
        let body = result.body as { documentId: string; versionId: string; versionNumber: number; isCurrent: true; scanStatus: "clean"; analysisRunId: string; analysisStatus: "queued" | "failed"; analysisJobId?: string; reused: boolean };
        if (result.replayed) { reply.header("Idempotent-Replayed", "true"); body = { ...body, reused: true }; }
        if (body.analysisStatus === "queued" && !body.analysisJobId) {
          try {
            const jobId = await dependencies.queue.enqueue(body.analysisRunId);
            await repository.markAnalysisQueued(body.analysisRunId, jobId);
            body = { ...body, analysisJobId: jobId };
          } catch {
            await repository.markAnalysisFailed(body.analysisRunId, "Belge analizi kuyruğa eklenemedi.");
            body = { ...body, analysisStatus: "failed" };
          }
        }
        if (!result.replayed || body.analysisJobId) await database.pool.query(`UPDATE idempotency_records SET response_body=$1::jsonb
          WHERE scope_user_id=$2 AND endpoint_key=$3 AND idempotency_key=$4`, [JSON.stringify(body),actor.userId,`applications.${request.params.applicationId}.documents.upload`,key]);
        return reply.code(202).send(body);
      } catch (error) { return sendDocumentError(error, reply, request); }
    });

    app.get<{ Params: { documentId: string } }>("/api/v1/documents/:documentId/versions", {
      schema: { params: DocumentParams, response: { 200: DocumentVersionsResponseSchema, 401: ApiErrorResponseSchema, 403: ApiErrorResponseSchema, 404: ApiErrorResponseSchema } },
    }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      try { const session = await context.authenticate(request); return await documents.history(actorFromSession(session.actor), request.params.documentId); }
      catch (error) { return sendDocumentError(error, reply, request); }
    });

    app.get<{ Params: { versionId: string } }>("/api/v1/document-versions/:versionId/download", {
      schema: { params: VersionParams, response: { 200: Type.Any(), 401: ApiErrorResponseSchema, 403: ApiErrorResponseSchema, 404: ApiErrorResponseSchema } },
    }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.header("x-content-type-options", "nosniff");
      try {
        const session = await context.authenticate(request);
        const version = await documents.readableVersion(actorFromSession(session.actor), request.params.versionId);
        const bytes = await dependencies.storage.get({ bucket: version.bucket, key: version.storageKey });
        return reply.type(version.mimeType).header("content-disposition", contentDisposition(version.fileNameSafe)).send(Buffer.from(bytes));
      } catch (error) { return sendDocumentError(error, reply, request); }
    });

    app.get<{ Params: { versionId: string } }>("/api/v1/document-versions/:versionId/preview-content", {
      schema: { params: VersionParams, response: { 200: DocumentPreviewResponseSchema, 401: ApiErrorResponseSchema, 403: ApiErrorResponseSchema, 404: ApiErrorResponseSchema, 422: ApiErrorResponseSchema } },
    }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      try {
        const session = await context.authenticate(request);
        const version = await documents.readableVersion(actorFromSession(session.actor), request.params.versionId);
        const bytes = await dependencies.storage.get({ bucket: version.bucket, key: version.storageKey });
        const read = await readDocument(bytes, { id: version.documentId, type: version.documentType, version: version.versionNumber }, { filename: version.fileNameSafe, declaredMimeType: version.mimeType });
        return { versionId: version.id, applicationDocumentType: version.applicationDocumentType, contentKind: read.preview.kind, safeContent: read.preview };
      } catch (error) {
        if (error instanceof DocumentReadError) return reply.code(422).send({ error: { code: "PREVIEW_UNAVAILABLE", message: "Güvenli önizleme oluşturulamadı.", requestId: request.id, retryable: false } });
        return sendDocumentError(error, reply, request);
      }
    });

    app.post<{ Params: { versionId: string }; Body: { forceRerun?: boolean; reason?: "retry_after_error" | "model_profile_change" } }>("/api/v1/document-versions/:versionId/analysis-jobs", {
      schema: { params: VersionParams, body: AnalysisJobStartBodySchema, response: { 202: AnalysisJobStartResponseSchema, 400: ApiErrorResponseSchema, 401: ApiErrorResponseSchema, 403: ApiErrorResponseSchema, 404: ApiErrorResponseSchema, 409: ApiErrorResponseSchema, 422: ApiErrorResponseSchema, 503: ApiErrorResponseSchema } },
    }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      try {
        const session = await context.authenticateMutation(request);
        const actor = actorFromSession(session.actor);
        if (!dependencies.queue) throw new DocumentFailure(503, "ANALYSIS_QUEUE_UNAVAILABLE", "Belge analizi kuyruğu kullanılamıyor.");
        const key = idempotencyKey(request.headers["idempotency-key"]);
        const body = request.body ?? {};
        const result = await repository.transaction(tx => withIdempotency({ client: tx.client }, { userId: actor.userId, endpoint: `analysis.${request.params.versionId}.start`, key }, body,
          async () => {
            const run = await documents.startAnalysis(tx, actor, request.params.versionId, body.forceRerun ?? false, body.reason);
            return { status: 202, body: { jobId: run.backgroundJobId ?? null, analysisRunId: run.id, runNumber: run.runNumber, documentVersionId: run.documentVersionId, status: run.status, ruleSetVersionId: run.ruleSetVersionId, analysisProfileVersion: run.analysisProfileVersion, triggerKind: run.triggerKind, reused: run.reused, aiExecution: run.aiExecution } };
          }, context.now()));
        let response = result.body as any;
        if (result.replayed) reply.header("Idempotent-Replayed", "true");
        if (response.status === "queued" && !response.jobId) {
          try { const jobId = await dependencies.queue.enqueue(response.analysisRunId); await repository.markAnalysisQueued(response.analysisRunId, jobId); response = { ...response, jobId }; }
          catch { await repository.markAnalysisFailed(response.analysisRunId, "Belge analizi kuyruğa eklenemedi."); response = { ...response, status: "failed" }; }
        }
        if (!result.replayed || response.jobId) await database.pool.query("UPDATE idempotency_records SET response_body=$1::jsonb WHERE scope_user_id=$2 AND endpoint_key=$3 AND idempotency_key=$4", [JSON.stringify(response),actor.userId,`analysis.${request.params.versionId}.start`,key]);
        return reply.code(202).send(response);
      } catch (error) { return sendDocumentError(error, reply, request); }
    });

    app.get<{ Params: { jobId: string } }>("/api/v1/analysis-jobs/:jobId", {
      schema: { params: JobParams, response: { 200: AnalysisJobResponseSchema, 401: ApiErrorResponseSchema, 403: ApiErrorResponseSchema, 404: ApiErrorResponseSchema } },
    }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      try {
        const session = await context.authenticate(request);
        const job = await repository.analysisByJobId(request.params.jobId);
        if (!job) throw new DocumentFailure(404,"NOT_FOUND","Kayıt bulunamadı.");
        await documents.readableVersion(actorFromSession(session.actor), job.documentVersionId);
        return { jobId: job.backgroundJobId, analysisRunId: job.id, runNumber: job.runNumber, documentVersionId: job.documentVersionId,
          isCurrentVersion: job.isCurrentVersion, isLatestForVersion: job.isLatestForVersion, status: job.status, ruleSetVersionId: job.ruleSetVersionId,
          policyVersionId: job.policyVersionId, analysisProfileVersion: job.analysisProfileVersion, triggerKind: job.triggerKind,
          requiresHumanReview: job.requiresHumanReview, ...(job.errorSummary ? { errorSummary: job.errorSummary } : {}), aiExecution: job.aiExecution,
          ...(job.startedAt ? { startedAt: job.startedAt } : {}), ...(job.completedAt ? { completedAt: job.completedAt } : {}) };
      } catch (error) { return sendDocumentError(error, reply, request); }
    });

    app.get<{ Params: { versionId: string }; Querystring: { status?: string; sourceType?: string } }>("/api/v1/document-versions/:versionId/findings", {
      schema: { params: VersionParams, querystring: FindingsQuery, response: { 200: FindingsResponseSchema, 401: ApiErrorResponseSchema, 403: ApiErrorResponseSchema, 404: ApiErrorResponseSchema } },
    }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      try { const session = await context.authenticate(request); const result = await documents.findings(actorFromSession(session.actor), request.params.versionId, request.query); if (!result) throw new DocumentFailure(404,"NOT_FOUND","Kayıt bulunamadı."); return result; }
      catch (error) { return sendDocumentError(error, reply, request); }
    });

    app.get<{ Params: { applicationId: string } }>("/api/v1/applications/:applicationId/findings", {
      schema: { params: UuidParams, response: { 200: ApplicationFindingsResponseSchema, 401: ApiErrorResponseSchema, 403: ApiErrorResponseSchema, 404: ApiErrorResponseSchema } },
    }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      try {
        const session = await context.authenticate(request);
        await documents.listApplicationDocuments(actorFromSession(session.actor), request.params.applicationId);
        const snapshot = await repository.findingsForApplication(request.params.applicationId);
        if (!snapshot) throw new DocumentFailure(404,"NOT_FOUND","Kayıt bulunamadı.");
        const readiness = await repository.readiness(request.params.applicationId);
        const blockingIssues = snapshot.findings.filter((item: any) => item.blocksSubmission);
        const aiWarnings = snapshot.findings.filter((item: any) => item.status === "issue" && !item.blocksSubmission);
        const uncertainItems = snapshot.findings.filter((item: any) => item.status === "uncertain");
        const technicalErrors = snapshot.findings.filter((item: any) => item.status === "technical_error");
        const comparison = snapshot.documentComparisons.reduce((result: { differences: unknown[]; suggestions: unknown[] }, item: { documentVersionId: string; values: Record<string, string> }) => {
          const compared = compareApplicationToDocument({
            application: {
              companyName: snapshot.application.company?.name ?? null,
              internshipStart: snapshot.application.plannedStartDate,
              internshipEnd: snapshot.application.plannedEndDate,
              studentName: snapshot.application.studentName,
              studentNumber: snapshot.application.studentNumber,
            },
            document: item.values,
            documentVersionId: item.documentVersionId,
          });
          result.differences.push(...compared.differences);
          result.suggestions.push(...compared.suggestions);
          return result;
        }, { differences: [], suggestions: [] });
        return { applicationId: request.params.applicationId, ruleSetVersionId: snapshot.application.ruleSetVersionId,
          policyVersionId: snapshot.application.policyVersionId,
          allDocumentsAnalyzed: snapshot.allDocumentsAnalyzed,
          documents: snapshot.documents,
          canSubmit: canSubmitApplication(snapshot.application, readiness), blockingIssues, aiWarnings, uncertainItems, technicalErrors,
          documentDifferences: comparison.differences, documentSuggestions: comparison.suggestions,
          aiExecutionSummary: snapshot.aiExecutionSummary };
      } catch (error) { return sendDocumentError(error, reply, request); }
    });
  };
}
