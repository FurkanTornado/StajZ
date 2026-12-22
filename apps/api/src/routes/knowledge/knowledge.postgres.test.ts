import { randomUUID } from "node:crypto";
import { ScenarioIdentityProvider } from "@stajz/identity";
import { createDatabase, PostgresIdentityRepository } from "@stajz/postgres";
import { describe, expect, it } from "vitest";
import { buildApiApp } from "../../app.js";
import type { ApiConfig } from "../../config.js";
import { createKnowledgeRoutes } from "../knowledge.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const postgresSuite = describe.skipIf(databaseUrl === undefined || databaseUrl.length === 0);

const DEPT_A = "00000000-0000-4000-8000-000000000611";
const DEPT_B = "00000000-0000-4000-8000-000000000612";
const TERM_1 = "00000000-0000-4000-8000-000000000701";
const POLICY_A = "00000000-0000-4000-8000-000000000721";
const SEEDED_DOC_1 = "00000000-0000-4000-8000-000000000801";
const SEEDED_VER_ARCHIVED = "00000000-0000-4000-8000-000000000814";
const SEEDED_VER_PUBLISHED = "00000000-0000-4000-8000-000000000811";
const SEEDED_FAQ_B = "00000000-0000-4000-8000-000000000873";
const SEEDED_RSV_ACTIVE_A = "00000000-0000-4000-8000-000000000731";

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

function authHeaders(session: SessionHandle, includeCsrf = true): Record<string, string> {
  return {
    cookie: session.cookie,
    origin: "http://127.0.0.1:5202",
    ...(includeCsrf ? { "x-csrf-token": session.csrfToken } : {}),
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

postgresSuite("knowledge, calendar, faq-corrections, and admin routes with PostgreSQL", () => {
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
        headers: authHeaders(admin),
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

      // 415 multipart rejected
      expect((await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/knowledge/documents",
        headers: { ...authHeaders(admin), "content-type": "multipart/form-data; boundary=---test" },
        payload: "-----test--",
      })).statusCode).toBe(415);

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
        headers: authHeaders(admin),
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
        headers: authHeaders(admin),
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
        headers: authHeaders(admin),
        payload: { expectedVersion: 1 },
      });
      expect(act1.statusCode).toBe(200);
      expect(act1.json().status).toBe("active");
      expect(act1.json().revision).toBe(2);

      // Create draft3 and fire two concurrent activations on draft2 and draft3 (same scope!)
      const draft3 = await harness.app.inject({
        method: "POST",
        url: "/api/v1/admin/rule-profiles",
        headers: authHeaders(admin),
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
          headers: authHeaders(admin),
          payload: { expectedVersion: 1 },
        }),
        harness.app.inject({
          method: "POST",
          url: `/api/v1/admin/rule-profiles/${draft2.json().ruleSetVersionId}/activate`,
          headers: authHeaders(admin),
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
        headers: authHeaders(admin),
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
});
