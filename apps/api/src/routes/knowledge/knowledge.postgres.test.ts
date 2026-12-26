import { randomUUID } from "node:crypto";
import { ScenarioIdentityProvider } from "@stajz/identity";
import { createDatabase, PostgresIdentityRepository } from "@stajz/postgres";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { buildApiApp } from "../../app.js";
import type { ApiConfig } from "../../config.js";
import { createKnowledgeRoutes } from "../knowledge.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const postgresSuite = describe.skipIf(databaseUrl === undefined || databaseUrl.length === 0);

const DEPT_A = "00000000-0000-4000-8000-000000000611";
const DEPT_B = "00000000-0000-4000-8000-000000000612";
const TERM_1 = "00000000-0000-4000-8000-000000000701";
const POLICY_A = "00000000-0000-4000-8000-000000000721";
const POLICY_B = "00000000-0000-4000-8000-000000000722";
const SEEDED_DOC_1 = "00000000-0000-4000-8000-000000000801";
const SEEDED_VER_ARCHIVED = "00000000-0000-4000-8000-000000000814";
const SEEDED_VER_PUBLISHED = "00000000-0000-4000-8000-000000000811";
const SEEDED_FAQ_A_1 = "00000000-0000-4000-8000-000000000871";
const SEEDED_FAQ_A_2 = "00000000-0000-4000-8000-000000000872";
const SEEDED_FAQ_B = "00000000-0000-4000-8000-000000000873";
const SEEDED_RSV_ACTIVE_A = "00000000-0000-4000-8000-000000000735";
const SEEDED_RSV_ACTIVE_B = "00000000-0000-4000-8000-000000000736";
const SEEDED_RSV_ARCHIVED_A = "00000000-0000-4000-8000-000000000731";
const SEEDED_RSV_ARCHIVED_B = "00000000-0000-4000-8000-000000000732";

function testConfig(): ApiConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 3102,
    appOrigin: "http://127.0.0.1:5202",
    demoScenariosEnabled: true,
    sessionCookieName: "stajz_session",
    sessionCookieSecure: false,
    sessionTtlSeconds: 3_600,
    logLevel: "silent",
  };
}

function cookieFrom(headers: Record<string, unknown>, name = "stajz_session"): string {
  const rawValue = headers["set-cookie"];
  const values = Array.isArray(rawValue)
    ? rawValue.filter((value): value is string => typeof value === "string")
    : typeof rawValue === "string" ? rawValue.split(/,(?=\s*stajz_)/) : [];
  const header = values.find((value) => value.startsWith(`${name}=`));
  if (header === undefined) throw new Error(`${name} cookie missing`);
  return header.split(";", 1)[0] ?? "";
}

type SessionHandle = {
  cookie: string;
  csrfToken: string;
  user: { id: string; roles: string[]; assignedDepartmentIds: string[]; departmentId?: string };
};

async function login(app: ReturnType<typeof buildApiApp>, accountHandle: string): Promise<SessionHandle> {
  const csrf = await app.inject({ method: "GET", url: "/api/v1/auth/csrf" });
  const csrfToken = csrf.json().csrfToken as string;
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: {
      origin: "http://127.0.0.1:5202",
      cookie: cookieFrom(csrf.headers, "stajz_login_csrf"),
      "x-csrf-token": csrfToken,
    },
    payload: { accountHandle },
  });
  if (response.statusCode !== 200) throw new Error(`Login failed for ${accountHandle}: ${response.statusCode}`);
  const body = response.json() as { csrfToken: string; user: SessionHandle["user"] };
  return { cookie: cookieFrom(response.headers), csrfToken: body.csrfToken, user: body.user };
}

function authHeaders(session: SessionHandle, includeCsrf = true, idempotencyKey?: string): Record<string, string> {
  return {
    cookie: session.cookie,
    origin: "http://127.0.0.1:5202",
    ...(includeCsrf ? { "x-csrf-token": session.csrfToken } : {}),
    ...(idempotencyKey !== undefined ? { "idempotency-key": idempotencyKey } : {}),
  };
}

function createTestHarness(initialNow = new Date("2026-12-23T10:00:00.000Z")) {
  if (databaseUrl === undefined) throw new Error("TEST_DATABASE_URL required");
  const database = createDatabase(databaseUrl);
  let now = initialNow;
  const identityRepository = new PostgresIdentityRepository(database.db);
  const app = buildApiApp({
    config: testConfig(),
    identityRepository,
    identityProvider: new ScenarioIdentityProvider(identityRepository),
    now: () => now,
    routeModules: [createKnowledgeRoutes(database)],
  });
  return {
    app,
    database,
    setNow(next: Date) {
      now = next;
    },
    async close() {
      await app.close();
      await database.pool.end();
    },
  };
}

const SEEDED_DOC_IDS = [
  "00000000-0000-4000-8000-000000000801",
  "00000000-0000-4000-8000-000000000802",
  "00000000-0000-4000-8000-000000000803",
  "00000000-0000-4000-8000-000000000804",
];
const SEEDED_VERSION_IDS = [
  "00000000-0000-4000-8000-000000000811",
  "00000000-0000-4000-8000-000000000812",
  "00000000-0000-4000-8000-000000000813",
  "00000000-0000-4000-8000-000000000814",
  "00000000-0000-4000-8000-000000000815",
];
const SEEDED_RSV_IDS = [SEEDED_RSV_ACTIVE_A, SEEDED_RSV_ACTIVE_B, SEEDED_RSV_ARCHIVED_A, SEEDED_RSV_ARCHIVED_B, "00000000-0000-4000-8000-000000000733", "00000000-0000-4000-8000-000000000734"];
const SEEDED_FAQ_IDS = [SEEDED_FAQ_A_1, SEEDED_FAQ_A_2, SEEDED_FAQ_B];
const SEEDED_SETTING_IDS = [
  "00000000-0000-4000-8000-000000000851",
  "00000000-0000-4000-8000-000000000852",
  "00000000-0000-4000-8000-000000000853",
  "00000000-0000-4000-8000-000000000854",
  "00000000-0000-4000-8000-000000000855",
];

async function restoreSeededKnowledgeState(dbUrl: string): Promise<void> {
  const database = createDatabase(dbUrl);
  try {
    // 1. Test sırasında yayımda kalan tüm test belge sürümlerini arşivle; taslak test kayıtlarını temizle.
    await database.pool.query(
      "UPDATE knowledge_versions SET status = 'archived', revision = revision + 1 WHERE status = 'published' AND id <> ALL($1::uuid[])",
      [SEEDED_VERSION_IDS],
    );
    await database.pool.query(
      "DELETE FROM knowledge_chunks WHERE knowledge_version_id IN (SELECT id FROM knowledge_versions WHERE status = 'draft' AND id <> ALL($1::uuid[]))",
      [SEEDED_VERSION_IDS],
    );
    await database.pool.query(
      "DELETE FROM knowledge_versions WHERE status = 'draft' AND id <> ALL($1::uuid[])",
      [SEEDED_VERSION_IDS],
    );
    await database.pool.query(
      `DELETE FROM knowledge_documents
       WHERE id <> ALL($1::uuid[])
         AND NOT EXISTS (SELECT 1 FROM knowledge_versions kv WHERE kv.knowledge_document_id = knowledge_documents.id)`,
      [SEEDED_DOC_IDS],
    );

    // 2. Test kural profillerini pasifleştir/temizle; seed aktif profilleri koru.
    await database.pool.query(
      "UPDATE rule_set_versions SET status = 'archived', revision = revision + 1 WHERE status = 'active' AND id <> ALL($1::uuid[])",
      [SEEDED_RSV_IDS],
    );
    await database.pool.query(
      "DELETE FROM calendar_rules WHERE rule_set_version_id IN (SELECT id FROM rule_set_versions WHERE status = 'draft' AND id <> ALL($1::uuid[]))",
      [SEEDED_RSV_IDS],
    );
    await database.pool.query(
      "DELETE FROM rule_set_document_types WHERE rule_set_version_id <> ALL($1::uuid[])",
      [SEEDED_RSV_IDS],
    );
    await database.pool.query(
      "DELETE FROM rule_set_versions WHERE status = 'draft' AND id <> ALL($1::uuid[])",
      [SEEDED_RSV_IDS],
    );

    // 3. Cevap düzeltme seed kayıtlarını ilk durumuna getir ve test kayıtlarını sil.
    await database.pool.query("DELETE FROM faq_corrections WHERE id <> ALL($1::uuid[])", [SEEDED_FAQ_IDS]);
    await database.pool.query(`
      INSERT INTO faq_corrections (id, department_id, question_normalized, corrected_answer, source_knowledge_version_id, pii_scrubbed, status, approved_by_user_id, version, created_at, updated_at) VALUES
        ('00000000-0000-4000-8000-000000000871', '00000000-0000-4000-8000-000000000611', 'Zorunlu yaz stajı kaç iş günüdür?', 'Kurgusal yönergeye göre zorunlu yaz stajı 20 iş günüdür.', '00000000-0000-4000-8000-000000000811', true, 'published', '00000000-0000-4000-8000-000000000622', 1, now(), now()),
        ('00000000-0000-4000-8000-000000000872', '00000000-0000-4000-8000-000000000611', 'Başvuru belgeleri nereye teslim edilir?', 'Belgeler sistem üzerinden yüklenir.', '00000000-0000-4000-8000-000000000813', false, 'draft', NULL, 1, now(), now()),
        ('00000000-0000-4000-8000-000000000873', '00000000-0000-4000-8000-000000000612', 'Bölüm B takvimi açıklandı mı?', 'Takvim henüz yayımlanmadığı için kesin tarih belirtilmez.', NULL, false, 'draft', NULL, 1, now(), now())
      ON CONFLICT (id) DO UPDATE SET
        department_id = EXCLUDED.department_id,
        question_normalized = EXCLUDED.question_normalized,
        corrected_answer = EXCLUDED.corrected_answer,
        source_knowledge_version_id = EXCLUDED.source_knowledge_version_id,
        pii_scrubbed = EXCLUDED.pii_scrubbed,
        status = EXCLUDED.status,
        approved_by_user_id = EXCLUDED.approved_by_user_id,
        version = 1,
        updated_at = EXCLUDED.updated_at
    `);

    // 4. Sistem ayarlarını ilk seed durumuna getir.
    await database.pool.query("DELETE FROM system_settings WHERE id <> ALL($1::uuid[])", [SEEDED_SETTING_IDS]);
    await database.pool.query(`
      INSERT INTO system_settings (id, setting_key, department_id, value_json, version, updated_by_user_id) VALUES
        ('00000000-0000-4000-8000-000000000851', 'ai.external_data_transfer_enabled', NULL, 'false'::jsonb, 1, '00000000-0000-4000-8000-000000000625'),
        ('00000000-0000-4000-8000-000000000852', 'ai.default_mode', NULL, '"mock"'::jsonb, 1, '00000000-0000-4000-8000-000000000625'),
        ('00000000-0000-4000-8000-000000000853', 'knowledge.default_page_size', NULL, '20'::jsonb, 1, '00000000-0000-4000-8000-000000000625'),
        ('00000000-0000-4000-8000-000000000854', 'calendar.unpublished_notice', NULL, '"Takvim tarihi henüz açıklanmadı."'::jsonb, 1, '00000000-0000-4000-8000-000000000625'),
        ('00000000-0000-4000-8000-000000000855', 'review.require_revision_reason', NULL, 'true'::jsonb, 1, '00000000-0000-4000-8000-000000000625')
      ON CONFLICT (id) DO UPDATE SET
        value_json = EXCLUDED.value_json,
        version = 1,
        updated_by_user_id = EXCLUDED.updated_by_user_id,
        updated_at = now()
    `);

    // 5. Akademik takvim seed kayıtlarını ilk durumuna getir.
    await database.pool.query(
      "UPDATE academic_calendars SET version = 1 WHERE id IN ('00000000-0000-4000-8000-000000000751', '00000000-0000-4000-8000-000000000752')",
    );
    await database.pool.query(
      "DELETE FROM academic_calendar_events WHERE calendar_id IN ('00000000-0000-4000-8000-000000000751', '00000000-0000-4000-8000-000000000752')",
    );
    await database.pool.query(`
      INSERT INTO academic_calendar_events (id, calendar_id, event_type, label, event_date, is_published, published_at, source_ref) VALUES
        ('00000000-0000-4000-8000-000000000761', '00000000-0000-4000-8000-000000000751', 'application_deadline', 'Başvuru için son gün', '2027-05-14', true, '2026-10-01T09:00:00Z', 'Sentetik takvim'),
        ('00000000-0000-4000-8000-000000000861', '00000000-0000-4000-8000-000000000751', 'internship_start_window', 'Staj başlangıç dönemi', '2027-06-21', false, NULL, NULL),
        ('00000000-0000-4000-8000-000000000762', '00000000-0000-4000-8000-000000000752', 'application_deadline', 'Başvuru için son gün', NULL, false, NULL, NULL)
    `);
  } finally {
    await database.pool.end();
  }
}

postgresSuite("knowledge, calendar, faq-corrections, and admin routes with PostgreSQL", () => {
  afterEach(async () => {
    if (databaseUrl !== undefined && databaseUrl.length > 0) {
      await restoreSeededKnowledgeState(databaseUrl);
    }
  });

  afterAll(async () => {
    if (databaseUrl !== undefined && databaseUrl.length > 0) {
      await restoreSeededKnowledgeState(databaseUrl);
    }
  });
  it("Kabul A: serves only published effective content (Europe/Istanbul date), hides drafts/future/expired, masks unpublished calendar dates, and serves txt downloads safely", async () => {
    const harness = createTestHarness(new Date("2026-12-22T20:55:00.000Z")); // 23:55 on 2026-12-22 in Europe/Istanbul
    try {
      const admin = await login(harness.app, "demo-admin");

      // Create draft-only doc
      const draftDoc = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          docType: "guideline",
          title: "Kurgusal Taslak Belge",
          departmentId: DEPT_A,
          termId: TERM_1,
          effectiveFrom: "2026-09-01",
          sourceRef: "DRAFT-1",
          status: "draft",
          sections: [{ pageOrSectionRef: "Taslak 1", contentText: "Henüz yayımlanmadı." }],
        },
      });
      expect(draftDoc.statusCode).toBe(201);
      const draftDocId = draftDoc.json().knowledgeDocId as string;
      const draftVerId = draftDoc.json().versionId as string;

      // Create future-effective published doc starting 2026-12-23
      const futureDoc = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          docType: "announcement",
          title: "İstanbul Gece Yarısı Duyurusu",
          departmentId: DEPT_A,
          termId: TERM_1,
          effectiveFrom: "2026-12-23",
          sourceRef: "FUTURE-1",
          status: "published",
          sections: [{ pageOrSectionRef: "Duyuru", contentText: "23 Aralık itibarıyla yürürlüktedir." }],
        },
      });
      expect(futureDoc.statusCode).toBe(201);
      const futureDocId = futureDoc.json().knowledgeDocId as string;
      const futureVerId = futureDoc.json().versionId as string;

      // Create expired published doc ending 2026-12-21
      const expiredDoc = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          docType: "announcement",
          title: "Süresi Bitmiş Duyuru",
          departmentId: DEPT_A,
          termId: TERM_1,
          effectiveFrom: "2026-09-01",
          effectiveTo: "2026-12-21",
          sourceRef: "EXPIRED-1",
          status: "published",
          sections: [{ pageOrSectionRef: "Duyuru", contentText: "Süresi doldu." }],
        },
      });
      expect(expiredDoc.statusCode).toBe(201);
      const expiredDocId = expiredDoc.json().knowledgeDocId as string;
      const expiredVerId = expiredDoc.json().versionId as string;

      // Anonymous public list at 2026-12-22 23:55 Istanbul
      const listBeforeMidnight = await harness.app.inject({ method: "GET", url: "/api/v1/knowledge/documents?limit=50" });
      expect(listBeforeMidnight.statusCode).toBe(200);
      const beforeIds = (listBeforeMidnight.json().items as Array<{ id: string; currentVersion: { isInstitutionVerified: boolean; version: number; revision: number } }>).map((i) => i.id);
      expect(beforeIds).toContain(SEEDED_DOC_1);
      expect(beforeIds).not.toContain(draftDocId);
      expect(beforeIds).not.toContain(futureDocId);
      expect(beforeIds).not.toContain(expiredDocId);
      for (const item of listBeforeMidnight.json().items) {
        expect(typeof item.currentVersion.isInstitutionVerified).toBe("boolean");
        expect(item.currentVersion.version).toBeGreaterThanOrEqual(1);
        expect(item.currentVersion.revision).toBeGreaterThanOrEqual(1);
      }

      // Draft doc -> 404 detail & download
      expect((await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents/${draftDocId}` })).statusCode).toBe(404);
      expect((await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents/${draftDocId}/versions/${draftVerId}/download` })).statusCode).toBe(404);

      // Future doc before Istanbul midnight -> 404 detail & download
      expect((await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents/${futureDocId}` })).statusCode).toBe(404);
      expect((await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents/${futureDocId}/versions/${futureVerId}/download` })).statusCode).toBe(404);

      // Expired doc -> currentVersion is null, version marked not effective, download 404
      const expiredDetail = await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents/${expiredDocId}` });
      expect(expiredDetail.statusCode).toBe(200);
      expect(expiredDetail.json().currentVersion).toBeNull();
      expect(expiredDetail.json().versions[0].isEffectiveNow).toBe(false);
      expect(expiredDetail.json().versions[0].effectiveLabel).toBe("Yürürlükte değil");
      expect((await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents/${expiredDocId}/versions/${expiredVerId}/download` })).statusCode).toBe(404);

      // Advance clock 10 minutes -> 2026-12-23 00:05 in Europe/Istanbul (still 2026-12-22 UTC!)
      harness.setNow(new Date("2026-12-22T21:05:00.000Z"));
      const listAfterMidnight = await harness.app.inject({ method: "GET", url: "/api/v1/knowledge/documents?limit=50" });
      expect((listAfterMidnight.json().items as Array<{ id: string }>).map((i) => i.id)).toContain(futureDocId);
      const futureDetail = await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents/${futureDocId}` });
      expect(futureDetail.statusCode).toBe(200);
      expect(futureDetail.json().currentVersion.versionId).toBe(futureVerId);

      // Seeded doc detail shows archived version as "Yürürlükte değil", not current
      const seededDetail = await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents/${SEEDED_DOC_1}` });
      expect(seededDetail.statusCode).toBe(200);
      expect(seededDetail.json().currentVersion.versionId).toBe(SEEDED_VER_PUBLISHED);
      const archivedEntry = (seededDetail.json().versions as Array<{ versionId: string; isEffectiveNow: boolean; effectiveLabel: string; downloadPath: string | null }>)
        .find((v) => v.versionId === SEEDED_VER_ARCHIVED);
      expect(archivedEntry?.isEffectiveNow).toBe(false);
      expect(archivedEntry?.effectiveLabel).toBe("Yürürlükte değil");
      expect(archivedEntry?.downloadPath).toBeNull();

      // Published download headers & text body; archived download 404
      const download = await harness.app.inject({
        method: "GET",
        url: `/api/v1/knowledge/documents/${SEEDED_DOC_1}/versions/${SEEDED_VER_PUBLISHED}/download`,
      });
      expect(download.statusCode).toBe(200);
      expect(download.headers["content-type"]).toContain("text/plain");
      expect(download.headers["content-disposition"]).toMatch(/^attachment; filename=".*\.txt"$/);
      expect(download.headers["x-content-type-options"]).toBe("nosniff");
      expect(download.body).toContain("Zorunlu yaz stajı 20 iş günüdür.");
      expect((await harness.app.inject({
        method: "GET",
        url: `/api/v1/knowledge/documents/${SEEDED_DOC_1}/versions/${SEEDED_VER_ARCHIVED}/download`,
      })).statusCode).toBe(404);

      // Public calendar hides unpublished draft date (2027-06-21 exists in DB!)
      const calendarRes = await harness.app.inject({
        method: "GET",
        url: `/api/v1/knowledge/calendar?departmentId=${DEPT_A}&termId=${TERM_1}`,
      });
      expect(calendarRes.statusCode).toBe(200);
      expect(calendarRes.body).not.toContain("2027-06-21");
      const calendarBody = calendarRes.json() as { isInstitutionVerified: boolean; items: Array<{ eventType: string; eventDate: string | null; isPublished: boolean }> };
      expect(calendarBody.isInstitutionVerified).toBe(false);
      const unpublished = calendarBody.items.find((item) => item.eventType === "internship_start_window");
      expect(unpublished).toMatchObject({ eventDate: null, isPublished: false });
      const published = calendarBody.items.find((item) => item.eventType === "application_deadline");
      expect(published).toMatchObject({ eventDate: "2027-05-14", isPublished: true });
    } finally {
      await harness.close();
    }
  });

  it("Kabul B: enforces complete role matrix across anonymous, student, commission A/B, and admin", async () => {
    const harness = createTestHarness();
    try {
      const student = await login(harness.app, "student-a");
      const commissionA = await login(harness.app, "commission-a");
      const admin = await login(harness.app, "demo-admin");

      const adminGetUrls = [
        "/api/v1/admin/users",
        "/api/v1/admin/settings",
        "/api/v1/admin/knowledge/documents",
        `/api/v1/admin/knowledge/calendar/${DEPT_A}/${TERM_1}`,
        "/api/v1/admin/rule-profiles",
        "/api/v1/admin/audit-events",
      ];

      for (const url of adminGetUrls) {
        expect((await harness.app.inject({ method: "GET", url })).statusCode).toBe(401);
        expect((await harness.app.inject({ method: "GET", url, headers: authHeaders(student, false) })).statusCode).toBe(403);
        expect((await harness.app.inject({ method: "GET", url, headers: authHeaders(commissionA, false) })).statusCode).toBe(403);
        const ok = await harness.app.inject({ method: "GET", url, headers: authHeaders(admin, false) });
        expect(ok.statusCode).toBe(200);
        expect(ok.headers["cache-control"]).toBe("no-store");
      }

      const adminMutations: Array<{ method: "POST" | "PATCH" | "PUT"; url: string; payload: Record<string, unknown> }> = [
        {
          method: "POST",
          url: "/api/v1/admin/users",
          payload: { displayName: "Test", accountHandle: `unauth-${randomUUID().slice(0, 6)}`, roles: ["student"], assignedDepartmentIds: [DEPT_A], isSynthetic: true },
        },
        {
          method: "PATCH",
          url: `/api/v1/admin/users/${student.user.id}/roles`,
          payload: { roles: ["student"], assignedDepartmentIds: [DEPT_A], expectedVersion: 1 },
        },
        {
          method: "PATCH",
          url: "/api/v1/admin/settings/knowledge.default_page_size",
          payload: { valueJson: 25, expectedVersion: 1 },
        },
        {
          method: "POST",
          url: "/api/v1/admin/knowledge/documents",
          payload: { docType: "faq", title: "Deneme", effectiveFrom: "2026-09-01", sourceRef: "R", sections: [{ pageOrSectionRef: "1", contentText: "Metin" }] },
        },
        {
          method: "PATCH",
          url: `/api/v1/admin/knowledge/documents/${SEEDED_DOC_1}/versions/${SEEDED_VER_PUBLISHED}`,
          payload: { status: "archived", expectedVersion: 1 },
        },
        {
          method: "PUT",
          url: `/api/v1/admin/knowledge/calendar/${DEPT_A}/${TERM_1}`,
          payload: { items: [] },
        },
        {
          method: "POST",
          url: "/api/v1/admin/rule-profiles",
          payload: { policyVersionId: POLICY_A, departmentId: DEPT_A, termId: TERM_1, internshipType: "zorunlu_yaz", acceptedDocumentTypes: ["pdf"], calendarRules: [], sourceRef: "R" },
        },
        {
          method: "POST",
          url: `/api/v1/admin/rule-profiles/${SEEDED_RSV_ACTIVE_A}/activate`,
          payload: { expectedVersion: 1 },
        },
      ];

      for (const req of adminMutations) {
        expect((await harness.app.inject({ method: req.method, url: req.url, headers: { origin: "http://127.0.0.1:5202" }, payload: req.payload })).statusCode).toBe(401);
        expect((await harness.app.inject({ method: req.method, url: req.url, headers: authHeaders(student), payload: req.payload })).statusCode).toBe(403);
        expect((await harness.app.inject({ method: req.method, url: req.url, headers: authHeaders(commissionA), payload: req.payload })).statusCode).toBe(403);
      }

      // FAQ corrections role & department isolation
      expect((await harness.app.inject({ method: "GET", url: "/api/v1/knowledge/faq-corrections" })).statusCode).toBe(401);
      expect((await harness.app.inject({ method: "GET", url: "/api/v1/knowledge/faq-corrections", headers: authHeaders(student, false) })).statusCode).toBe(403);
      expect((await harness.app.inject({
        method: "POST",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(student),
        payload: { departmentId: DEPT_A, questionNormalized: "S", correctedAnswer: "C", piiScrubbed: true },
      })).statusCode).toBe(403);

      // Commission A sees only dept A; querying dept B returns 403; creating in dept B returns 403; patching dept B record returns 404!
      const commList = await harness.app.inject({ method: "GET", url: "/api/v1/knowledge/faq-corrections", headers: authHeaders(commissionA, false) });
      expect(commList.statusCode).toBe(200);
      expect((commList.json().items as Array<{ departmentId: string }>).every((item) => item.departmentId === DEPT_A)).toBe(true);

      expect((await harness.app.inject({
        method: "GET",
        url: `/api/v1/knowledge/faq-corrections?departmentId=${DEPT_B}`,
        headers: authHeaders(commissionA, false),
      })).statusCode).toBe(403);

      expect((await harness.app.inject({
        method: "POST",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(commissionA),
        payload: { departmentId: DEPT_B, questionNormalized: "B sorusu", correctedAnswer: "Cevap", piiScrubbed: true },
      })).statusCode).toBe(403);

      expect((await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/knowledge/faq-corrections/${SEEDED_FAQ_B}`,
        headers: authHeaders(commissionA),
        payload: { correctedAnswer: "Yetkisiz", expectedVersion: 1 },
      })).statusCode).toBe(404);

      // Admin sees all departments
      const adminFaqList = await harness.app.inject({ method: "GET", url: "/api/v1/knowledge/faq-corrections", headers: authHeaders(admin, false) });
      expect(adminFaqList.statusCode).toBe(200);
      expect((adminFaqList.json().items as Array<{ id: string }>).some((item) => item.id === SEEDED_FAQ_B)).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it("Kabul C: preserves older versions and blocks mutating published/archived knowledge or non-draft rule profiles via API and direct SQL", async () => {
    const harness = createTestHarness();
    const client = await harness.database.pool.connect();
    try {
      const admin = await login(harness.app, "demo-admin");

      // Create doc v1 published, then add v2 draft (v1 stays intact!)
      const v1 = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          docType: "guideline",
          title: "Değişmezlik Test Yönergesi",
          departmentId: DEPT_A,
          termId: TERM_1,
          effectiveFrom: "2026-09-01",
          sourceRef: "IMM-V1",
          status: "published",
          sections: [{ pageOrSectionRef: "Madde 1", contentText: "İlk sürüm metni." }],
        },
      });
      expect(v1.statusCode).toBe(201);
      const docId = v1.json().knowledgeDocId as string;
      const v1Id = v1.json().versionId as string;

      const v2 = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          knowledgeDocId: docId,
          effectiveFrom: "2026-10-01",
          sourceRef: "IMM-V2",
          status: "published",
          sections: [{ pageOrSectionRef: "Madde 1", contentText: "İkinci sürüm metni." }],
        },
      });
      expect(v2.statusCode).toBe(201);
      expect(v2.json().version).toBe(2);
      expect(v2.json().revision).toBe(1);

      // API rejects changing dates on published v1 (422) and reverting to draft (409)
      expect((await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/admin/knowledge/documents/${docId}/versions/${v1Id}`,
        headers: authHeaders(admin),
        payload: { status: "published", effectiveFrom: "2026-09-15", expectedVersion: 1 },
      })).statusCode).toBe(422);

      expect((await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/admin/knowledge/documents/${docId}/versions/${v1Id}`,
        headers: authHeaders(admin),
        payload: { status: "draft", expectedVersion: 1 },
      })).statusCode).toBe(409);

      // Valid transition published -> archived succeeds and increments revision
      const archived = await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/admin/knowledge/documents/${docId}/versions/${v1Id}`,
        headers: authHeaders(admin),
        payload: { status: "archived", expectedVersion: 1 },
      });
      expect(archived.statusCode).toBe(200);
      expect(archived.json().status).toBe("archived");
      expect(archived.json().version).toBe(1);
      expect(archived.json().revision).toBe(2);

      // Direct SQL immutability verification inside rollback transaction
      await client.query("BEGIN");
      const expectSqlRejected = async (sqlText: string, params: unknown[] = []) => {
        await client.query("SAVEPOINT sp_immut");
        try {
          await expect(client.query(sqlText, params)).rejects.toThrow();
        } finally {
          await client.query("ROLLBACK TO SAVEPOINT sp_immut");
          await client.query("RELEASE SAVEPOINT sp_immut");
        }
      };
      try {
        // Published knowledge version & chunks
        await expectSqlRejected("UPDATE knowledge_versions SET source_ref = 'HACKED' WHERE id = $1", [SEEDED_VER_PUBLISHED]);
        await expectSqlRejected("UPDATE knowledge_versions SET status = 'draft' WHERE id = $1", [SEEDED_VER_PUBLISHED]);
        await expectSqlRejected("DELETE FROM knowledge_versions WHERE id = $1", [SEEDED_VER_PUBLISHED]);
        await expectSqlRejected("UPDATE knowledge_chunks SET content_text = 'HACKED' WHERE knowledge_version_id = $1", [SEEDED_VER_PUBLISHED]);
        await expectSqlRejected("DELETE FROM knowledge_chunks WHERE knowledge_version_id = $1", [SEEDED_VER_PUBLISHED]);
        await expectSqlRejected(
          "INSERT INTO knowledge_chunks (id, knowledge_version_id, position, page_or_section_ref, content_text) VALUES ($1, $2, 99, 'Ek', 'Yetkisiz')",
          [randomUUID(), SEEDED_VER_PUBLISHED],
        );
        // Archived knowledge version
        await expectSqlRejected("UPDATE knowledge_versions SET status = 'published' WHERE id = $1", [v1Id]);
        await expectSqlRejected("UPDATE knowledge_chunks SET content_text = 'HACKED' WHERE knowledge_version_id = $1", [v1Id]);
        // Active rule_set_version & calendar_rules
        await expectSqlRejected("UPDATE rule_set_versions SET source_ref = 'HACKED' WHERE id = $1", [SEEDED_RSV_ACTIVE_A]);
        await expectSqlRejected("UPDATE rule_set_versions SET status = 'draft' WHERE id = $1", [SEEDED_RSV_ACTIVE_A]);
        await expectSqlRejected("DELETE FROM rule_set_versions WHERE id = $1", [SEEDED_RSV_ACTIVE_A]);
        await expectSqlRejected("UPDATE calendar_rules SET value = '999' WHERE rule_set_version_id = $1", [SEEDED_RSV_ACTIVE_A]);
        await expectSqlRejected("DELETE FROM calendar_rules WHERE rule_set_version_id = $1", [SEEDED_RSV_ACTIVE_A]);
        await expectSqlRejected(
          "INSERT INTO calendar_rules (id, rule_set_version_id, parameter_key, value, unit) VALUES ($1, $2, 'EK1-99', '1', 'day')",
          [randomUUID(), SEEDED_RSV_ACTIVE_A],
        );
        await expectSqlRejected("TRUNCATE knowledge_versions");
        await expectSqlRejected("TRUNCATE rule_set_versions");
      } finally {
        await client.query("ROLLBACK");
      }
    } finally {
      client.release();
      await harness.close();
    }
  });

  it("Kabul D, E, F: validates 422/415/409 rules, concurrent rule activation, session invalidation, audit atomicity, and CSRF/Origin checks", async () => {
    const harness = createTestHarness();
    try {
      const admin = await login(harness.app, "demo-admin");
      const commissionA = await login(harness.app, "commission-a");

      const countAudits = async () => {
        const res = await harness.database.pool.query<{ count: number }>("SELECT count(*)::int AS count FROM audit_events");
        return res.rows[0]?.count ?? 0;
      };

      const auditsBeforeFailures = await countAudits();

      // 422 SR-05: isInstitutionVerified: true rejected on knowledge doc & rule profile
      expect((await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          docType: "guideline",
          title: "Onaylı İddia",
          effectiveFrom: "2026-09-01",
          sourceRef: "SR05",
          isInstitutionVerified: true,
          sections: [{ pageOrSectionRef: "1", contentText: "Metin" }],
        },
      })).statusCode).toBe(422);

      expect((await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/rule-profiles",
        headers: authHeaders(admin, true, randomUUID()),
        payload: {
          policyVersionId: POLICY_A,
          departmentId: DEPT_A,
          termId: TERM_1,
          internshipType: "zorunlu_yaz",
          acceptedDocumentTypes: ["pdf"],
          calendarRules: [],
          sourceRef: "SR05",
          isInstitutionVerified: true,
        },
      })).statusCode).toBe(422);

      // 415 file field rejected
      expect((await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          docType: "guideline",
          title: "Dosyalı Deneme",
          effectiveFrom: "2026-09-01",
          sourceRef: "FILE-1",
          sections: [{ pageOrSectionRef: "1", contentText: "Metin" }],
          file: "binary-placeholder",
        },
      })).statusCode).toBe(415);

      // Multipart upload stays closed in this API fixture because no explicit scanner/storage adapter is configured.
      expect((await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: { ...authHeaders(admin), "content-type": "multipart/form-data; boundary=---test" },
        payload: "-----test--",
      })).statusCode).toBe(503);

      // 422 GR-020 external AI transfer & unknown setting key
      expect((await harness.app.inject({
        method: "PATCH",
        url: "/api/v1/admin/settings/ai.external_data_transfer_enabled",
        headers: authHeaders(admin),
        payload: { valueJson: true, expectedVersion: 1 },
      })).statusCode).toBe(422);

      expect((await harness.app.inject({
        method: "PATCH",
        url: "/api/v1/admin/settings/openai_secret_key",
        headers: authHeaders(admin),
        payload: { valueJson: "sk-nope", expectedVersion: 0 },
      })).statusCode).toBe(422);

      // 422 SR-13 PII scrub required for publishing FAQ correction
      expect((await harness.app.inject({
        method: "POST",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(commissionA),
        payload: {
          departmentId: DEPT_A,
          questionNormalized: "PII testi sorusu",
          correctedAnswer: "PII testi cevabı",
          piiScrubbed: false,
          publish: true,
        },
      })).statusCode).toBe(422);

      // 422 non-synthetic user & self-admin removal
      expect((await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/users",
        headers: authHeaders(admin),
        payload: { displayName: "Gerçek", accountHandle: "real-one", roles: ["student"], assignedDepartmentIds: [DEPT_A], isSynthetic: false },
      })).statusCode).toBe(422);

      expect((await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/admin/users/${admin.user.id}/roles`,
        headers: authHeaders(admin),
        payload: { roles: ["commission"], assignedDepartmentIds: [DEPT_A], active: true, expectedVersion: 1 },
      })).statusCode).toBe(422);

      // Kabul F: Missing CSRF header and foreign Origin rejected with 403
      expect((await harness.app.inject({
        method: "PATCH",
        url: "/api/v1/admin/settings/knowledge.default_page_size",
        headers: authHeaders(admin, false),
        payload: { valueJson: 30, expectedVersion: 1 },
      })).statusCode).toBe(403);

      expect((await harness.app.inject({
        method: "PATCH",
        url: "/api/v1/admin/settings/knowledge.default_page_size",
        headers: { cookie: admin.cookie, "x-csrf-token": admin.csrfToken, origin: "https://evil.example" },
        payload: { valueJson: 30, expectedVersion: 1 },
      })).statusCode).toBe(403);

      // Failed mutations MUST NOT create any audit events (Kabul E)
      expect(await countAudits()).toBe(auditsBeforeFailures);

      // Concurrent rule profile activation: create 2 drafts for same scope, activate concurrently -> one 200, one 409!
      const uniqueType = `yaz_${randomUUID().slice(0, 6)}`;
      const draft1 = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/rule-profiles",
        headers: authHeaders(admin, true, randomUUID()),
        payload: {
          policyVersionId: POLICY_A,
          departmentId: DEPT_A,
          termId: TERM_1,
          internshipType: uniqueType,
          acceptedDocumentTypes: ["pdf", "docx"],
          calendarRules: [
            { parameterKey: "EK1-26", value: "20", unit: "business_day" },
            { parameterKey: "EK1-21", value: "20", unit: "unconfirmed_day" },
          ],
          sourceRef: "CONC-1",
        },
      });
      expect(draft1.statusCode).toBe(201);
      expect(draft1.json().status).toBe("draft");
      expect(draft1.json().version).toBe(1);
      expect(draft1.json().revision).toBe(1);

      const draft2 = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/rule-profiles",
        headers: authHeaders(admin, true, randomUUID()),
        payload: {
          policyVersionId: POLICY_A,
          departmentId: DEPT_A,
          termId: TERM_1,
          internshipType: uniqueType,
          acceptedDocumentTypes: ["pdf", "xlsx"],
          calendarRules: [{ parameterKey: "EK1-26", value: "20", unit: "business_day" }],
          sourceRef: "CONC-2",
        },
      });
      expect(draft2.statusCode).toBe(201);
      expect(draft2.json().version).toBe(2);

      // Activate draft1 first so there is an existing active profile
      const act1 = await harness.app.inject({
        method: "POST",
        url: `/api/v1/admin/rule-profiles/${draft1.json().ruleSetVersionId}/activate`,
        headers: authHeaders(admin, true, randomUUID()),
        payload: { expectedVersion: 1 },
      });
      expect(act1.statusCode).toBe(200);
      expect(act1.json().status).toBe("active");
      expect(act1.json().revision).toBe(2);

      // Create draft3 and fire two concurrent activations on draft2 (with distinct keys!)
      const draft3 = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/rule-profiles",
        headers: authHeaders(admin, true, randomUUID()),
        payload: {
          policyVersionId: POLICY_A,
          departmentId: DEPT_A,
          termId: TERM_1,
          internshipType: uniqueType,
          acceptedDocumentTypes: ["pdf"],
          calendarRules: [],
          sourceRef: "CONC-3",
        },
      });
      expect(draft3.statusCode).toBe(201);

      const [resA, resB] = await Promise.all([
        harness.app.inject({
          method: "POST",
          url: `/api/v1/admin/rule-profiles/${draft2.json().ruleSetVersionId}/activate`,
          headers: authHeaders(admin, true, randomUUID()),
          payload: { expectedVersion: 1 },
        }),
        harness.app.inject({
          method: "POST",
          url: `/api/v1/admin/rule-profiles/${draft2.json().ruleSetVersionId}/activate`,
          headers: authHeaders(admin, true, randomUUID()),
          payload: { expectedVersion: 1 },
        }),
      ]);
      expect([resA.statusCode, resB.statusCode].sort()).toEqual([200, 409]);
      const winner = resA.statusCode === 200 ? resA.json() : resB.json();
      expect(winner.previousActiveRuleSetVersionId).toBe(draft1.json().ruleSetVersionId);

      // Stale expectedVersion on draft3 -> 409
      expect((await harness.app.inject({
        method: "POST",
        url: `/api/v1/admin/rule-profiles/${draft3.json().ruleSetVersionId}/activate`,
        headers: authHeaders(admin, true, randomUUID()),
        payload: { expectedVersion: 99 },
      })).statusCode).toBe(409);

      // Session invalidation on role change and deactivation (real PostgreSQL!)
      const tempHandle = `temp-admin-${randomUUID().slice(0, 6)}`;
      const createdUser = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/users",
        headers: authHeaders(admin),
        payload: {
          displayName: "Geçici Yönetici",
          accountHandle: tempHandle,
          roles: ["admin"],
          assignedDepartmentIds: [],
          isSynthetic: true,
        },
      });
      expect(createdUser.statusCode).toBe(201);
      const tempUserId = createdUser.json().id as string;

      try {
        const tempSession = await login(harness.app, tempHandle);
        expect((await harness.app.inject({ method: "GET", url: "/api/v1/admin/users", headers: authHeaders(tempSession, false) })).statusCode).toBe(200);

        // Demote temp admin -> student; open session MUST stop working immediately!
        const demoted = await harness.app.inject({
          method: "PATCH",
          url: `/api/v1/admin/users/${tempUserId}/roles`,
          headers: authHeaders(admin),
          payload: { roles: ["student"], assignedDepartmentIds: [DEPT_A], active: true, expectedVersion: 1 },
        });
        expect(demoted.statusCode).toBe(200);
        expect(demoted.json().version).toBe(2);

        // Stale version update returns 409
        expect((await harness.app.inject({
          method: "PATCH",
          url: `/api/v1/admin/users/${tempUserId}/roles`,
          headers: authHeaders(admin),
          payload: { roles: ["student"], assignedDepartmentIds: [DEPT_A], active: true, expectedVersion: 1 },
        })).statusCode).toBe(409);

        // Old session cookie cannot access /admin/users or /auth/me anymore (401)!
        expect((await harness.app.inject({ method: "GET", url: "/api/v1/admin/users", headers: authHeaders(tempSession, false) })).statusCode).toBe(401);
        expect((await harness.app.inject({ method: "GET", url: "/api/v1/auth/me", headers: authHeaders(tempSession, false) })).statusCode).toBe(401);

        // Re-login gets student role -> 403 on /admin/users
        const reLogged = await login(harness.app, tempHandle);
        expect(reLogged.user.roles).toEqual(["student"]);
        expect((await harness.app.inject({ method: "GET", url: "/api/v1/admin/users", headers: authHeaders(reLogged, false) })).statusCode).toBe(403);

        // Deactivate user -> open session immediately fails with 401
        const deactivated = await harness.app.inject({
          method: "PATCH",
          url: `/api/v1/admin/users/${tempUserId}/roles`,
          headers: authHeaders(admin),
          payload: { roles: ["student"], assignedDepartmentIds: [DEPT_A], active: false, expectedVersion: 2 },
        });
        expect(deactivated.statusCode).toBe(200);
        expect((await harness.app.inject({ method: "GET", url: "/api/v1/auth/me", headers: authHeaders(reLogged, false) })).statusCode).toBe(401);
      } finally {
        // Ortak senaryo listesi testlerinin etkilenmemesi için geçici kullanıcıyı senaryo havuzundan çıkar.
        await harness.database.pool.query("DELETE FROM role_assignments WHERE user_id = $1", [tempUserId]);
        await harness.database.pool.query("UPDATE users SET active = false, is_synthetic = false WHERE id = $1", [tempUserId]);
      }

      // Calendar PUT validation (422), happy path (200), and stale expectedVersion (409)
      const adminCalBefore = await harness.app.inject({
        method: "GET",
        url: `/api/v1/admin/knowledge/calendar/${DEPT_B}/${TERM_1}`,
        headers: authHeaders(admin, false),
      });
      expect(adminCalBefore.statusCode).toBe(200);
      const calVersion = adminCalBefore.json().version as number;

      expect((await harness.app.inject({
        method: "PUT",
        url: `/api/v1/admin/knowledge/calendar/${DEPT_B}/${TERM_1}`,
        headers: authHeaders(admin),
        payload: {
          expectedVersion: calVersion,
          items: [{ eventType: "application_deadline", label: "Son gün", eventDate: null, isPublished: true }],
        },
      })).statusCode).toBe(422);

      const calUpdated = await harness.app.inject({
        method: "PUT",
        url: `/api/v1/admin/knowledge/calendar/${DEPT_B}/${TERM_1}`,
        headers: authHeaders(admin),
        payload: {
          expectedVersion: calVersion,
          items: [
            { eventType: "application_deadline", label: "Başvuru son günü", eventDate: "2027-05-28", isPublished: false, sourceRef: "Taslak" },
          ],
        },
      });
      expect(calUpdated.statusCode).toBe(200);
      expect(calUpdated.json().version).toBe(calVersion + 1);

      expect((await harness.app.inject({
        method: "PUT",
        url: `/api/v1/admin/knowledge/calendar/${DEPT_B}/${TERM_1}`,
        headers: authHeaders(admin),
        payload: { expectedVersion: calVersion, items: [] },
      })).statusCode).toBe(409);

      // Verify unpublished date set on DEPT_B is NOT leaked in public calendar
      const publicCalB = await harness.app.inject({
        method: "GET",
        url: `/api/v1/knowledge/calendar?departmentId=${DEPT_B}&termId=${TERM_1}`,
      });
      expect(publicCalB.statusCode).toBe(200);
      expect(publicCalB.body).not.toContain("2027-05-28");
      expect(publicCalB.json().items[0]).toMatchObject({ eventDate: null, isPublished: false });

      // Settings PATCH valid update + stale expectedVersion 409
      const settingsBefore = await harness.app.inject({ method: "GET", url: "/api/v1/admin/settings", headers: authHeaders(admin, false) });
      const pageSetting = (settingsBefore.json().items as Array<{ settingKey: string; version: number }>)
        .find((item) => item.settingKey === "knowledge.default_page_size");
      expect(pageSetting).toBeDefined();
      const settingPatched = await harness.app.inject({
        method: "PATCH",
        url: "/api/v1/admin/settings/knowledge.default_page_size",
        headers: authHeaders(admin),
        payload: { valueJson: 25, expectedVersion: pageSetting!.version },
      });
      expect(settingPatched.statusCode).toBe(200);
      expect(settingPatched.json().version).toBe(pageSetting!.version + 1);
      expect((await harness.app.inject({
        method: "PATCH",
        url: "/api/v1/admin/settings/knowledge.default_page_size",
        headers: authHeaders(admin),
        payload: { valueJson: 30, expectedVersion: pageSetting!.version },
      })).statusCode).toBe(409);

      // FAQ draft -> publish (422 without piiScrubbed, 200 with piiScrubbed, 409 on stale version) + PII-free audit
      const secretFaqText = "Kurgusal gizli olmayan ama denetime girmemeli cevap metni";
      const faqDraft = await harness.app.inject({
        method: "POST",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(commissionA),
        payload: {
          departmentId: DEPT_A,
          questionNormalized: "Denetim metin sızıntı testi sorusu?",
          correctedAnswer: secretFaqText,
          sourceKnowledgeVersionId: SEEDED_VER_PUBLISHED,
          piiScrubbed: false,
          publish: false,
        },
      });
      expect(faqDraft.statusCode).toBe(201);
      const faqId = faqDraft.json().id as string;

      expect((await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/knowledge/faq-corrections/${faqId}`,
        headers: authHeaders(commissionA),
        payload: { status: "published", expectedVersion: 1 },
      })).statusCode).toBe(422);

      const faqPublished = await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/knowledge/faq-corrections/${faqId}`,
        headers: authHeaders(commissionA),
        payload: { piiScrubbed: true, status: "published", expectedVersion: 1 },
      });
      expect(faqPublished.statusCode).toBe(200);
      expect(faqPublished.json().version).toBe(2);
      expect(faqPublished.json().retrievalIndexUpdated).toBe(true);

      expect((await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/knowledge/faq-corrections/${faqId}`,
        headers: authHeaders(commissionA),
        payload: { status: "archived", expectedVersion: 1 },
      })).statusCode).toBe(409);

      const auditRows = await harness.database.pool.query<{ action: string; metadata: Record<string, unknown> }>(
        "SELECT action, metadata FROM audit_events WHERE target_id = $1 ORDER BY created_at ASC",
        [faqId],
      );
      expect(auditRows.rows.map((r) => r.action)).toEqual(["faq_correction.created", "faq_correction.published"]);
      for (const row of auditRows.rows) {
        expect(JSON.stringify(row.metadata)).not.toContain(secretFaqText);
        expect(JSON.stringify(row.metadata)).not.toContain("Denetim metin");
      }

      // Audit events endpoint returns clean paginated list
      const auditApi = await harness.app.inject({
        method: "GET",
        url: "/api/v1/admin/audit-events?limit=5",
        headers: authHeaders(admin, false),
      });
      expect(auditApi.statusCode).toBe(200);
      expect(auditApi.json().items.length).toBeGreaterThan(0);
    } finally {
      await harness.close();
    }
  });

  it("Fix 1: blocks draft -> archived transition with 409 INVALID_STATE_TRANSITION in API and DB trigger so draft text never leaks", async () => {
    const harness = createTestHarness();
    const client = await harness.database.pool.connect();
    try {
      const admin = await login(harness.app, "demo-admin");
      const created = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          docType: "guideline",
          title: "Fix1 Taslak Sızıntı Testi",
          departmentId: DEPT_A,
          termId: TERM_1,
          effectiveFrom: "2026-09-01",
          sourceRef: "FIX1-DRAFT",
          status: "draft",
          sections: [{ pageOrSectionRef: "Taslak", contentText: "Bu taslak metni asla görünmemelidir." }],
        },
      });
      expect(created.statusCode).toBe(201);
      const docId = created.json().knowledgeDocId as string;
      const versionId = created.json().versionId as string;

      expect((await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents/${docId}` })).statusCode).toBe(404);

      const archiveAttempt = await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/admin/knowledge/documents/${docId}/versions/${versionId}`,
        headers: authHeaders(admin),
        payload: { status: "archived", expectedVersion: 1 },
      });
      expect(archiveAttempt.statusCode).toBe(409);
      expect(archiveAttempt.json().error.code).toBe("INVALID_STATE_TRANSITION");

      // Public endpoint must STILL return 404 and never leak draft text
      const publicAfter = await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents/${docId}` });
      expect(publicAfter.statusCode).toBe(404);
      expect(publicAfter.body).not.toContain("Bu taslak metni asla görünmemelidir.");

      // DB trigger must also block direct SQL draft -> archived
      await client.query("BEGIN");
      try {
        await expect(
          client.query("UPDATE knowledge_versions SET status = 'archived' WHERE id = $1", [versionId]),
        ).rejects.toThrow();
      } finally {
        await client.query("ROLLBACK");
      }
    } finally {
      client.release();
      await harness.close();
    }
  });

  it("Fix 2: hides future-effective versions on public endpoints regardless of status (including archived)", async () => {
    const harness = createTestHarness(new Date("2026-12-23T10:00:00.000Z"));
    try {
      const admin = await login(harness.app, "demo-admin");

      // Future-only document: published with future effectiveFrom, then archived before effective date
      const futureOnly = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          docType: "announcement",
          title: "Fix2 Gelecek Arşiv Duyurusu",
          departmentId: DEPT_A,
          termId: TERM_1,
          effectiveFrom: "2027-02-01",
          sourceRef: "FIX2-FUTURE",
          status: "published",
          sections: [{ pageOrSectionRef: "Bölüm", contentText: "Gelecek tarihli gizli metin." }],
        },
      });
      expect(futureOnly.statusCode).toBe(201);
      const futureDocId = futureOnly.json().knowledgeDocId as string;
      const futureVerId = futureOnly.json().versionId as string;

      const archived = await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/admin/knowledge/documents/${futureDocId}/versions/${futureVerId}`,
        headers: authHeaders(admin),
        payload: { status: "archived", expectedVersion: 1 },
      });
      expect(archived.statusCode).toBe(200);

      const publicRes = await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents/${futureDocId}` });
      expect(publicRes.statusCode).toBe(404);
      expect(publicRes.body).not.toContain("Gelecek tarihli gizli metin.");

      // Document with effective v1 + future archived v2: public detail must only include v1
      const multiV1 = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          docType: "guideline",
          title: "Fix2 Çok Sürümlü Belge",
          departmentId: DEPT_A,
          termId: TERM_1,
          effectiveFrom: "2026-09-01",
          sourceRef: "FIX2-V1",
          status: "published",
          sections: [{ pageOrSectionRef: "Madde 1", contentText: "Güncel metin." }],
        },
      });
      expect(multiV1.statusCode).toBe(201);
      const multiDocId = multiV1.json().knowledgeDocId as string;
      const multiV1Id = multiV1.json().versionId as string;

      const multiV2 = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          knowledgeDocId: multiDocId,
          effectiveFrom: "2027-03-01",
          sourceRef: "FIX2-V2-FUTURE",
          status: "published",
          sections: [{ pageOrSectionRef: "Madde 1", contentText: "Gelecek v2 gizli metin." }],
        },
      });
      expect(multiV2.statusCode).toBe(201);
      const multiV2Id = multiV2.json().versionId as string;

      expect((await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/admin/knowledge/documents/${multiDocId}/versions/${multiV2Id}`,
        headers: authHeaders(admin),
        payload: { status: "archived", expectedVersion: 1 },
      })).statusCode).toBe(200);

      const multiDetail = await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents/${multiDocId}` });
      expect(multiDetail.statusCode).toBe(200);
      expect((multiDetail.json().versions as Array<{ versionId: string }>).map((v) => v.versionId)).toEqual([multiV1Id]);
      expect(multiDetail.body).not.toContain("Gelecek v2 gizli metin.");
    } finally {
      await harness.close();
    }
  });

  it("Fix 3: cursor pagination never skips or duplicates same-millisecond / microsecond records across faq-corrections, audit-events, and knowledge documents", async () => {
    const harness = createTestHarness();
    try {
      const admin = await login(harness.app, "demo-admin");

      // 3a. Walk seeded faq-corrections with limit=1 (all 3 seeded rows share the exact same PostgreSQL microsecond timestamp)
      const faqSeen: string[] = [];
      let faqCursor: string | null = null;
      for (let guard = 0; guard < 20; guard += 1) {
        const url = faqCursor === null
          ? "/api/v1/knowledge/faq-corrections?limit=1"
          : `/api/v1/knowledge/faq-corrections?limit=1&cursor=${encodeURIComponent(faqCursor)}`;
        const res = await harness.app.inject({ method: "GET", url, headers: authHeaders(admin, false) });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { items: Array<{ id: string }>; nextCursor: string | null; hasMore: boolean };
        for (const item of body.items) faqSeen.push(item.id);
        if (!body.hasMore) break;
        faqCursor = body.nextCursor;
      }
      expect(new Set(faqSeen).size).toBe(faqSeen.length);
      expect(faqSeen).toEqual(expect.arrayContaining([SEEDED_FAQ_A_1, SEEDED_FAQ_A_2, SEEDED_FAQ_B]));

      // 3b. Same-millisecond, different-microsecond faq_corrections
      const microFaqIds = [randomUUID(), randomUUID(), randomUUID()];
      await harness.database.pool.query(
        `INSERT INTO faq_corrections (id, department_id, question_normalized, corrected_answer, pii_scrubbed, status, version, created_at, updated_at)
         VALUES
           ($1, $4, 'Mikro S1', 'Mikro C1', false, 'draft', 1, '2026-12-23T08:00:00.123100Z', '2026-12-23T08:00:00.123100Z'),
           ($2, $4, 'Mikro S2', 'Mikro C2', false, 'draft', 1, '2026-12-23T08:00:00.123500Z', '2026-12-23T08:00:00.123500Z'),
           ($3, $4, 'Mikro S3', 'Mikro C3', false, 'draft', 1, '2026-12-23T08:00:00.123900Z', '2026-12-23T08:00:00.123900Z')`,
        [microFaqIds[0], microFaqIds[1], microFaqIds[2], DEPT_A],
      );
      const microFaqSeen: string[] = [];
      let mfCursor: string | null = null;
      for (let guard = 0; guard < 30; guard += 1) {
        const url = mfCursor === null
          ? "/api/v1/knowledge/faq-corrections?limit=1"
          : `/api/v1/knowledge/faq-corrections?limit=1&cursor=${encodeURIComponent(mfCursor)}`;
        const res = await harness.app.inject({ method: "GET", url, headers: authHeaders(admin, false) });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { items: Array<{ id: string }>; nextCursor: string | null; hasMore: boolean };
        for (const item of body.items) microFaqSeen.push(item.id);
        if (!body.hasMore) break;
        mfCursor = body.nextCursor;
      }
      expect(new Set(microFaqSeen).size).toBe(microFaqSeen.length);
      for (const id of microFaqIds) expect(microFaqSeen).toContain(id);

      // 3c. Same-millisecond, different-microsecond audit_events
      const uniqueAuditAction = `pagination.micro_${randomUUID().slice(0, 6)}`;
      const auditIds = [randomUUID(), randomUUID(), randomUUID()];
      await harness.database.pool.query(
        `INSERT INTO audit_events (id, actor_user_id, actor_role, action, target_type, target_id, department_id, request_id, metadata, created_at)
         VALUES
           ($1, $4, 'admin', $5, 'system_setting', 'k1', NULL, 'req-m1', '{}'::jsonb, '2026-12-23T08:05:00.456100Z'),
           ($2, $4, 'admin', $5, 'system_setting', 'k2', NULL, 'req-m2', '{}'::jsonb, '2026-12-23T08:05:00.456500Z'),
           ($3, $4, 'admin', $5, 'system_setting', 'k3', NULL, 'req-m3', '{}'::jsonb, '2026-12-23T08:05:00.456900Z')`,
        [auditIds[0], auditIds[1], auditIds[2], admin.user.id, uniqueAuditAction],
      );
      const auditSeen: string[] = [];
      let auditCursor: string | null = null;
      for (let guard = 0; guard < 10; guard += 1) {
        const url = auditCursor === null
          ? `/api/v1/admin/audit-events?action=${encodeURIComponent(uniqueAuditAction)}&limit=1`
          : `/api/v1/admin/audit-events?action=${encodeURIComponent(uniqueAuditAction)}&limit=1&cursor=${encodeURIComponent(auditCursor)}`;
        const res = await harness.app.inject({ method: "GET", url, headers: authHeaders(admin, false) });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { items: Array<{ id: string }>; nextCursor: string | null; hasMore: boolean };
        for (const item of body.items) auditSeen.push(item.id);
        if (!body.hasMore) break;
        auditCursor = body.nextCursor;
      }
      expect(auditSeen).toEqual([auditIds[2], auditIds[1], auditIds[0]]);

      // 3d. Same-millisecond, different-microsecond knowledge_documents (both public & admin lists)
      // Deliberately choose UUIDs so microsecond order opposes UUID order!
      const uniqueDocType = `micro_${randomUUID().slice(0, 6)}`;
      const sortedDocIds = [randomUUID(), randomUUID(), randomUUID()].sort();
      const docLowId = sortedDocIds[0]!;
      const docMidId = sortedDocIds[1]!;
      const docHighId = sortedDocIds[2]!;
      const instId = "00000000-0000-4000-8000-000000000601";
      await harness.database.pool.query(
        `INSERT INTO knowledge_documents (id, institution_id, department_id, term_id, doc_type, title, created_at)
         VALUES
           ($1, $4, $5, $6, $7, 'Mikro Doc 1', '2026-12-23T08:10:00.789900Z'),
           ($2, $4, $5, $6, $7, 'Mikro Doc 2', '2026-12-23T08:10:00.789500Z'),
           ($3, $4, $5, $6, $7, 'Mikro Doc 3', '2026-12-23T08:10:00.789100Z')`,
        [docLowId, docMidId, docHighId, instId, DEPT_A, TERM_1, uniqueDocType],
      );
      for (const [idx, dId] of [docLowId, docMidId, docHighId].entries()) {
        const vId = randomUUID();
        await harness.database.pool.query(
          `INSERT INTO knowledge_versions (id, knowledge_document_id, version, status, effective_from, source_ref)
           VALUES ($1, $2, (SELECT COALESCE(MAX(version), 0) + 1 FROM knowledge_versions WHERE knowledge_document_id = $2), 'published', '2026-09-01', $3)`,
          [vId, dId, `MICRO-DOC-${idx}`],
        );
      }

      const publicDocsSeen: string[] = [];
      let pubCursor: string | null = null;
      for (let guard = 0; guard < 10; guard += 1) {
        const url = pubCursor === null
          ? `/api/v1/knowledge/documents?docType=${encodeURIComponent(uniqueDocType)}&limit=1`
          : `/api/v1/knowledge/documents?docType=${encodeURIComponent(uniqueDocType)}&limit=1&cursor=${encodeURIComponent(pubCursor)}`;
        const res = await harness.app.inject({ method: "GET", url });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { items: Array<{ id: string }>; nextCursor: string | null; hasMore: boolean };
        for (const item of body.items) publicDocsSeen.push(item.id);
        if (!body.hasMore) break;
        pubCursor = body.nextCursor;
      }
      expect(publicDocsSeen).toEqual([docLowId, docMidId, docHighId]);

      const adminDocsSeen: string[] = [];
      let admCursor: string | null = null;
      for (let guard = 0; guard < 10; guard += 1) {
        const url = admCursor === null
          ? `/api/v1/admin/knowledge/documents?docType=${encodeURIComponent(uniqueDocType)}&limit=1`
          : `/api/v1/admin/knowledge/documents?docType=${encodeURIComponent(uniqueDocType)}&limit=1&cursor=${encodeURIComponent(admCursor)}`;
        const res = await harness.app.inject({ method: "GET", url, headers: authHeaders(admin, false) });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { items: Array<{ id: string }>; nextCursor: string | null; hasMore: boolean };
        for (const item of body.items) adminDocsSeen.push(item.id);
        if (!body.hasMore) break;
        admCursor = body.nextCursor;
      }
      expect(adminDocsSeen).toEqual([docLowId, docMidId, docHighId]);
    } finally {
      await harness.close();
    }
  });

  it("Fix 4: returns 400 (never 500) for malformed cursors with invalid date or UUID across all cursor-paginated lists", async () => {
    const harness = createTestHarness();
    try {
      const admin = await login(harness.app, "demo-admin");
      const encode = (obj: unknown) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
      const validUuid = "00000000-0000-4000-8000-000000000801";

      const badTimestampCursors = [
        "not-valid-base64-json!!!",
        encode({}),
        encode({ createdAt: "not-a-date", id: validUuid }),
        encode({ createdAt: "2026-02-30T00:00:00.000000Z", id: validUuid }),
        encode({ createdAt: "2026-12-23T09:00:00.000000Z", id: "not-a-uuid" }),
      ];

      const badFaqCursors = [
        "not-valid-base64-json!!!",
        encode({}),
        encode({ updatedAt: "not-a-date", id: validUuid }),
        encode({ updatedAt: "2026-02-30T00:00:00.000000Z", id: validUuid }),
        encode({ updatedAt: "2026-12-23T09:00:00.000000Z", id: "not-a-uuid" }),
      ];

      const badUserCursors = [
        "not-valid-base64-json!!!",
        encode({}),
        encode({ accountHandle: "", id: validUuid }),
        encode({ accountHandle: "demo-admin", id: "not-a-uuid" }),
      ];

      for (const cursor of badTimestampCursors) {
        const pubRes = await harness.app.inject({ method: "GET", url: `/api/v1/knowledge/documents?cursor=${encodeURIComponent(cursor)}` });
        expect(pubRes.statusCode).toBe(400);

        const admRes = await harness.app.inject({
          method: "GET",
          url: `/api/v1/admin/knowledge/documents?cursor=${encodeURIComponent(cursor)}`,
          headers: authHeaders(admin, false),
        });
        expect(admRes.statusCode).toBe(400);

        const auditRes = await harness.app.inject({
          method: "GET",
          url: `/api/v1/admin/audit-events?cursor=${encodeURIComponent(cursor)}`,
          headers: authHeaders(admin, false),
        });
        expect(auditRes.statusCode).toBe(400);
      }

      for (const cursor of badFaqCursors) {
        const faqRes = await harness.app.inject({
          method: "GET",
          url: `/api/v1/knowledge/faq-corrections?cursor=${encodeURIComponent(cursor)}`,
          headers: authHeaders(admin, false),
        });
        expect(faqRes.statusCode).toBe(400);
      }

      for (const cursor of badUserCursors) {
        const userRes = await harness.app.inject({
          method: "GET",
          url: `/api/v1/admin/users?cursor=${encodeURIComponent(cursor)}`,
          headers: authHeaders(admin, false),
        });
        expect(userRes.statusCode).toBe(400);
      }
    } finally {
      await harness.close();
    }
  });

  it("Fix 5: requires piiScrubbed re-confirmation when editing published/publishing FAQ answer and clears old approval when editing draft text", async () => {
    const harness = createTestHarness();
    try {
      const commissionA = await login(harness.app, "commission-a");

      // Create published FAQ correction
      const published = await harness.app.inject({
        method: "POST",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(commissionA),
        payload: {
          departmentId: DEPT_A,
          questionNormalized: "Fix5 yayımlı soru?",
          correctedAnswer: "İlk temiz yanıt.",
          piiScrubbed: true,
          publish: true,
        },
      });
      expect(published.statusCode).toBe(201);
      const pubId = published.json().id as string;

      // Editing text on published FAQ without piiScrubbed: true MUST fail with 422 PII_SCRUB_REQUIRED
      const editNoPii = await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/knowledge/faq-corrections/${pubId}`,
        headers: authHeaders(commissionA),
        payload: { correctedAnswer: "Yeni onaylanmamış yanıt.", expectedVersion: 1 },
      });
      expect(editNoPii.statusCode).toBe(422);
      expect(editNoPii.json().error.code).toBe("PII_SCRUB_REQUIRED");

      // Editing text with piiScrubbed: true succeeds
      const editWithPii = await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/knowledge/faq-corrections/${pubId}`,
        headers: authHeaders(commissionA),
        payload: { correctedAnswer: "Yeniden onaylanmış yanıt.", piiScrubbed: true, expectedVersion: 1 },
      });
      expect(editWithPii.statusCode).toBe(200);
      expect(editWithPii.json().correctedAnswer).toBe("Yeniden onaylanmış yanıt.");
      expect(editWithPii.json().piiScrubbed).toBe(true);

      // Create draft FAQ with piiScrubbed: true
      const draft = await harness.app.inject({
        method: "POST",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(commissionA),
        payload: {
          departmentId: DEPT_A,
          questionNormalized: "Fix5 taslak soru?",
          correctedAnswer: "Taslak ilk yanıt.",
          piiScrubbed: true,
          publish: false,
        },
      });
      expect(draft.statusCode).toBe(201);
      const draftId = draft.json().id as string;

      // Editing draft text + publishing in same request without piiScrubbed: true -> 422 PII_SCRUB_REQUIRED
      const draftEditPublishNoPii = await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/knowledge/faq-corrections/${draftId}`,
        headers: authHeaders(commissionA),
        payload: { correctedAnswer: "Taslak değişti ama onaylanmadı.", status: "published", expectedVersion: 1 },
      });
      expect(draftEditPublishNoPii.statusCode).toBe(422);
      expect(draftEditPublishNoPii.json().error.code).toBe("PII_SCRUB_REQUIRED");

      // Editing draft text (staying draft) drops old piiScrubbed approval
      const draftEdit = await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/knowledge/faq-corrections/${draftId}`,
        headers: authHeaders(commissionA),
        payload: { correctedAnswer: "Taslak güncellenmiş yanıt.", expectedVersion: 1 },
      });
      expect(draftEdit.statusCode).toBe(200);
      expect(draftEdit.json().piiScrubbed).toBe(false);

      // Now publishing without re-confirming piiScrubbed -> 422 PII_SCRUB_REQUIRED
      const publishAfterDrop = await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/knowledge/faq-corrections/${draftId}`,
        headers: authHeaders(commissionA),
        payload: { status: "published", expectedVersion: 2 },
      });
      expect(publishAfterDrop.statusCode).toBe(422);
      expect(publishAfterDrop.json().error.code).toBe("PII_SCRUB_REQUIRED");
    } finally {
      await harness.close();
    }
  });

  it("Fix 6: rejects rule profile when policyVersionId, departmentId, termId, or baseRuleSetVersionId do not share scope (422)", async () => {
    const harness = createTestHarness();
    try {
      const admin = await login(harness.app, "demo-admin");

      // Dept A with Dept B's policyVersionId -> 422
      const crossPolicy = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/rule-profiles",
        headers: authHeaders(admin, true, randomUUID()),
        payload: {
          policyVersionId: POLICY_B,
          departmentId: DEPT_A,
          termId: TERM_1,
          internshipType: "zorunlu_yaz",
          acceptedDocumentTypes: ["pdf"],
          calendarRules: [],
          sourceRef: "CROSS-POLICY",
        },
      });
      expect(crossPolicy.statusCode).toBe(422);

      // Dept A with Dept B's baseRuleSetVersionId -> 422
      const crossBase = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/rule-profiles",
        headers: authHeaders(admin, true, randomUUID()),
        payload: {
          baseRuleSetVersionId: SEEDED_RSV_ACTIVE_B,
          policyVersionId: POLICY_A,
          departmentId: DEPT_A,
          termId: TERM_1,
          internshipType: "zorunlu_yaz",
          acceptedDocumentTypes: ["pdf"],
          calendarRules: [],
          sourceRef: "CROSS-BASE",
        },
      });
      expect(crossBase.statusCode).toBe(422);

      // Term outside institution / outside policyVersion window -> 422
      const otherInstId = randomUUID();
      const otherTermId = randomUUID();
      await harness.database.pool.query(
        "INSERT INTO institutions (id, code, name) VALUES ($1, $2, 'Başka Kurum')",
        [otherInstId, `OTHER-${otherInstId.slice(0, 6)}`],
      );
      await harness.database.pool.query(
        "INSERT INTO academic_terms (id, institution_id, code, name, starts_at, ends_at, active) VALUES ($1, $2, $3, 'Başka Dönem', '2026-09-01', '2027-08-31', false)",
        [otherTermId, otherInstId, `T-${otherTermId.slice(0, 6)}`],
      );
      try {
        const crossTerm = await harness.app.inject({
          method: "POST",
          url: "/api/v1/admin/rule-profiles",
          headers: authHeaders(admin, true, randomUUID()),
          payload: {
            policyVersionId: POLICY_A,
            departmentId: DEPT_A,
            termId: otherTermId,
            internshipType: "zorunlu_yaz",
            acceptedDocumentTypes: ["pdf"],
            calendarRules: [],
            sourceRef: "CROSS-TERM",
          },
        });
        expect(crossTerm.statusCode).toBe(422);
      } finally {
        await harness.database.pool.query("DELETE FROM academic_terms WHERE id = $1", [otherTermId]);
        await harness.database.pool.query("DELETE FROM institutions WHERE id = $1", [otherInstId]);
      }

      // Valid same-scope creation with Dept A's baseRuleSetVersionId succeeds (201)
      const valid = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/rule-profiles",
        headers: authHeaders(admin, true, randomUUID()),
        payload: {
          baseRuleSetVersionId: SEEDED_RSV_ACTIVE_A,
          policyVersionId: POLICY_A,
          departmentId: DEPT_A,
          termId: TERM_1,
          internshipType: `fix6_${randomUUID().slice(0, 6)}`,
          acceptedDocumentTypes: ["pdf"],
          calendarRules: [],
          sourceRef: "VALID-SCOPE",
        },
      });
      expect(valid.statusCode).toBe(201);
    } finally {
      await harness.close();
    }
  });

  it("Fix 7: requires FAQ correction sourceKnowledgeVersionId to be published and belong to same department or institution-wide (422 without leaking existence)", async () => {
    const harness = createTestHarness();
    try {
      const admin = await login(harness.app, "demo-admin");
      const commissionA = await login(harness.app, "commission-a");

      // Create Dept B published version, Dept A draft version, and institution-wide published version
      const deptBPub = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          docType: "guideline",
          title: "Fix7 Bölüm B Yönergesi",
          departmentId: DEPT_B,
          termId: TERM_1,
          effectiveFrom: "2026-09-01",
          sourceRef: "FIX7-B",
          status: "published",
          sections: [{ pageOrSectionRef: "B1", contentText: "Bölüm B içeriği." }],
        },
      });
      expect(deptBPub.statusCode).toBe(201);
      const deptBVerId = deptBPub.json().versionId as string;

      const deptADraft = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          docType: "guideline",
          title: "Fix7 Bölüm A Taslak",
          departmentId: DEPT_A,
          termId: TERM_1,
          effectiveFrom: "2026-09-01",
          sourceRef: "FIX7-A-DRAFT",
          status: "draft",
          sections: [{ pageOrSectionRef: "A1", contentText: "Bölüm A taslağı." }],
        },
      });
      expect(deptADraft.statusCode).toBe(201);
      const deptADraftVerId = deptADraft.json().versionId as string;

      const instPub = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin),
        payload: {
          docType: "guideline",
          title: "Fix7 Kurum Geneli Yönerge",
          departmentId: null,
          termId: TERM_1,
          effectiveFrom: "2026-09-01",
          sourceRef: "FIX7-INST",
          status: "published",
          sections: [{ pageOrSectionRef: "K1", contentText: "Kurum geneli içeriği." }],
        },
      });
      expect(instPub.statusCode).toBe(201);
      const instVerId = instPub.json().versionId as string;

      // 1. Linking Dept B's published version to Dept A FAQ -> 422
      const linkForeignDept = await harness.app.inject({
        method: "POST",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(commissionA),
        payload: {
          departmentId: DEPT_A,
          questionNormalized: "Yabancı kaynak testi?",
          correctedAnswer: "Cevap",
          sourceKnowledgeVersionId: deptBVerId,
          piiScrubbed: true,
        },
      });
      expect(linkForeignDept.statusCode).toBe(422);

      // 2. Linking non-existent UUID -> 422 with IDENTICAL error code and message (no existence oracle!)
      const linkMissing = await harness.app.inject({
        method: "POST",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(commissionA),
        payload: {
          departmentId: DEPT_A,
          questionNormalized: "Olmayan kaynak testi?",
          correctedAnswer: "Cevap",
          sourceKnowledgeVersionId: randomUUID(),
          piiScrubbed: true,
        },
      });
      expect(linkMissing.statusCode).toBe(422);
      expect(linkForeignDept.json().error.code).toBe(linkMissing.json().error.code);
      expect(linkForeignDept.json().error.message).toBe(linkMissing.json().error.message);

      // 3. Linking Dept A draft version -> 422
      const linkDraft = await harness.app.inject({
        method: "POST",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(commissionA),
        payload: {
          departmentId: DEPT_A,
          questionNormalized: "Taslak kaynak testi?",
          correctedAnswer: "Cevap",
          sourceKnowledgeVersionId: deptADraftVerId,
          piiScrubbed: true,
        },
      });
      expect(linkDraft.statusCode).toBe(422);

      // 4. Linking Dept A archived version -> 422
      const linkArchived = await harness.app.inject({
        method: "POST",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(commissionA),
        payload: {
          departmentId: DEPT_A,
          questionNormalized: "Arşiv kaynak testi?",
          correctedAnswer: "Cevap",
          sourceKnowledgeVersionId: SEEDED_VER_ARCHIVED,
          piiScrubbed: true,
        },
      });
      expect(linkArchived.statusCode).toBe(422);

      // 5. Linking institution-wide published version -> 201
      const linkInst = await harness.app.inject({
        method: "POST",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(commissionA),
        payload: {
          departmentId: DEPT_A,
          questionNormalized: "Kurum geneli kaynak testi?",
          correctedAnswer: "Cevap",
          sourceKnowledgeVersionId: instVerId,
          piiScrubbed: true,
        },
      });
      expect(linkInst.statusCode).toBe(201);
      const faqId = linkInst.json().id as string;

      // 6. PATCH with Dept B version -> 422 (same non-leaking error)
      const patchForeign = await harness.app.inject({
        method: "PATCH",
        url: `/api/v1/knowledge/faq-corrections/${faqId}`,
        headers: authHeaders(commissionA),
        payload: { sourceKnowledgeVersionId: deptBVerId, expectedVersion: 1 },
      });
      expect(patchForeign.statusCode).toBe(422);
      expect(patchForeign.json().error.code).toBe(linkMissing.json().error.code);
      expect(patchForeign.json().error.message).toBe(linkMissing.json().error.message);
    } finally {
      await harness.close();
    }
  });

  it("Fix 8: wires knowledge.default_page_size and calendar.unpublished_notice settings into live API responses", async () => {
    const harness = createTestHarness();
    try {
      const admin = await login(harness.app, "demo-admin");

      // Update knowledge.default_page_size to 2
      const patchSize = await harness.app.inject({
        method: "PATCH",
        url: "/api/v1/admin/settings/knowledge.default_page_size",
        headers: authHeaders(admin),
        payload: { valueJson: 2, expectedVersion: 1 },
      });
      expect(patchSize.statusCode).toBe(200);

      // Public documents without explicit limit now returns 2 items with hasMore: true (4 seeded docs)
      const pubPage1 = await harness.app.inject({ method: "GET", url: "/api/v1/knowledge/documents" });
      expect(pubPage1.statusCode).toBe(200);
      expect(pubPage1.json().items).toHaveLength(2);
      expect(pubPage1.json().hasMore).toBe(true);
      expect(pubPage1.json().nextCursor).toBeTruthy();

      // Admin documents without explicit limit also honors 2
      const admPage1 = await harness.app.inject({
        method: "GET",
        url: "/api/v1/admin/knowledge/documents",
        headers: authHeaders(admin, false),
      });
      expect(admPage1.statusCode).toBe(200);
      expect(admPage1.json().items).toHaveLength(2);
      expect(admPage1.json().hasMore).toBe(true);

      // FAQ corrections without explicit limit also honors 2 (3 seeded FAQs)
      const faqPage1 = await harness.app.inject({
        method: "GET",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(admin, false),
      });
      expect(faqPage1.statusCode).toBe(200);
      expect(faqPage1.json().items).toHaveLength(2);
      expect(faqPage1.json().hasMore).toBe(true);

      // Update calendar.unpublished_notice and verify public calendar returns it
      const customNotice = "Resmî bölüm duyurusu bekleniyor.";
      const patchNotice = await harness.app.inject({
        method: "PATCH",
        url: "/api/v1/admin/settings/calendar.unpublished_notice",
        headers: authHeaders(admin),
        payload: { valueJson: customNotice, expectedVersion: 1 },
      });
      expect(patchNotice.statusCode).toBe(200);

      const calRes = await harness.app.inject({
        method: "GET",
        url: `/api/v1/knowledge/calendar?departmentId=${DEPT_A}&termId=${TERM_1}`,
      });
      expect(calRes.statusCode).toBe(200);
      expect(calRes.json().unpublishedNotice).toBe(customNotice);
      expect(calRes.body).not.toContain("2027-06-21");

      // NUL byte rejection across knowledge/FAQ endpoints (body, query, params)
      const faqNul = await harness.app.inject({
        method: "POST",
        url: "/api/v1/knowledge/faq-corrections",
        headers: authHeaders(admin),
        payload: {
          departmentId: DEPT_A,
          questionNormalized: "Soru\u0000metni",
          correctedAnswer: "Düzeltilmiş cevap",
          piiScrubbed: false,
        },
      });
      expect(faqNul.statusCode).toBe(400);
      expect(faqNul.json().error.code).toBe("INVALID_INPUT");

      const queryNul = await harness.app.inject({
        method: "GET",
        url: "/api/v1/knowledge/documents?docType=guide%00line",
      });
      expect(queryNul.statusCode).toBe(400);
      expect(queryNul.json().error.code).toBe("INVALID_INPUT");

      const paramNul = await harness.app.inject({
        method: "GET",
        url: "/api/v1/knowledge/documents/00000000%00",
      });
      expect(paramNul.statusCode).toBe(400);
      expect(paramNul.json().error.code).toBe("INVALID_INPUT");
    } finally {
      await harness.close();
    }
  });

  it("enforces Idempotency-Key atomically on rule profile creation and activation (including concurrent create)", async () => {
    const harness = createTestHarness();
    try {
      const admin = await login(harness.app, "demo-admin");
      const uniqueType = `idem_${randomUUID().slice(0, 8)}`;
      const createPayload = {
        policyVersionId: POLICY_A,
        departmentId: DEPT_A,
        termId: TERM_1,
        internshipType: uniqueType,
        acceptedDocumentTypes: ["pdf", "docx"],
        calendarRules: [{ parameterKey: "EK1-26", value: "20", unit: "business_day" }],
        sourceRef: "IDEM-TEST",
      };

      // 1. Missing Idempotency-Key -> 400 IDEMPOTENCY_KEY_REQUIRED
      const missingKey = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/rule-profiles",
        headers: authHeaders(admin),
        payload: createPayload,
      });
      expect(missingKey.statusCode).toBe(400);
      expect(missingKey.json().error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");

      // 2. Concurrent create with same key -> single profile, single audit, one replayed
      const createKey = randomUUID();
      const [c1, c2] = await Promise.all([
        harness.app.inject({
          method: "POST",
          url: "/api/v1/admin/rule-profiles",
          headers: authHeaders(admin, true, createKey),
          payload: createPayload,
        }),
        harness.app.inject({
          method: "POST",
          url: "/api/v1/admin/rule-profiles",
          headers: authHeaders(admin, true, createKey),
          payload: createPayload,
        }),
      ]);
      expect(c1.statusCode).toBe(201);
      expect(c2.statusCode).toBe(201);
      const profileId = c1.json().ruleSetVersionId as string;
      expect(c2.json().ruleSetVersionId).toBe(profileId);
      expect([c1, c2].filter((r) => r.headers["idempotent-replayed"] === "true")).toHaveLength(1);

      const createdCount = await harness.database.pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM rule_set_versions WHERE internship_type = $1",
        [uniqueType],
      );
      expect(Number(createdCount.rows[0]?.count)).toBe(1);

      const createAuditCount = await harness.database.pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM audit_events WHERE target_id = $1 AND action = 'rule_profile.draft_created'",
        [profileId],
      );
      expect(Number(createAuditCount.rows[0]?.count)).toBe(1);

      // 3. Same key + different body -> 409 IDEMPOTENCY_KEY_REUSED
      const reusedCreate = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/rule-profiles",
        headers: authHeaders(admin, true, createKey),
        payload: { ...createPayload, sourceRef: "IDEM-DIFFERENT" },
      });
      expect(reusedCreate.statusCode).toBe(409);
      expect(reusedCreate.json().error.code).toBe("IDEMPOTENCY_KEY_REUSED");

      // 4. Failed create leaves no profile, no audit, no idempotency record
      const failedCreateKey = randomUUID();
      const failedCreate = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/rule-profiles",
        headers: authHeaders(admin, true, failedCreateKey),
        payload: { ...createPayload, policyVersionId: POLICY_B },
      });
      expect(failedCreate.statusCode).toBe(422);
      const failedIdemRows = await harness.database.pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM idempotency_records WHERE idempotency_key = $1",
        [failedCreateKey],
      );
      expect(Number(failedIdemRows.rows[0]?.count)).toBe(0);

      // 5. Missing Idempotency-Key on activate -> 400 IDEMPOTENCY_KEY_REQUIRED
      const missingActKey = await harness.app.inject({
        method: "POST",
        url: `/api/v1/admin/rule-profiles/${profileId}/activate`,
        headers: authHeaders(admin),
        payload: { expectedVersion: 1 },
      });
      expect(missingActKey.statusCode).toBe(400);
      expect(missingActKey.json().error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");

      // 6. Failed activate leaves no idempotency record or activation audit
      const failedActKey = randomUUID();
      const failedAct = await harness.app.inject({
        method: "POST",
        url: `/api/v1/admin/rule-profiles/${profileId}/activate`,
        headers: authHeaders(admin, true, failedActKey),
        payload: { expectedVersion: 99 },
      });
      expect(failedAct.statusCode).toBe(409);
      const failedActIdem = await harness.database.pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM idempotency_records WHERE idempotency_key = $1",
        [failedActKey],
      );
      expect(Number(failedActIdem.rows[0]?.count)).toBe(0);

      // 7. Activate with key -> 200, replay -> 200 + Idempotent-Replayed, different body -> 409
      const actKey = randomUUID();
      const actFirst = await harness.app.inject({
        method: "POST",
        url: `/api/v1/admin/rule-profiles/${profileId}/activate`,
        headers: authHeaders(admin, true, actKey),
        payload: { expectedVersion: 1 },
      });
      expect(actFirst.statusCode).toBe(200);
      expect(actFirst.headers["idempotent-replayed"]).toBeUndefined();

      const actReplay = await harness.app.inject({
        method: "POST",
        url: `/api/v1/admin/rule-profiles/${profileId}/activate`,
        headers: authHeaders(admin, true, actKey),
        payload: { expectedVersion: 1 },
      });
      expect(actReplay.statusCode).toBe(200);
      expect(actReplay.headers["idempotent-replayed"]).toBe("true");
      expect(actReplay.json()).toEqual(actFirst.json());

      const actReused = await harness.app.inject({
        method: "POST",
        url: `/api/v1/admin/rule-profiles/${profileId}/activate`,
        headers: authHeaders(admin, true, actKey),
        payload: { expectedVersion: 2 },
      });
      expect(actReused.statusCode).toBe(409);
      expect(actReused.json().error.code).toBe("IDEMPOTENCY_KEY_REUSED");

      const actAuditCount = await harness.database.pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM audit_events WHERE target_id = $1 AND action = 'rule_profile.activated'",
        [profileId],
      );
      expect(Number(actAuditCount.rows[0]?.count)).toBe(1);

      // 8. Same activate key on a DIFFERENT ruleSetVersionId succeeds (profile ID is part of scope)
      const secondDraft = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/rule-profiles",
        headers: authHeaders(admin, true, randomUUID()),
        payload: { ...createPayload, sourceRef: "IDEM-V2" },
      });
      expect(secondDraft.statusCode).toBe(201);
      const secondProfileId = secondDraft.json().ruleSetVersionId as string;

      const actSecondWithSameKey = await harness.app.inject({
        method: "POST",
        url: `/api/v1/admin/rule-profiles/${secondProfileId}/activate`,
        headers: authHeaders(admin, true, actKey),
        payload: { expectedVersion: 1 },
      });
      expect(actSecondWithSameKey.statusCode).toBe(200);
      expect(actSecondWithSameKey.headers["idempotent-replayed"]).toBeUndefined();
      expect(actSecondWithSameKey.json().ruleSetVersionId).toBe(secondProfileId);
      expect(actSecondWithSameKey.json().previousActiveRuleSetVersionId).toBe(profileId);
    } finally {
      await harness.close();
    }
  });
});
