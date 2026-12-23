import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { TaskProfile } from "@stajz/ai-core";
import { detectSourceConflicts, toIstanbulDateString } from "@stajz/ai-chat";
import { ScenarioIdentityProvider } from "@stajz/identity";
import {
  createDatabase,
  isPgvectorAvailable,
  PostgresIdentityRepository,
  PostgresKnowledgeRetrievalRepository,
  PostgresPgvectorKnowledgeRetrievalRepository,
  upsertKnowledgeChunkEmbedding,
} from "@stajz/postgres";
import { createConfigurableMockAiPorts, createDeferred } from "@stajz/testkit";
import { describe, expect, it } from "vitest";
import { buildApiApp } from "../../app.js";
import type { ApiConfig } from "../../config.js";
import { createChatRoutes } from "../chat.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const postgresSuite = describe.skipIf(databaseUrl === undefined || databaseUrl.length === 0);

const INSTITUTION_A = "00000000-0000-4000-8000-000000000601";
const DEPT_A = "00000000-0000-4000-8000-000000000611";
const DEPT_B = "00000000-0000-4000-8000-000000000612";
const TERM_ACTIVE = "00000000-0000-4000-8000-000000000701";

const KN1_VERSION_ID = "00000000-0000-4000-8000-000000000811";
const KN2_VERSION_ID = "00000000-0000-4000-8000-000000000812";
const KN3_VERSION_ID = "00000000-0000-4000-8000-000000000813";
const KN4_VERSION_ID = "00000000-0000-4000-8000-000000000814";
const KN1_CHUNK_ID = "00000000-0000-4000-8000-000000000821";

const CHAT_PROFILE: TaskProfile = {
  id: "chat-pg-test-v1",
  version: "1",
  taskType: "chat",
  providerId: "mock",
  modelId: "mock-chat-pg",
  endpointProfileId: "mock-local",
  dataClass: "internal",
  requiredCapability: "chat",
  timeoutMs: 2_000,
  allowExternalProcessing: false,
};

function apiConfig(port = 3103): ApiConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port,
    appOrigin: "http://127.0.0.1:5173",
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
    : typeof rawValue === "string"
      ? rawValue.split(/,(?=\s*stajz_)/)
      : [];
  const header = values.find((value) => value.startsWith(`${name}=`));
  if (header === undefined) throw new Error(`${name} cookie missing`);
  return header.split(";", 1)[0] ?? "";
}

async function loginInject(app: ReturnType<typeof buildApiApp>, accountHandle: string) {
  const csrf = await app.inject({ method: "GET", url: "/api/v1/auth/csrf" });
  const csrfToken = csrf.json().csrfToken as string;
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: { cookie: cookieFrom(csrf.headers, "stajz_login_csrf"), "x-csrf-token": csrfToken },
    payload: { accountHandle },
  });
  expect(response.statusCode).toBe(200);
  return {
    cookie: cookieFrom(response.headers),
    csrfToken: response.json().csrfToken as string,
    userId: response.json().user.id as string,
  };
}

type ParsedSseEvent = { readonly event: string; readonly data: Record<string, unknown> };

function parseSseBody(raw: string): ParsedSseEvent[] {
  const events: ParsedSseEvent[] = [];
  for (const frame of raw.split("\n\n")) {
    const trimmed = frame.trim();
    if (trimmed.length === 0) continue;
    let event = "";
    let dataLine = "";
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) event = line.slice("event:".length).trim();
      if (line.startsWith("data:")) dataLine += line.slice("data:".length).trim();
    }
    if (event.length > 0 && dataLine.length > 0) {
      events.push({ event, data: JSON.parse(dataLine) as Record<string, unknown> });
    }
  }
  return events;
}

function fetchCookie(headers: Headers, name = "stajz_session"): string {
  const cookies = headers.getSetCookie();
  const found = cookies.find((value) => value.startsWith(`${name}=`));
  if (found === undefined) throw new Error(`${name} cookie missing in fetch response`);
  return found.split(";", 1)[0] ?? "";
}

postgresSuite("chat retrieval, authorization, persistence, and real-HTTP SSE with PostgreSQL", () => {
  it("A: enforces pre-filter BEFORE ranking and LIMIT=1, Europe/Istanbul date, and Turkish search", async () => {
    if (databaseUrl === undefined) return;
    const database = createDatabase(databaseUrl);
    const { pool } = database;
    const retrieval = new PostgresKnowledgeRetrievalRepository(pool);

    const uniqueToken = `kapsamtesti${randomUUID().slice(0, 6)}`;
    const otherInstitutionId = randomUUID();
    const otherTermId = randomUUID();
    const publishedVersionIdsToArchive: string[] = [];

    const insertVersion = async (params: {
      docId: string;
      version: number;
      status: "draft" | "published" | "archived";
      effectiveFrom: string;
      effectiveTo: string | null;
      text: string;
      pageOrSectionRef?: string;
    }) => {
      const versionId = randomUUID();
      const chunkId = randomUUID();

      // Always follow G07 (0004) lifecycle: draft version -> insert chunks -> publish (-> archive).
      await pool.query(
        "INSERT INTO knowledge_versions (id, knowledge_document_id, version, status, effective_from, effective_to, source_ref) VALUES ($1, $2, $3, 'draft', $4, $5, 'SYN-TEST')",
        [versionId, params.docId, params.version, params.effectiveFrom, params.effectiveTo],
      );
      await pool.query(
        "INSERT INTO knowledge_chunks (id, knowledge_version_id, position, page_or_section_ref, content_text) VALUES ($1, $2, 1, $3, $4)",
        [chunkId, versionId, params.pageOrSectionRef ?? "Madde 1", params.text],
      );
      if (params.status === "published" || params.status === "archived") {
        await pool.query("UPDATE knowledge_versions SET status = 'published' WHERE id = $1", [versionId]);
      }
      if (params.status === "archived") {
        await pool.query("UPDATE knowledge_versions SET status = 'archived' WHERE id = $1", [versionId]);
      } else if (params.status === "published") {
        publishedVersionIdsToArchive.push(versionId);
      }
      return { versionId, chunkId };
    };

    const insertDoc = async (params: {
      institutionId: string;
      departmentId: string | null;
      termId: string | null;
      title: string;
      status: "draft" | "published" | "archived";
      effectiveFrom: string;
      effectiveTo: string | null;
      text: string;
    }) => {
      const docId = randomUUID();
      await pool.query(
        "INSERT INTO knowledge_documents (id, institution_id, department_id, term_id, doc_type, title) VALUES ($1, $2, $3, $4, 'guideline', $5)",
        [docId, params.institutionId, params.departmentId, params.termId, params.title],
      );
      const { versionId, chunkId } = await insertVersion({
        docId,
        version: 1,
        status: params.status,
        effectiveFrom: params.effectiveFrom,
        effectiveTo: params.effectiveTo,
        text: params.text,
      });
      return { docId, versionId, chunkId };
    };

    try {
      const dbName = await pool.query<{ name: string }>("SELECT current_database() AS name");
      expect(dbName.rows[0]?.name.startsWith("stajz_test_")).toBe(true);

      await pool.query("INSERT INTO institutions (id, code, name) VALUES ($1, $2, 'Diğer Kurum')", [
        otherInstitutionId,
        `OTHER-${otherInstitutionId.slice(0, 8)}`,
      ]);
      await pool.query(
        "INSERT INTO academic_terms (id, institution_id, code, name, starts_at, ends_at, active) VALUES ($1, $2, $3, 'Eski Dönem', '2024-09-01', '2025-08-31', false)",
        [otherTermId, INSTITUTION_A, `OLD-${otherTermId.slice(0, 8)}`],
      );

      // High-density forbidden records that would outrank the allowed record if filtered AFTER ranking!
      const boostedText = `${uniqueToken} ${uniqueToken} ${uniqueToken} ${uniqueToken} staj kuralı`;
      await insertDoc({
        institutionId: INSTITUTION_A,
        departmentId: DEPT_B,
        termId: TERM_ACTIVE,
        title: "Başka Bölüm",
        status: "published",
        effectiveFrom: "2026-09-01",
        effectiveTo: null,
        text: boostedText,
      });
      await insertDoc({
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        title: "Taslak Kaynak",
        status: "draft",
        effectiveFrom: "2026-09-01",
        effectiveTo: null,
        text: boostedText,
      });
      await insertDoc({
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        title: "Arşiv Kaynak",
        status: "archived",
        effectiveFrom: "2026-09-01",
        effectiveTo: null,
        text: boostedText,
      });
      await insertDoc({
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        title: "Gelecek Kaynak",
        status: "published",
        effectiveFrom: "2026-10-02",
        effectiveTo: null,
        text: boostedText,
      });
      await insertDoc({
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        title: "Süresi Biten Kaynak",
        status: "published",
        effectiveFrom: "2026-09-01",
        effectiveTo: "2026-09-30",
        text: boostedText,
      });
      await insertDoc({
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: otherTermId,
        title: "Başka Dönem Kaynak",
        status: "published",
        effectiveFrom: "2026-09-01",
        effectiveTo: null,
        text: boostedText,
      });
      await insertDoc({
        institutionId: otherInstitutionId,
        departmentId: null,
        termId: null,
        title: "Başka Kurum Kaynak",
        status: "published",
        effectiveFrom: "2026-09-01",
        effectiveTo: null,
        text: boostedText,
      });

      // Single allowed record with lower keyword density
      const allowed = await insertDoc({
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        title: "İzinli Kaynak",
        status: "published",
        effectiveFrom: "2026-09-01",
        effectiveTo: "2026-12-31",
        text: `${uniqueToken} staj kuralı`,
      });

      // Institution-wide (department_id IS NULL) allowed record
      const instWideToken = `kurumgeneli${randomUUID().slice(0, 6)}`;
      const instWide = await insertDoc({
        institutionId: INSTITUTION_A,
        departmentId: null,
        termId: TERM_ACTIVE,
        title: "Kurum Geneli Duyuru",
        status: "published",
        effectiveFrom: "2026-09-01",
        effectiveTo: null,
        text: `${instWideToken} ortak staj duyurusu`,
      });

      // With LIMIT 1, allowed record MUST be found despite 7 higher-scoring forbidden records!
      const limited = await retrieval.retrieve({
        query: `${uniqueToken} staj`,
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 1,
      });
      expect(limited).toHaveLength(1);
      expect(limited[0]?.chunkId).toBe(allowed.chunkId);

      // Institution-wide source is visible to both Department A and Department B
      const forDeptB = await retrieval.retrieve({
        query: `${instWideToken} duyuru`,
        institutionId: INSTITUTION_A,
        departmentId: DEPT_B,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(forDeptB.map((c) => c.chunkId)).toContain(instWide.chunkId);

      // Europe/Istanbul date boundary: KN-1 effective_from = 2026-09-01
      const beforeIstanbulMidnight = toIstanbulDateString(new Date("2026-08-31T20:30:00.000Z"));
      const afterIstanbulMidnight = toIstanbulDateString(new Date("2026-08-31T21:30:00.000Z"));
      expect(beforeIstanbulMidnight).toBe("2026-08-31");
      expect(afterIstanbulMidnight).toBe("2026-09-01");

      const beforeStart = await retrieval.retrieve({
        query: "Yaz stajı kaç iş günü?",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: beforeIstanbulMidnight,
        limit: 5,
      });
      expect(beforeStart.map((c) => c.knowledgeVersionId)).not.toContain(KN1_VERSION_ID);

      // Multi-version same document: both v1 (30 iş günü, boosted density) and v2 (20 iş günü)
      // are published and effective today -> ONLY highest effective published version (v2) is returned,
      // strictly BEFORE ranking and LIMIT=1, preventing false v1-vs-v2 conflicts.
      const multiVerToken = `surumtesti${randomUUID().slice(0, 6)}`;
      const multiVerDocId = randomUUID();
      await pool.query(
        "INSERT INTO knowledge_documents (id, institution_id, department_id, term_id, doc_type, title) VALUES ($1, $2, $3, $4, 'guideline', 'Çok Sürümlü Yönerge')",
        [multiVerDocId, INSTITUTION_A, DEPT_A, TERM_ACTIVE],
      );
      const multiV1 = await insertVersion({
        docId: multiVerDocId,
        version: 1,
        status: "published",
        effectiveFrom: "2026-09-01",
        effectiveTo: null,
        text: `${multiVerToken} ${multiVerToken} ${multiVerToken} staj 30 iş günü sürer.`,
      });
      const multiV2 = await insertVersion({
        docId: multiVerDocId,
        version: 2,
        status: "published",
        effectiveFrom: "2026-09-15",
        effectiveTo: null,
        text: `${multiVerToken} staj 20 iş günü sürer.`,
      });
      const multiBothEffective = await retrieval.retrieve({
        query: `${multiVerToken} staj kaç gün`,
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(multiBothEffective.map((c) => c.knowledgeVersionId)).toContain(multiV2.versionId);
      expect(multiBothEffective.map((c) => c.knowledgeVersionId)).not.toContain(multiV1.versionId);
      expect(multiBothEffective[0]?.knowledgeVersionId).toBe(multiV2.versionId);
      expect(multiBothEffective[0]?.version).toBe(2);
      expect(detectSourceConflicts(multiBothEffective)).toEqual({ hasConflict: false });

      const multiUniqueOnly = await retrieval.retrieve({
        query: `${multiVerToken}`,
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(multiUniqueOnly).toHaveLength(1);
      expect(multiUniqueOnly[0]?.knowledgeVersionId).toBe(multiV2.versionId);
      expect(multiUniqueOnly[0]?.version).toBe(2);

      const multiLimit1 = await retrieval.retrieve({
        query: `${multiVerToken} staj`,
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 1,
      });
      expect(multiLimit1).toHaveLength(1);
      expect(multiLimit1[0]?.knowledgeVersionId).toBe(multiV2.versionId);

      // When v2 is future-dated (effective_from = 2026-09-15, queried on 2026-09-10), v1 remains active!
      const multiV2Future = await retrieval.retrieve({
        query: `${multiVerToken}`,
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-09-10",
        limit: 5,
      });
      expect(multiV2Future).toHaveLength(1);
      expect(multiV2Future[0]?.knowledgeVersionId).toBe(multiV1.versionId);
      expect(multiV2Future[0]?.version).toBe(1);

      // Archive temporary multi-version fixture before checking exact seeded KN-1..KN-4 results
      await pool.query("UPDATE knowledge_versions SET status = 'archived' WHERE id = ANY($1::uuid[])", [
        [multiV1.versionId, multiV2.versionId],
      ]);

      // Seeded KN-1..KN-4 Turkish suffix, İ/ı case-folding, natural questions & ASCII-folded queries
      const kn1Lower = await retrieval.retrieve({
        query: "Yaz stajı kaç iş günü?",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: afterIstanbulMidnight,
        limit: 5,
      });
      expect(kn1Lower.map((c) => c.knowledgeVersionId)).toEqual([KN1_VERSION_ID]);

      const kn1Upper = await retrieval.retrieve({
        query: "YAZ STAJI KAÇ İŞ GÜNÜ?",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(kn1Upper.map((c) => c.knowledgeVersionId)).toEqual([KN1_VERSION_ID]);

      const kn1Natural1 = await retrieval.retrieve({
        query: "Staj kaç gün sürer?",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(kn1Natural1.map((c) => c.knowledgeVersionId)).toEqual([KN1_VERSION_ID]);

      const kn1NaturalAscii = await retrieval.retrieve({
        query: "staj suresi ne kadar",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(kn1NaturalAscii.map((c) => c.knowledgeVersionId)).toEqual([KN1_VERSION_ID]);

      const kn1AsciiVariant = await retrieval.retrieve({
        query: "yaz staji kac is gunu",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(kn1AsciiVariant.map((c) => c.knowledgeVersionId)).toEqual([KN1_VERSION_ID]);

      const kn23Upper = await retrieval.retrieve({
        query: "BELGELERİ NEREYE VERECEĞİM?",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(kn23Upper.map((c) => c.knowledgeVersionId)).toEqual(expect.arrayContaining([KN2_VERSION_ID, KN3_VERSION_ID]));

      const kn23Natural = await retrieval.retrieve({
        query: "Belgeleri nereye teslim edeceğim?",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(kn23Natural.map((c) => c.knowledgeVersionId)).toEqual(expect.arrayContaining([KN2_VERSION_ID, KN3_VERSION_ID]));

      const kn23FirstPerson = await retrieval.retrieve({
        query: "Belgelerimi nereye teslim ederim?",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(kn23FirstPerson.map((c) => c.knowledgeVersionId)).toEqual(expect.arrayContaining([KN2_VERSION_ID, KN3_VERSION_ID]));

      const kn23Ascii = await retrieval.retrieve({
        query: "belgeleri nereye teslim edecegim",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(kn23Ascii.map((c) => c.knowledgeVersionId)).toEqual(expect.arrayContaining([KN2_VERSION_ID, KN3_VERSION_ID]));

      const noSource = await retrieval.retrieve({
        query: "Staj yerinde öğle yemeği veriliyor mu?",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(noSource).toHaveLength(0);

      const noSourceSalary = await retrieval.retrieve({
        query: "staj maasi ne kadar",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 5,
      });
      expect(noSourceSalary).toHaveLength(0);
    } finally {
      // Compatible with G07 (0004) immutability triggers: archive published test versions instead of deleting them.
      if (publishedVersionIdsToArchive.length > 0) {
        await pool.query(
          "UPDATE knowledge_versions SET status = 'archived' WHERE id = ANY($1::uuid[]) AND status = 'published'",
          [publishedVersionIdsToArchive],
        );
      }
      await pool.end();
    }
  });

  it("pgvector optional adapter: runs if vector extension is installed, skips explicitly if unavailable", async (ctx) => {
    if (databaseUrl === undefined) return;
    const { pool } = createDatabase(databaseUrl);
    try {
      const available = await isPgvectorAvailable(pool);
      if (!available) {
        // Makinedeki PostgreSQL'de pgvector eklentisi kurulu değil; test açıkça atlanır (rapor: NOT_RUN).
        ctx.skip();
        return;
      }

      const pgvectorSqlPath = fileURLToPath(
        new URL("../../../../../packages/adapters/postgres/optional/pgvector.sql", import.meta.url),
      );
      await pool.query(await readFile(pgvectorSqlPath, "utf8"));
      const mock = createConfigurableMockAiPorts();
      const embeddingProfile: TaskProfile = {
        id: "embed-pgvector-test",
        version: "1",
        taskType: "embedding",
        providerId: "mock",
        modelId: "mock-embed-v1",
        endpointProfileId: "mock-local",
        dataClass: "internal",
        requiredCapability: "embedding",
        timeoutMs: 2_000,
        allowExternalProcessing: false,
      };
      await upsertKnowledgeChunkEmbedding(pool, {
        knowledgeChunkId: KN1_CHUNK_ID,
        embeddingModelId: embeddingProfile.modelId,
        embeddingDimensions: 3,
        vector: [0.1, 0.2, 0.3],
      });
      const vectorRepo = new PostgresPgvectorKnowledgeRetrievalRepository({
        pool,
        embeddingPort: mock.ports.embedding,
        embeddingProfile,
      });
      const hits = await vectorRepo.retrieve({
        query: "Yaz stajı kaç iş günü?",
        institutionId: INSTITUTION_A,
        departmentId: DEPT_A,
        termId: TERM_ACTIVE,
        effectiveDate: "2026-10-01",
        limit: 1,
      });
      expect(hits[0]?.chunkId).toBe(KN1_CHUNK_ID);
    } finally {
      await pool.end();
    }
  });

  it("B, C, D, F: verifies auth/IDOR/admin/CSRF, append-only DB triggers, archive citation persistence, and feedback", async () => {
    if (databaseUrl === undefined) return;
    const database = createDatabase(databaseUrl);
    const { db, pool } = database;
    const identityRepo = new PostgresIdentityRepository(db);
    const mock = createConfigurableMockAiPorts({
      scenarioId: "grounded-kn1",
      scenarios: [
        {
          id: "grounded-kn1",
          chat: (request, _profile, execution) => ({
            status: "pass",
            execution,
            text: "Zorunlu yaz stajı 20 iş günüdür.",
            sourceIds: request.sources?.[0]?.id ? [request.sources[0].id] : [],
          }),
        },
      ],
    });

    const app = buildApiApp({
      config: apiConfig(),
      identityRepository: identityRepo,
      identityProvider: new ScenarioIdentityProvider(identityRepo),
      now: () => new Date("2026-10-01T12:00:00.000Z"),
      routeModules: [
        createChatRoutes(database, {
          chatPort: mock.ports.chat,
          taskProfile: CHAT_PROFILE,
          maxMessageLength: 300,
        }),
      ],
    });

    const tempDocId = randomUUID();
    const tempVersionId = randomUUID();
    const tempChunkId = randomUUID();
    const archiveToken = `arsivtesti${randomUUID().slice(0, 6)}`;

    try {
      const studentA = await loginInject(app, "student-a");
      const studentB = await loginInject(app, "student-b");
      const commissionA = await loginInject(app, "commission-a");
      const admin = await loginInject(app, "demo-admin");

      // Anonymous -> 401
      const anonThreads = await app.inject({ method: "GET", url: "/api/v1/chat/threads" });
      expect(anonThreads.statusCode).toBe(401);
      expect(anonThreads.headers["cache-control"]).toBe("no-store");

      // Admin -> 403 on all endpoints
      expect(
        (await app.inject({ method: "GET", url: "/api/v1/chat/threads", headers: { cookie: admin.cookie } })).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/v1/chat/threads",
            headers: { cookie: admin.cookie, "x-csrf-token": admin.csrfToken },
            payload: { title: "Admin denemesi" },
          })
        ).statusCode,
      ).toBe(403);

      // F: Missing CSRF or foreign Origin -> 403
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/v1/chat/threads",
            headers: { cookie: studentA.cookie },
            payload: { title: "CSRF yok" },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/v1/chat/threads",
            headers: {
              cookie: studentA.cookie,
              "x-csrf-token": studentA.csrfToken,
              origin: "https://evil.example",
            },
            payload: { title: "Yabancı origin" },
          })
        ).statusCode,
      ).toBe(403);

      // Student A creates thread
      const createRes = await app.inject({
        method: "POST",
        url: "/api/v1/chat/threads",
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken },
        payload: { title: "Staj soruları" },
      });
      expect(createRes.statusCode).toBe(201);
      expect(createRes.headers["cache-control"]).toBe("no-store");
      const threadId = createRes.json().threadId as string;

      // Insert temporary published source via G07 (0004) lifecycle: draft -> chunk -> publish
      await pool.query(
        "INSERT INTO knowledge_documents (id, institution_id, department_id, term_id, doc_type, title) VALUES ($1, $2, $3, $4, 'guideline', 'Arşivlenecek Kural')",
        [tempDocId, INSTITUTION_A, DEPT_A, TERM_ACTIVE],
      );
      await pool.query(
        "INSERT INTO knowledge_versions (id, knowledge_document_id, version, status, effective_from, source_ref) VALUES ($1, $2, 3, 'draft', '2026-09-01', 'TMP-1')",
        [tempVersionId, tempDocId],
      );
      await pool.query(
        "INSERT INTO knowledge_chunks (id, knowledge_version_id, position, page_or_section_ref, content_text) VALUES ($1, $2, 1, 'Madde 7', $3)",
        [tempChunkId, tempVersionId, `${archiveToken} staj kuralı geçerlidir.`],
      );
      await pool.query("UPDATE knowledge_versions SET status = 'published' WHERE id = $1", [tempVersionId]);

      // Send message citing the temporary published source
      const msgRes = await app.inject({
        method: "POST",
        url: `/api/v1/chat/threads/${threadId}/messages`,
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken, "idempotency-key": randomUUID() },
        payload: { content: `${archiveToken} staj kuralı nedir?` },
      });
      expect(msgRes.statusCode).toBe(200);
      expect(msgRes.headers["cache-control"]).toBe("no-store");
      const events = parseSseBody(msgRes.body);
      const doneEvent = events.find((e) => e.event === "done");
      expect(doneEvent).toBeDefined();
      const assistantMessageId = doneEvent!.data.messageId as string;

      // Now archive the cited knowledge version -> old answer MUST keep showing its version & citation!
      await pool.query("UPDATE knowledge_versions SET status = 'archived' WHERE id = $1", [tempVersionId]);

      const historyRes = await app.inject({
        method: "GET",
        url: `/api/v1/chat/threads/${threadId}/messages`,
        headers: { cookie: studentA.cookie },
      });
      expect(historyRes.statusCode).toBe(200);
      expect(historyRes.headers["cache-control"]).toBe("no-store");
      const assistantRecord = (historyRes.json().items as Array<Record<string, unknown>>).find(
        (m) => m.messageId === assistantMessageId,
      );
      expect(assistantRecord).toBeDefined();
      expect(assistantRecord?.citations).toEqual([
        {
          knowledgeVersionId: tempVersionId,
          knowledgeChunkId: tempChunkId,
          title: "Arşivlenecek Kural",
          version: 3,
          pageOrSectionRef: "Madde 7",
        },
      ]);
      expect(assistantRecord?.aiExecution).toMatchObject({ mode: "mock", isMock: true });

      // D: Student B and Commission A get 404 on Student A's thread, messages, and feedback
      expect(
        (
          await app.inject({
            method: "GET",
            url: `/api/v1/chat/threads/${threadId}/messages`,
            headers: { cookie: studentB.cookie },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/v1/chat/threads/${threadId}/messages`,
            headers: { cookie: studentB.cookie, "x-csrf-token": studentB.csrfToken, "idempotency-key": randomUUID() },
            payload: { content: "Yetkisiz mesaj" },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/v1/chat/messages/${assistantMessageId}/feedback`,
            headers: { cookie: studentB.cookie, "x-csrf-token": studentB.csrfToken },
            payload: { reason: "wrong" },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: "GET",
            url: `/api/v1/chat/threads/${threadId}/messages`,
            headers: { cookie: commissionA.cookie },
          })
        ).statusCode,
      ).toBe(404);

      // Admin gets 403 on messages & feedback too
      expect(
        (
          await app.inject({
            method: "GET",
            url: `/api/v1/chat/threads/${threadId}/messages`,
            headers: { cookie: admin.cookie },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/v1/chat/messages/${assistantMessageId}/feedback`,
            headers: { cookie: admin.cookie, "x-csrf-token": admin.csrfToken },
            payload: { reason: "wrong" },
          })
        ).statusCode,
      ).toBe(403);

      // Student A submits feedback -> saved in chat_feedback
      const fbMissingCsrf = await app.inject({
        method: "POST",
        url: `/api/v1/chat/messages/${assistantMessageId}/feedback`,
        headers: { cookie: studentA.cookie },
        payload: { reason: "missing_source", note: "Sayfa bilgisi eklenmeli" },
      });
      expect(fbMissingCsrf.statusCode).toBe(403);

      const fbRes = await app.inject({
        method: "POST",
        url: `/api/v1/chat/messages/${assistantMessageId}/feedback`,
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken },
        payload: { reason: "missing_source", note: "Sayfa bilgisi eklenmeli" },
      });
      expect(fbRes.statusCode).toBe(201);
      expect(fbRes.headers["cache-control"]).toBe("no-store");
      expect(fbRes.json().queuedForReview).toBe(true);

      const fbRow = await pool.query<{ reason: string; note: string }>(
        "SELECT reason, note FROM chat_feedback WHERE id = $1",
        [fbRes.json().feedbackId],
      );
      expect(fbRow.rows).toEqual([{ reason: "missing_source", note: "Sayfa bilgisi eklenmeli" }]);

      // Append-only trigger checks on chat_messages and citations
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const expectRejected = async (sqlText: string, values: unknown[] = []) => {
          await client.query("SAVEPOINT sp_append_only");
          try {
            await expect(client.query(sqlText, values)).rejects.toThrow(/append-only/i);
          } finally {
            await client.query("ROLLBACK TO SAVEPOINT sp_append_only");
            await client.query("RELEASE SAVEPOINT sp_append_only");
          }
        };
        await expectRejected("UPDATE chat_messages SET content = 'değiştirildi' WHERE id = $1", [assistantMessageId]);
        await expectRejected("DELETE FROM chat_messages WHERE id = $1", [assistantMessageId]);
        await expectRejected("TRUNCATE chat_messages CASCADE");
        await expectRejected("UPDATE citations SET source_title = 'sahte' WHERE message_id = $1", [assistantMessageId]);
        await expectRejected("DELETE FROM citations WHERE message_id = $1", [assistantMessageId]);
        await expectRejected("TRUNCATE citations");
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }

      // Real-Postgres FX-CHAT-02 (no source), FX-CHAT-03 (KN-2/KN-3 conflict), FX-CHAT-05 (out of scope),
      // bad mock rejection, and deterministic cursor pagination
      mock.clearCalls();
      const noSourceRes = await app.inject({
        method: "POST",
        url: `/api/v1/chat/threads/${threadId}/messages`,
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken, "idempotency-key": randomUUID() },
        payload: { content: "Staj yerinde öğle yemeği veriliyor mu?" },
      });
      const noSourceEv = parseSseBody(noSourceRes.body);
      expect(mock.getCallsFor("chat")).toHaveLength(0);
      expect(noSourceEv.find((e) => e.event === "uncertainty")?.data.reason).toBe("no_source");

      const conflictRes = await app.inject({
        method: "POST",
        url: `/api/v1/chat/threads/${threadId}/messages`,
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken, "idempotency-key": randomUUID() },
        payload: { content: "Belgeleri nereye vereceğim?" },
      });
      const conflictEv = parseSseBody(conflictRes.body);
      expect(conflictEv.find((e) => e.event === "uncertainty")?.data.reason).toBe("conflicting_sources");
      expect(
        conflictEv.filter((e) => e.event === "citation").map((e) => e.data.knowledgeVersionId),
      ).toEqual(expect.arrayContaining([KN2_VERSION_ID, KN3_VERSION_ID]));

      // Natural first-person general rule question must NOT be misclassified as personal_tools_unavailable
      const naturalDeliveryRes = await app.inject({
        method: "POST",
        url: `/api/v1/chat/threads/${threadId}/messages`,
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken, "idempotency-key": randomUUID() },
        payload: { content: "Belgelerimi nereye teslim ederim?" },
      });
      const naturalDeliveryEv = parseSseBody(naturalDeliveryRes.body);
      expect(naturalDeliveryEv.find((e) => e.event === "uncertainty")?.data.reason).toBe("conflicting_sources");
      expect(
        naturalDeliveryEv.filter((e) => e.event === "citation").map((e) => e.data.knowledgeVersionId),
      ).toEqual(expect.arrayContaining([KN2_VERSION_ID, KN3_VERSION_ID]));

      // Natural & ASCII duration questions must find KN-1 and return grounded answer
      for (const naturalPrompt of ["Staj kaç gün sürer?", "staj suresi ne kadar"]) {
        const durRes = await app.inject({
          method: "POST",
          url: `/api/v1/chat/threads/${threadId}/messages`,
          headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken, "idempotency-key": randomUUID() },
          payload: { content: naturalPrompt },
        });
        const durEv = parseSseBody(durRes.body);
        expect(durEv.find((e) => e.event === "done")?.data).toMatchObject({ uncertaintyFlag: false });
        expect(durEv.filter((e) => e.event === "citation").map((e) => e.data.knowledgeVersionId)).toEqual([
          KN1_VERSION_ID,
        ]);
      }

      const oosRes = await app.inject({
        method: "POST",
        url: `/api/v1/chat/threads/${threadId}/messages`,
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken, "idempotency-key": randomUUID() },
        payload: { content: "Bana bir film önerir misin?" },
      });
      expect(parseSseBody(oosRes.body).find((e) => e.event === "uncertainty")?.data.reason).toBe("out_of_scope");

      // NUL byte in chat thread/message payload returns 400 INVALID_INPUT (never 500)
      const nulThread = await app.inject({
        method: "POST",
        url: "/api/v1/chat/threads",
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken },
        payload: { title: "Başlık\u0000test" },
      });
      expect(nulThread.statusCode).toBe(400);
      expect(nulThread.json().error.code).toBe("INVALID_INPUT");

      const nulMsg = await app.inject({
        method: "POST",
        url: `/api/v1/chat/threads/${threadId}/messages`,
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken, "idempotency-key": randomUUID() },
        payload: { content: "Staj\u0000kaç gün?" },
      });
      expect(nulMsg.statusCode).toBe(400);
      expect(nulMsg.json().error.code).toBe("INVALID_INPUT");

      // Bad mock returning fabricated source ID must NOT reach user as delta
      mock.selectScenario(null); // default testkit mock returns sourceIds: ["source-1"]
      const badMockRes = await app.inject({
        method: "POST",
        url: `/api/v1/chat/threads/${threadId}/messages`,
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken, "idempotency-key": randomUUID() },
        payload: { content: "Yaz stajı kaç iş günü?" },
      });
      const badMockEv = parseSseBody(badMockRes.body);
      expect(badMockEv.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).not.toContain("Sentetik yanıt.");
      expect(badMockEv.find((e) => e.event === "uncertainty")?.data.reason).toBe("unverified_model_output");

      // Pagination over messages with limit=2 and cursor
      const page1 = await app.inject({
        method: "GET",
        url: `/api/v1/chat/threads/${threadId}/messages?limit=2`,
        headers: { cookie: studentA.cookie },
      });
      expect(page1.statusCode).toBe(200);
      expect(page1.json().items).toHaveLength(2);
      expect(page1.json().hasMore).toBe(true);
      expect(page1.json().nextCursor).toBeTruthy();

      const page2 = await app.inject({
        method: "GET",
        url: `/api/v1/chat/threads/${threadId}/messages?limit=2&cursor=${encodeURIComponent(page1.json().nextCursor as string)}`,
        headers: { cookie: studentA.cookie },
      });
      expect(page2.statusCode).toBe(200);
      expect(page2.json().items).toHaveLength(2);
      expect(page2.json().items[0].messageId).not.toBe(page1.json().items[0].messageId);
    } finally {
      await pool
        .query("UPDATE knowledge_versions SET status = 'archived' WHERE id = $1 AND status = 'published'", [
          tempVersionId,
        ])
        .catch(() => undefined);
      await app.close();
      await pool.end();
    }
  });

  it("E & G: tests real HTTP SSE on port 3103, concurrency 409, client disconnect abort, disabled mode, error, and timeout", async () => {
    if (databaseUrl === undefined) return;
    const database = createDatabase(databaseUrl);
    const { db, pool } = database;
    const identityRepo = new PostgresIdentityRepository(db);

    let activeGate: ReturnType<typeof createDeferred<void>> | null = null;
    const mock = createConfigurableMockAiPorts({
      scenarioId: "grounded-kn1",
      beforeResolve: async () => {
        if (activeGate !== null) {
          await activeGate.promise;
        }
      },
      scenarios: [
        {
          id: "grounded-kn1",
          chat: (request, _profile, execution) => ({
            status: "pass",
            execution,
            text: "Zorunlu yaz stajı yürürlükteki yönergeye göre 20 iş günüdür.",
            sourceIds: request.sources?.[0]?.id ? [request.sources[0].id] : [],
          }),
        },
      ],
    });

    const requestedPort = process.env.API_PORT !== undefined ? Number(process.env.API_PORT) : 0;
    const app = buildApiApp({
      config: apiConfig(requestedPort),
      identityRepository: identityRepo,
      identityProvider: new ScenarioIdentityProvider(identityRepo),
      now: () => new Date("2026-10-01T14:00:00.000Z"),
      routeModules: [
        createChatRoutes(database, {
          chatPort: mock.ports.chat,
          taskProfile: CHAT_PROFILE,
          deltaChunkSize: 20,
        }),
      ],
    });

    const address = await app.listen({ host: "127.0.0.1", port: requestedPort });
    const baseUrl = address;
    const boundPort = Number(new URL(address).port);

    try {
      // Real HTTP login
      const csrfRes = await fetch(`${baseUrl}/api/v1/auth/csrf`);
      expect(csrfRes.status).toBe(200);
      const loginCsrf = ((await csrfRes.json()) as { csrfToken: string }).csrfToken;
      const loginCsrfCookie = fetchCookie(csrfRes.headers, "stajz_login_csrf");

      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: loginCsrfCookie,
          "x-csrf-token": loginCsrf,
        },
        body: JSON.stringify({ accountHandle: "student-a" }),
      });
      expect(loginRes.status).toBe(200);
      const sessionCookie = fetchCookie(loginRes.headers, "stajz_session");
      const csrfToken = ((await loginRes.json()) as { csrfToken: string }).csrfToken;

      const createThreadRes = await fetch(`${baseUrl}/api/v1/chat/threads`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: sessionCookie,
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ title: "Gerçek HTTP SSE testi" }),
      });
      expect(createThreadRes.status).toBe(201);
      const threadId = ((await createThreadRes.json()) as { threadId: string }).threadId;

      // 1) Real HTTP SSE grounded answer (FX-CHAT-01)
      const sseRes = await fetch(`${baseUrl}/api/v1/chat/threads/${threadId}/messages`, {
        method: "POST",
        headers: {
          accept: "text/event-stream",
          "content-type": "application/json",
          cookie: sessionCookie,
          "x-csrf-token": csrfToken,
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({ content: "Yaz stajı kaç iş günü?" }),
      });
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
      expect(sseRes.headers.get("cache-control")).toBe("no-store");
      const sseText = await sseRes.text();
      const sseEvents = parseSseBody(sseText);
      expect(sseEvents.find((e) => e.event === "meta")?.data.aiExecution).toMatchObject({ mode: "mock", isMock: true });
      const deltas = sseEvents.filter((e) => e.event === "delta");
      expect(deltas.length).toBeGreaterThanOrEqual(2);
      expect(deltas.map((d) => d.data.text).join("")).toContain("20 iş günü");
      expect(sseEvents.find((e) => e.event === "citation")?.data).toMatchObject({
        knowledgeVersionId: KN1_VERSION_ID,
        version: 2,
        pageOrSectionRef: "Bölüm 3",
      });
      expect(sseEvents.find((e) => e.event === "done")?.data).toMatchObject({
        uncertaintyFlag: false,
        aiExecution: { mode: "mock", isMock: true },
      });

      // 2) Concurrent second message on the same thread -> 409 CHAT_TURN_IN_PROGRESS
      const gate1 = createDeferred<void>();
      activeGate = gate1;
      const firstInFlight = fetch(`${baseUrl}/api/v1/chat/threads/${threadId}/messages`, {
        method: "POST",
        headers: {
          accept: "text/event-stream",
          "content-type": "application/json",
          cookie: sessionCookie,
          "x-csrf-token": csrfToken,
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({ content: "Yaz stajı kaç iş günü?" }),
      });
      // Give the first request a moment to acquire the thread turn lock and enter mock wait
      await new Promise((resolve) => setTimeout(resolve, 60));

      const concurrentRes = await fetch(`${baseUrl}/api/v1/chat/threads/${threadId}/messages`, {
        method: "POST",
        headers: {
          accept: "text/event-stream",
          "content-type": "application/json",
          cookie: sessionCookie,
          "x-csrf-token": csrfToken,
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({ content: "İkinci eşzamanlı mesaj" }),
      });
      expect(concurrentRes.status).toBe(409);
      expect(((await concurrentRes.json()) as { error: { code: string } }).error.code).toBe("CHAT_TURN_IN_PROGRESS");

      activeGate = null;
      gate1.resolve();
      const firstDoneRes = await firstInFlight;
      expect(firstDoneRes.status).toBe(200);
      await firstDoneRes.text();

      // Count assistant messages so far
      const countAssistantMessages = async () => {
        const res = await pool.query<{ count: string }>(
          "SELECT count(*) AS count FROM chat_messages WHERE thread_id = $1 AND role = 'assistant'",
          [threadId],
        );
        return Number(res.rows[0]?.count ?? "0");
      };
      const assistantCountBeforeAbort = await countAssistantMessages();

      // 3) Real client disconnect mid-flight -> work aborted, half-answer NOT saved, lock released!
      const gateAbort = createDeferred<void>();
      activeGate = gateAbort;
      const abortController = new AbortController();
      const abortedReq = fetch(`${baseUrl}/api/v1/chat/threads/${threadId}/messages`, {
        method: "POST",
        headers: {
          accept: "text/event-stream",
          "content-type": "application/json",
          cookie: sessionCookie,
          "x-csrf-token": csrfToken,
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({ content: "Yaz stajı kaç iş günü?" }),
        signal: abortController.signal,
      }).catch(() => undefined);

      await new Promise((resolve) => setTimeout(resolve, 60));
      abortController.abort();
      await abortedReq;
      await new Promise((resolve) => setTimeout(resolve, 60));
      activeGate = null;
      gateAbort.resolve();
      await new Promise((resolve) => setTimeout(resolve, 60));

      expect(await countAssistantMessages()).toBe(assistantCountBeforeAbort);

      // 4) Timeout & technical_error -> controlled SSE error, other endpoints remain healthy
      mock.setBehavior("timeout", "chat");
      const timeoutRes = await fetch(`${baseUrl}/api/v1/chat/threads/${threadId}/messages`, {
        method: "POST",
        headers: {
          accept: "text/event-stream",
          "content-type": "application/json",
          cookie: sessionCookie,
          "x-csrf-token": csrfToken,
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({ content: "Yaz stajı kaç iş günü?" }),
      });
      const timeoutEvents = parseSseBody(await timeoutRes.text());
      expect(timeoutEvents.find((e) => e.event === "meta")?.data.aiExecution).toBeNull();
      expect(timeoutEvents.find((e) => e.event === "error")?.data).toMatchObject({
        code: "AI_TIMEOUT",
        retryable: true,
      });

      mock.setBehavior("technical_error", "chat");
      const errRes = await fetch(`${baseUrl}/api/v1/chat/threads/${threadId}/messages`, {
        method: "POST",
        headers: {
          accept: "text/event-stream",
          "content-type": "application/json",
          cookie: sessionCookie,
          "x-csrf-token": csrfToken,
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({ content: "Yaz stajı kaç iş günü?" }),
      });
      const errEvents = parseSseBody(await errRes.text());
      expect(errEvents.find((e) => e.event === "meta")?.data.aiExecution).toBeNull();
      expect(errEvents.find((e) => e.event === "error")?.data).toMatchObject({
        code: "AI_UNAVAILABLE",
      });

      // Other routes continue working normally
      const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { cookie: sessionCookie, connection: "close" } });
      expect(meRes.status).toBe(200);
      const threadsRes = await fetch(`${baseUrl}/api/v1/chat/threads`, { headers: { cookie: sessionCookie, connection: "close" } });
      expect(threadsRes.status).toBe(200);
      await app.close();

      // 4b) Real client disconnect mid-delta streaming -> partial answer NOT saved as completed
      mock.setBehavior("success", "chat");
      const slowApp = buildApiApp({
        config: apiConfig(boundPort),
        identityRepository: identityRepo,
        identityProvider: new ScenarioIdentityProvider(identityRepo),
        now: () => new Date("2026-10-01T14:30:00.000Z"),
        routeModules: [
          createChatRoutes(database, {
            chatPort: mock.ports.chat,
            taskProfile: CHAT_PROFILE,
            deltaChunkSize: 10,
            deltaDelayMs: 80,
          }),
        ],
      });
      const slowBaseUrl = await slowApp.listen({ host: "127.0.0.1", port: requestedPort });
      try {
        const midAbort = new AbortController();
        const midRes = await fetch(`${slowBaseUrl}/api/v1/chat/threads/${threadId}/messages`, {
          method: "POST",
          headers: {
            accept: "text/event-stream",
            "content-type": "application/json",
            cookie: sessionCookie,
            "x-csrf-token": csrfToken,
            "idempotency-key": randomUUID(),
            connection: "close",
          },
          body: JSON.stringify({ content: "Yaz stajı kaç iş günü?" }),
          signal: midAbort.signal,
        });
        expect(midRes.status).toBe(200);
        const reader = midRes.body?.getReader();
        if (reader !== undefined) {
          const firstRead = await reader.read();
          expect(firstRead.done).toBe(false);
          midAbort.abort();
          await reader.cancel().catch(() => undefined);
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(await countAssistantMessages()).toBe(assistantCountBeforeAbort);
      } finally {
        await slowApp.close();
      }
    } finally {
      await app.close();
    }

    // 5) Real server without chatPort -> mode: "disabled" works & other routes stay healthy
    const disabledApp = buildApiApp({
      config: apiConfig(requestedPort),
      identityRepository: identityRepo,
      identityProvider: new ScenarioIdentityProvider(identityRepo),
      now: () => new Date("2026-10-01T15:00:00.000Z"),
      routeModules: [createChatRoutes(database)],
    });
    const disabledBaseUrl = await disabledApp.listen({ host: "127.0.0.1", port: requestedPort });
    try {
      const csrfRes = await fetch(`${disabledBaseUrl}/api/v1/auth/csrf`, { headers: { connection: "close" } });
      const loginCsrf = ((await csrfRes.json()) as { csrfToken: string }).csrfToken;
      const loginCsrfCookie = fetchCookie(csrfRes.headers, "stajz_login_csrf");
      const loginRes = await fetch(`${disabledBaseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: loginCsrfCookie, "x-csrf-token": loginCsrf, connection: "close" },
        body: JSON.stringify({ accountHandle: "student-a" }),
      });
      const sessionCookie = fetchCookie(loginRes.headers, "stajz_session");
      const csrfToken = ((await loginRes.json()) as { csrfToken: string }).csrfToken;

      const threadRes = await fetch(`${disabledBaseUrl}/api/v1/chat/threads`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: sessionCookie, "x-csrf-token": csrfToken, connection: "close" },
        body: JSON.stringify({ title: "Model kapalı testi" }),
      });
      const threadId = ((await threadRes.json()) as { threadId: string }).threadId;

      const disabledRes = await fetch(`${disabledBaseUrl}/api/v1/chat/threads/${threadId}/messages`, {
        method: "POST",
        headers: {
          accept: "text/event-stream",
          "content-type": "application/json",
          cookie: sessionCookie,
          "x-csrf-token": csrfToken,
          "idempotency-key": randomUUID(),
          connection: "close",
        },
        body: JSON.stringify({ content: "Yaz stajı kaç iş günü?" }),
      });
      expect(disabledRes.status).toBe(200);
      const disabledEvents = parseSseBody(await disabledRes.text());
      expect(disabledEvents.find((e) => e.event === "meta")?.data.aiExecution).toMatchObject({
        mode: "disabled",
        isMock: false,
        providerId: null,
        modelId: null,
        modelVersion: null,
      });
      expect(disabledEvents.find((e) => e.event === "error")?.data).toMatchObject({
        code: "AI_DISABLED",
        retryable: false,
      });

      const meRes = await fetch(`${disabledBaseUrl}/api/v1/auth/me`, { headers: { cookie: sessionCookie } });
      expect(meRes.status).toBe(200);
    } finally {
      await disabledApp.close();
      await pool.end();
    }
  });
});
