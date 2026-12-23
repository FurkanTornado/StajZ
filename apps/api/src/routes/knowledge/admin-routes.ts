import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { createHash, randomUUID } from "node:crypto";
import { DocumentReadError, detectDocumentType, mimeTypeFor, readDocument, safeFileName, type DocumentStoragePort, type MalwareScannerPort } from "@stajz/adapter-documents";
import type { createDatabase } from "@stajz/postgres";
import {
  ActivateRuleProfileBodySchema,
  ActivateRuleProfileResponseSchema,
  AdminCalendarResponseSchema,
  AdminKnowledgeDocumentListResponseSchema,
  AdminScopesResponseSchema,
  AdminUserListResponseSchema,
  AdminUserSchema,
  ApiErrorResponseSchema,
  AuditEventListResponseSchema,
  CreateAdminKnowledgeDocumentBodySchema,
  CreateAdminKnowledgeDocumentResponseSchema,
  CreateAdminUserBodySchema,
  CreateRuleProfileBodySchema,
  KnowledgeVersionStatusSchema,
  PutAdminCalendarBodySchema,
  RoleSchema,
  RuleProfileListResponseSchema,
  RuleProfileSchema,
  RuleProfileStatusSchema,
  SystemSettingListResponseSchema,
  SystemSettingSchema,
  UpdateAdminKnowledgeVersionBodySchema,
  UpdateAdminKnowledgeVersionResponseSchema,
  UpdateAdminUserRolesBodySchema,
  UpdateSystemSettingBodySchema,
  UuidSchema,
  type ActivateRuleProfileBody,
  type CreateAdminKnowledgeDocumentBody,
  type CreateAdminUserBody,
  type CreateRuleProfileBody,
  type KnowledgeVersionStatus,
  type PutAdminCalendarBody,
  type Role,
  type RuleProfileStatus,
  type UpdateAdminKnowledgeVersionBody,
  type UpdateAdminUserRolesBody,
  type UpdateSystemSettingBody,
} from "@stajz/contracts";
import type { FastifyInstance } from "fastify";
import { HttpFailure } from "../../http/failure.js";
import { idempotencyKey, withIdempotency } from "../../http/idempotency.js";
import type { RouteContext } from "../../http/route-context.js";
import { parseIfMatchVersion, resolveExpectedVersion, runKnowledge, setNoStore, type KnowledgeServices } from "./helpers.js";
import { readMultipartUpload } from "../../http/multipart.js";

const listUsersQuerySchema = Type.Object({
  role: Type.Optional(RoleSchema),
  departmentId: Type.Optional(UuidSchema),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
}, { additionalProperties: false });

const userIdParamsSchema = Type.Object({
  userId: UuidSchema,
}, { additionalProperties: false });

const listSettingsQuerySchema = Type.Object({
  departmentId: Type.Optional(UuidSchema),
}, { additionalProperties: false });

const settingKeyParamsSchema = Type.Object({
  settingKey: Type.String({ minLength: 1, maxLength: 120 }),
}, { additionalProperties: false });

const listAdminKnowledgeQuerySchema = Type.Object({
  departmentId: Type.Optional(UuidSchema),
  termId: Type.Optional(UuidSchema),
  docType: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  status: Type.Optional(KnowledgeVersionStatusSchema),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
}, { additionalProperties: false });

const knowledgeVersionParamsSchema = Type.Object({
  knowledgeDocId: UuidSchema,
  versionId: UuidSchema,
}, { additionalProperties: false });

const calendarScopeParamsSchema = Type.Object({
  departmentId: UuidSchema,
  termId: UuidSchema,
}, { additionalProperties: false });

const listRuleProfilesQuerySchema = Type.Object({
  departmentId: Type.Optional(UuidSchema),
  termId: Type.Optional(UuidSchema),
  internshipType: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  status: Type.Optional(RuleProfileStatusSchema),
}, { additionalProperties: false });

const ruleProfileParamsSchema = Type.Object({
  ruleSetVersionId: UuidSchema,
}, { additionalProperties: false });

const listAuditEventsQuerySchema = Type.Object({
  actorUserId: Type.Optional(UuidSchema),
  action: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
  targetType: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
}, { additionalProperties: false });

export function registerAdminRoutes(
  app: FastifyInstance,
  context: RouteContext,
  services: KnowledgeServices,
  database: ReturnType<typeof createDatabase>,
  uploadDependencies?: { storage: DocumentStoragePort; scanner?: MalwareScannerPort },
): void {
  app.get("/api/v1/admin/scopes", {
    schema: {
      response: {
        200: AdminScopesResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticate(request);
    return await runKnowledge(() => services.knowledge.listAdminScopes(session.actor));
  });

  // --- Users ---

  app.get<{
    Querystring: { role?: Role; departmentId?: string; limit?: number; cursor?: string };
  }>("/api/v1/admin/users", {
    schema: {
      querystring: listUsersQuerySchema,
      response: {
        200: AdminUserListResponseSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticate(request);
    return await runKnowledge(() => services.adminUsers.listUsers(session.actor, request.query));
  });

  app.post<{
    Body: CreateAdminUserBody;
  }>("/api/v1/admin/users", {
    schema: {
      body: CreateAdminUserBodySchema,
      response: {
        201: AdminUserSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
        409: ApiErrorResponseSchema,
        422: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticateMutation(request);
    const created = await runKnowledge(() =>
      services.adminUsers.createUser(
        { actor: session.actor, requestId: request.id, now: context.now() },
        request.body,
      ));
    return reply.code(201).send(created);
  });

  app.patch<{
    Params: { userId: string };
    Body: UpdateAdminUserRolesBody;
  }>("/api/v1/admin/users/:userId/roles", {
    schema: {
      params: userIdParamsSchema,
      body: UpdateAdminUserRolesBodySchema,
      response: {
        200: AdminUserSchema,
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
      services.adminUsers.updateUserRoles(
        { actor: session.actor, requestId: request.id, now: context.now() },
        request.params.userId,
        { ...request.body, expectedVersion },
      ));
  });

  // --- Settings ---

  app.get<{
    Querystring: { departmentId?: string };
  }>("/api/v1/admin/settings", {
    schema: {
      querystring: listSettingsQuerySchema,
      response: {
        200: SystemSettingListResponseSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticate(request);
    return await runKnowledge(() => services.systemSettings.listSettings(session.actor, request.query.departmentId));
  });

  app.patch<{
    Params: { settingKey: string };
    Body: UpdateSystemSettingBody;
  }>("/api/v1/admin/settings/:settingKey", {
    schema: {
      params: settingKeyParamsSchema,
      body: UpdateSystemSettingBodySchema,
      response: {
        200: SystemSettingSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
        409: ApiErrorResponseSchema,
        422: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticateMutation(request);
    const expectedVersion = resolveExpectedVersion(request.body.expectedVersion, request.headers["if-match"]);
    return await runKnowledge(() =>
      services.systemSettings.updateSetting(
        { actor: session.actor, requestId: request.id, now: context.now() },
        request.params.settingKey,
        { ...request.body, expectedVersion },
      ));
  });

  // --- Admin Knowledge Documents ---

  app.get<{
    Querystring: { departmentId?: string; termId?: string; docType?: string; status?: KnowledgeVersionStatus; limit?: number; cursor?: string };
  }>("/api/v1/admin/knowledge/documents", {
    schema: {
      querystring: listAdminKnowledgeQuerySchema,
      response: {
        200: AdminKnowledgeDocumentListResponseSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticate(request);
    return await runKnowledge(() => services.knowledge.listAdminDocuments(session.actor, request.query));
  });

  app.post<{
    Body: CreateAdminKnowledgeDocumentBody;
  }>("/api/v1/admin/knowledge/documents", {
    // Oturum, CSRF ve yönetici rolü gövde çözümlemesinden önce doğrulanır;
    // böylece yetkili yöneticinin multipart gönderimi 415 alırken yetkisiz istekler 401/403 alır.
    preParsing: async (request, reply, payload) => {
      setNoStore(reply);
      const session = await context.authenticateMutation(request);
      if (!session.actor.roles.includes("admin")) {
        throw new HttpFailure(403, { code: "forbidden", message: "Bu işlem yalnızca yöneticilere açıktır.", retryable: false });
      }
      return payload;
    },
    schema: {
      response: {
        201: CreateAdminKnowledgeDocumentResponseSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
        404: ApiErrorResponseSchema,
        409: ApiErrorResponseSchema,
        415: ApiErrorResponseSchema,
        422: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticateMutation(request);
    let body = request.body as CreateAdminKnowledgeDocumentBody;
    let storageObject: { id: string; bucket: string; key: string } | undefined;
    if (request.isMultipart()) {
      if (!uploadDependencies?.storage) throw new HttpFailure(503, { code: "unavailable", message: "Dosya depolama servisi kullanılamıyor.", retryable: true }, "STORAGE_UNAVAILABLE");
      if (!uploadDependencies.scanner) throw new HttpFailure(503, { code: "unavailable", message: "Zararlı dosya taraması şu anda kullanılamıyor.", retryable: true }, "MALWARE_SCANNER_UNAVAILABLE");
      const multipart = await readMultipartUpload(request, ["metadata", "knowledgeDocId", "docType", "title", "departmentId", "termId", "effectiveFrom", "effectiveTo", "sourceRef", "isInstitutionVerified", "status"]);
      const directFields: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(multipart.fields)) {
        if (key === "metadata") continue;
        directFields[key] = key === "isInstitutionVerified" ? value === "true" : value.length === 0 ? null : value;
      }
      let metadata: Record<string, unknown> = {};
      if (multipart.fields.metadata) {
        try { const parsed = JSON.parse(multipart.fields.metadata) as unknown; if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(); metadata = parsed as Record<string, unknown>; }
        catch { throw new HttpFailure(400, { code: "invalid_input", message: "Dosya metaverisi geçersiz.", retryable: false }, "INVALID_INPUT"); }
      }
      let type: ReturnType<typeof detectDocumentType>;
      try { type = detectDocumentType(multipart.bytes, multipart.filename); }
      catch (error) { const reason = error instanceof Error ? error.message : "unsupported_format"; throw new HttpFailure(415, { code: "unsupported_file", message: "Dosya türü, uzantısı ve içeriği eşleşmiyor veya desteklenmiyor.", retryable: false }, reason.toUpperCase()); }
      let read;
      try { read = await readDocument(multipart.bytes, { id: randomUUID(), type, version: 1 }, { filename: multipart.filename, declaredMimeType: multipart.mimeType }); }
      catch (error) { if (error instanceof DocumentReadError) throw new HttpFailure(422, error.error, error.reason.toUpperCase()); throw error; }
      if (read.needsOcr || read.extraction.status !== "success") throw new HttpFailure(422, { code: "invalid_input", message: "Dosyadan güvenli metin okunamadı; belge yayımlanamaz.", retryable: false }, "DOCUMENT_TEXT_UNREADABLE");
      let scan: "clean" | "infected";
      try { scan = await uploadDependencies.scanner.scan(multipart.bytes, safeFileName(multipart.filename)); }
      catch { throw new HttpFailure(503, { code: "unavailable", message: "Zararlı dosya taraması şu anda kullanılamıyor.", retryable: true }, "MALWARE_SCANNER_UNAVAILABLE"); }
      if (scan !== "clean") throw new HttpFailure(422, { code: "invalid_input", message: "Dosya güvenlik taramasından geçemedi.", retryable: false }, "MALWARE_DETECTED");
      const grouped = new Map<string, string[]>();
      for (const segment of read.extraction.segments) {
        const text = segment.text.trim();
        if (!text) continue;
        const location = segment.location;
        const ref = location.kind === "page_region" ? `Sayfa ${location.page}`
          : location.kind === "docx_paragraph" ? `Paragraf ${location.paragraphIndex + 1}`
            : location.kind === "docx_table_cell" ? `Tablo ${location.tableIndex + 1}, satır ${location.rowIndex + 1}`
              : location.kind === "xlsx_cell" ? `${location.sheetName} · ${location.range}` : "Belge";
        const key = type === "xlsx" && location.kind === "xlsx_cell" ? location.sheetName : ref;
        grouped.set(key, [...(grouped.get(key) ?? []), text]);
      }
      const sections = [...grouped.entries()].map(([pageOrSectionRef, values]) => ({ pageOrSectionRef, contentText: values.join("\n") }));
      body = { ...metadata, ...directFields, sections } as CreateAdminKnowledgeDocumentBody;
      if (sections.length === 0 || sections.length > 100 || sections.every(section => section.contentText.trim().length === 0)) throw new HttpFailure(422, { code: "invalid_input", message: "Dosyadan yayımlanabilir metin bölümleri çıkarılamadı.", retryable: false }, "DOCUMENT_TEXT_UNREADABLE");
      if (!Value.Check(CreateAdminKnowledgeDocumentBodySchema, body)) throw new HttpFailure(400, { code: "invalid_input", message: "Dosya metaverisi geçersiz.", retryable: false }, "INVALID_INPUT");
      const checksum = createHash("sha256").update(multipart.bytes).digest("hex");
      const object = await uploadDependencies.storage.put(multipart.bytes, checksum, mimeTypeFor(type));
      storageObject = { id: randomUUID(), bucket: object.bucket, key: object.key };
      try {
        await database.pool.query("INSERT INTO storage_objects(id,bucket,storage_key,checksum,byte_size) VALUES($1,$2,$3,$4,$5)", [storageObject.id,object.bucket,object.key,checksum,multipart.bytes.byteLength]);
      } catch (error) { await uploadDependencies.storage.delete(object).catch(() => undefined); throw error; }
    } else if (!Value.Check(CreateAdminKnowledgeDocumentBodySchema, body)) {
      throw new HttpFailure(400, { code: "invalid_input", message: "İstek alanları geçersiz.", retryable: false }, "INVALID_INPUT");
    }
    let created;
    try {
      created = await runKnowledge(() => services.knowledge.createDocumentOrVersion(
        { actor: session.actor, requestId: request.id, now: context.now() }, body, storageObject?.id));
    } catch (error) {
      if (storageObject && uploadDependencies?.storage) {
        await database.pool.query("DELETE FROM storage_objects WHERE id=$1", [storageObject.id]).catch(() => undefined);
        await uploadDependencies.storage.delete({ bucket: storageObject.bucket, key: storageObject.key }).catch(() => undefined);
      }
      throw error;
    }
    return reply.code(201).send(created);
  });

  app.patch<{
    Params: { knowledgeDocId: string; versionId: string };
    Body: UpdateAdminKnowledgeVersionBody;
  }>("/api/v1/admin/knowledge/documents/:knowledgeDocId/versions/:versionId", {
    schema: {
      params: knowledgeVersionParamsSchema,
      body: UpdateAdminKnowledgeVersionBodySchema,
      response: {
        200: UpdateAdminKnowledgeVersionResponseSchema,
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
      services.knowledge.updateVersion(
        { actor: session.actor, requestId: request.id, now: context.now() },
        request.params.knowledgeDocId,
        request.params.versionId,
        { ...request.body, expectedVersion },
      ));
  });

  // --- Admin Calendar ---

  app.get<{
    Params: { departmentId: string; termId: string };
  }>("/api/v1/admin/knowledge/calendar/:departmentId/:termId", {
    schema: {
      params: calendarScopeParamsSchema,
      response: {
        200: AdminCalendarResponseSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
        404: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticate(request);
    return await runKnowledge(() =>
      services.calendars.getAdminCalendar(session.actor, request.params.departmentId, request.params.termId));
  });

  app.put<{
    Params: { departmentId: string; termId: string };
    Body: PutAdminCalendarBody;
  }>("/api/v1/admin/knowledge/calendar/:departmentId/:termId", {
    schema: {
      params: calendarScopeParamsSchema,
      body: PutAdminCalendarBodySchema,
      response: {
        200: AdminCalendarResponseSchema,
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
    const ifMatch = parseIfMatchVersion(request.headers["if-match"]);
    if (ifMatch !== undefined && request.body.expectedVersion !== undefined && ifMatch !== request.body.expectedVersion) {
      throw new HttpFailure(400, { code: "invalid_input", message: "Sürüm başlığı ile istek gövdesi uyuşmuyor.", retryable: false }, "INVALID_INPUT");
    }
    const expectedVersion = request.body.expectedVersion ?? ifMatch;
    return await runKnowledge(() =>
      services.calendars.replaceAdminCalendar(
        { actor: session.actor, requestId: request.id, now: context.now() },
        request.params.departmentId,
        request.params.termId,
        { items: request.body.items, ...(expectedVersion === undefined ? {} : { expectedVersion }) },
      ));
  });

  // --- Admin Rule Profiles ---

  app.get<{
    Querystring: { departmentId?: string; termId?: string; internshipType?: string; status?: RuleProfileStatus };
  }>("/api/v1/admin/rule-profiles", {
    schema: {
      querystring: listRuleProfilesQuerySchema,
      response: {
        200: RuleProfileListResponseSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticate(request);
    return await runKnowledge(() => services.ruleProfiles.listRuleProfiles(session.actor, request.query));
  });

  app.post<{
    Body: CreateRuleProfileBody;
  }>("/api/v1/admin/rule-profiles", {
    schema: {
      body: CreateRuleProfileBodySchema,
      response: {
        201: RuleProfileSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
        409: ApiErrorResponseSchema,
        422: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticateMutation(request);
    if (!session.actor.roles.includes("admin")) {
      throw new HttpFailure(403, { code: "forbidden", message: "Bu işlem yalnızca yöneticilere açıktır.", retryable: false });
    }
    const key = idempotencyKey(request.headers["idempotency-key"]);
    const result = await services.withRuleProfileTransaction((client, ruleProfiles) =>
      withIdempotency(
        { client },
        { userId: session.actor.userId, endpoint: "admin.rule_profiles.create", key },
        request.body,
        async () => ({
          status: 201,
          body: await runKnowledge(() =>
            ruleProfiles.createDraftRuleProfile(
              { actor: session.actor, requestId: request.id, now: context.now() },
              request.body,
            )),
        }),
        context.now(),
      ));
    if (result.replayed) reply.header("Idempotent-Replayed", "true");
    return reply.code(result.status).send(result.body);
  });

  app.post<{
    Params: { ruleSetVersionId: string };
    Body: ActivateRuleProfileBody;
  }>("/api/v1/admin/rule-profiles/:ruleSetVersionId/activate", {
    schema: {
      params: ruleProfileParamsSchema,
      body: ActivateRuleProfileBodySchema,
      response: {
        200: ActivateRuleProfileResponseSchema,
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
    if (!session.actor.roles.includes("admin")) {
      throw new HttpFailure(403, { code: "forbidden", message: "Bu işlem yalnızca yöneticilere açıktır.", retryable: false });
    }
    const expectedVersion = resolveExpectedVersion(request.body.expectedVersion, request.headers["if-match"]);
    const key = idempotencyKey(request.headers["idempotency-key"]);
    const ruleSetVersionId = request.params.ruleSetVersionId;
    const result = await services.withRuleProfileTransaction((client, ruleProfiles) =>
      withIdempotency(
        { client },
        { userId: session.actor.userId, endpoint: `admin.rule_profiles.${ruleSetVersionId}.activate`, key },
        request.body,
        async () => ({
          status: 200,
          body: await runKnowledge(() =>
            ruleProfiles.activateRuleProfile(
              { actor: session.actor, requestId: request.id, now: context.now() },
              ruleSetVersionId,
              expectedVersion,
            )),
        }),
        context.now(),
      ));
    if (result.replayed) reply.header("Idempotent-Replayed", "true");
    return reply.code(result.status).send(result.body);
  });

  // --- Admin Audit Events ---

  app.get<{
    Querystring: { actorUserId?: string; action?: string; targetType?: string; limit?: number; cursor?: string };
  }>("/api/v1/admin/audit-events", {
    schema: {
      querystring: listAuditEventsQuerySchema,
      response: {
        200: AuditEventListResponseSchema,
        400: ApiErrorResponseSchema,
        401: ApiErrorResponseSchema,
        403: ApiErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    setNoStore(reply);
    const session = await context.authenticate(request);
    return await runKnowledge(() => services.auditEvents.listAuditEvents(session.actor, request.query));
  });
}
