import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalDocumentStorage } from "@stajz/adapter-documents";
import type { Finding } from "@stajz/contracts";
import { createDatabase, PostgresDocumentsRepository, PostgresIdentityRepository } from "@stajz/postgres";
import { ScenarioIdentityProvider } from "@stajz/identity";
import { buildSyntheticDocx, buildSyntheticJpeg, buildSyntheticPdf, buildSyntheticPng, buildSyntheticXlsx } from "../../../../packages/adapters/documents/src/test-helpers.js";
import { describe, expect, it } from "vitest";
import { buildApiApp } from "../app.js";
import { createDocumentRoutes } from "./documents.js";
import { createInternshipRoutes } from "./internships.js";
import { createKnowledgeRoutes } from "./knowledge.js";

const url = process.env.TEST_DATABASE_URL;
const suite = describe.skipIf(!url);
type Session = { cookie: string; csrf: string };
function cookie(headers: Record<string, unknown>, name: string) {
  const raw = headers["set-cookie"];
  const values = Array.isArray(raw) ? raw : [raw];
  const entry = values.find(value => typeof value === "string" && value.startsWith(name + "="));
  if (typeof entry !== "string") throw new Error("Cookie missing");
  return entry.split(";")[0]!;
}
async function login(app: ReturnType<typeof buildApiApp>, accountHandle: string): Promise<Session> {
  const csrf = await app.inject({ method: "GET", url: "/api/v1/auth/csrf" });
  const response = await app.inject({ method: "POST", url: "/api/v1/auth/login", headers: {
    cookie: cookie(csrf.headers, "stajz_login_csrf"), "x-csrf-token": csrf.json().csrfToken as string,
  }, payload: { accountHandle } });
  expect(response.statusCode).toBe(200);
  return { cookie: cookie(response.headers, "stajz_session"), csrf: response.json().csrfToken as string };
}
function multipart(fields: Record<string, string>, filename: string, mime: string, bytes: Uint8Array) {
  const boundary = "stajz-" + randomUUID();
  const chunks: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`));
  chunks.push(Buffer.from(bytes));
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { boundary, payload: Buffer.concat(chunks) };
}
async function storageFileCount(directory: string): Promise<number> {
  let count = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) count += await storageFileCount(path);
    else if (entry.isFile()) count += 1;
  }
  return count;
}

async function createHarness() {
  if (!url) throw new Error("TEST_DATABASE_URL is required");
  const db = createDatabase(url);
  const dbName = (await db.pool.query("SELECT current_database() AS name")).rows[0]?.name as string;
  if (!dbName.startsWith("stajz_test_")) {
    await db.pool.end();
    throw new Error("Yalnız stajz_test_ önekli veritabanı kullanılabilir.");
  }
  const directory = await mkdtemp(join(tmpdir(), "stajz-documents-test-"));
  const storage = new LocalDocumentStorage(directory);
  const identity = new PostgresIdentityRepository(db.db);
  const docs = new PostgresDocumentsRepository(db.pool);
  const knowledgeRecords: Array<{ documentId: string; versionId: string }> = [];
  const jobIds: string[] = [];
  const queue = { async enqueue(runId: string) { const id = "test-job-" + runId; jobIds.push(id); return id; } };
  let infected = false;
  const app = buildApiApp({ config: { nodeEnv: "test", host: "127.0.0.1", port: 3108, appOrigin: "http://127.0.0.1:5173",
      demoScenariosEnabled: true, sessionCookieName: "stajz_session", sessionCookieSecure: false, sessionTtlSeconds: 3600, logLevel: "silent" },
    identityRepository: identity, identityProvider: new ScenarioIdentityProvider(identity), routeModules: [
      createInternshipRoutes(db, { read: id => docs.readiness(id), readMany: ids => docs.readinessMany(ids), analysisJobs: id => docs.analysisJobsForApplication(id) }),
      createDocumentRoutes(db, { storage, scanner: { async scan() { return infected ? "infected" : "clean"; } }, queue }),
      createKnowledgeRoutes(db, { storage, scanner: { async scan() { return infected ? "infected" : "clean"; } } }),
    ] });
  try {
    const student = await login(app, "student-a");
    const otherStudent = await login(app, "student-b");
    const commission = await login(app, "commission-a");
    const otherCommission = await login(app, "commission-b");
    const admin = await login(app, "demo-admin");
    const headers = (session: Session, key?: string) => ({ cookie: session.cookie, "x-csrf-token": session.csrf,
      origin: "http://127.0.0.1:5173", ...(key ? { "idempotency-key": key } : {}) });
    const application = await app.inject({ method: "POST", url: "/api/v1/applications", headers: headers(student, randomUUID()), payload: {
      termId: "00000000-0000-4000-8000-000000000701", internshipType: "zorunlu_yaz",
      companyDraft: { name: `Sentetik belge testi ${randomUUID()}` }, plannedStartDate: "2027-07-01", plannedEndDate: "2027-07-30",
    } });
    expect(application.statusCode).toBe(201);
    const applicationId = application.json().id as string;
    const listPath = `/api/v1/applications/${applicationId}/documents`;
    const uploadFile = async (applicationDocumentType: string, filename: string, mime: string, bytes: Uint8Array, documentId?: string) => {
      const file = multipart({ applicationDocumentType, ...(documentId ? { documentId } : {}) }, filename, mime, bytes);
      return app.inject({ method: "POST", url: listPath, headers: { ...headers(student, randomUUID()),
        "content-type": `multipart/form-data; boundary=${file.boundary}` }, payload: file.payload });
    };
    const upload = await uploadFile("EK-1", "ek1.pdf", "application/pdf",
      buildSyntheticPdf({ pages: [[{ text: "Öğrenci adı: Sentetik Öğrenci", x: 60, y: 700 }]] }));
    expect(upload.statusCode).toBe(202);
    const documentId = upload.json().documentId as string;
    const versionId = upload.json().versionId as string;
    const analysisRunId = upload.json().analysisRunId as string;
    const analysisJobId = upload.json().analysisJobId as string;
    const finding: Finding = { id: randomUUID(), ruleId: "SYNTHETIC-01", ruleVersion: "1",
      document: { id: documentId, type: "pdf", version: 1 }, status: "pass", sourceType: "deterministic_rule",
      blocksSubmission: false, explanation: "Sentetik ve deterministik analiz.", location: { kind: "document" } };
    await docs.beginAnalysis(analysisRunId, analysisJobId);
    await docs.completeAnalysis(analysisRunId, [finding], false);
    return { app, db, docs, storage, directory, jobIds, student, otherStudent, commission, otherCommission, admin, headers,
      applicationId, listPath, documentId, versionId, analysisRunId, analysisJobId, finding, uploadFile, knowledgeRecords,
      setInfected(value: boolean) { infected = value; },
      async close() {
        for (const record of knowledgeRecords) {
          const { rows } = await db.pool.query(`SELECT kv.storage_object_id,so.bucket,so.storage_key FROM knowledge_versions kv
            LEFT JOIN storage_objects so ON so.id=kv.storage_object_id WHERE kv.id=$1`, [record.versionId]);
          await db.pool.query("DELETE FROM knowledge_chunks WHERE knowledge_version_id=$1", [record.versionId]);
          await db.pool.query("DELETE FROM knowledge_versions WHERE id=$1", [record.versionId]);
          await db.pool.query("DELETE FROM knowledge_documents WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM knowledge_versions WHERE knowledge_document_id=$1)", [record.documentId]);
          if (rows[0]?.storage_object_id) {
            await db.pool.query("DELETE FROM storage_objects WHERE id=$1", [rows[0].storage_object_id]);
            await storage.delete({ bucket: rows[0].bucket as string, key: rows[0].storage_key as string }).catch(() => undefined);
          }
        }
        await app.close(); await db.pool.end(); await rm(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await app.close();
    await db.pool.end();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
async function withHarness(work: (h: Awaited<ReturnType<typeof createHarness>>) => Promise<void>) {
  const h = await createHarness();
  try { await work(h); }
  finally { await h.close(); }
}

suite.sequential("belge API ve PostgreSQL", () => {
  it("kuyruk ve başarısız kuyruk kayıtlarında AI modunu yükleme ve yeniden deneme için saklar", async () => withHarness(async h => {
    const originalMode = process.env.AI_PROVIDER_MODE;
    try {
      for (const mode of ["disabled", "mock"] as const) {
        process.env.AI_PROVIDER_MODE = mode;
        const uploaded = await h.uploadFile("DESTEKLEYICI", `mode-${mode}.pdf`, "application/pdf",
          buildSyntheticPdf({ pages: [[{ text: `Sentetik ${mode}`, x: 30, y: 700 }]] }));
        const expected = mode;
        const jobPath = `/api/v1/analysis-jobs/${uploaded.json().analysisJobId}`;
        expect((await h.app.inject({ method: "GET", url: jobPath, headers: h.headers(h.student) })).json().aiExecution.mode).toBe(expected);
        const runId = uploaded.json().analysisRunId as string;
        await h.docs.markAnalysisFailed(runId, "Sentetik kuyruk hatası.");
        expect((await h.app.inject({ method: "GET", url: jobPath, headers: h.headers(h.student) })).json().aiExecution.mode).toBe(expected);

        const rerun = await h.app.inject({ method: "POST", url: `/api/v1/document-versions/${uploaded.json().versionId}/analysis-jobs`,
          headers: h.headers(h.student, randomUUID()), payload: { forceRerun: true, reason: "retry_after_error" } });
        expect(rerun.statusCode).toBe(202);
        const rerunJobPath = `/api/v1/analysis-jobs/${rerun.json().jobId}`;
        expect((await h.app.inject({ method: "GET", url: rerunJobPath, headers: h.headers(h.student) })).json().aiExecution.mode).toBe(expected);
        await h.docs.completeAnalysis(rerun.json().analysisRunId, [], false, undefined,
          { mode, isMock: mode === "mock", providerId: mode === "mock" ? "worker-provider" : null,
            modelId: mode === "mock" ? "worker-model" : null, modelVersion: mode === "mock" ? "worker-version" : null,
            taskProfileId: "worker-result", taskProfileVersion: "9" });
        const completed = await h.app.inject({ method: "GET", url: rerunJobPath, headers: h.headers(h.student) });
        expect(completed.json().aiExecution).toMatchObject({ taskProfileId: "worker-result", taskProfileVersion: "9" });
      }
    } finally {
      if (originalMode === undefined) delete process.env.AI_PROVIDER_MODE;
      else process.env.AI_PROVIDER_MODE = originalMode;
    }
  }));

  it("[AC-01-S1, AC-07-S1] yükleme, job, mock etiketi, ret sonrası sürüm ve depolama temizliğini doğrular", async () => withHarness(async h => {
    const supportFiles: Array<[string, string, Uint8Array]> = [
      ["support.pdf", "application/pdf", buildSyntheticPdf({ pages: [[{ text: "Sentetik PDF", x: 30, y: 700 }]] })],
      ["support.jpg", "image/jpeg", buildSyntheticJpeg(80, 80)],
      ["support.png", "image/png", buildSyntheticPng(80, 80)],
      ["support.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buildSyntheticDocx({ paragraphs: ["Sentetik DOCX"] })],
      ["support.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buildSyntheticXlsx({ sheets: [{ name: "Destek", cells: [{ ref: "A1", type: "inlineStr", value: "Sentetik XLSX" }] }] })],
    ];
    const accepted: Array<{ documentId: string; versionId: string; jobId: string }> = [];
    for (const [filename, mime, bytes] of supportFiles) {
      const response = await h.uploadFile("DESTEKLEYICI", filename, mime, bytes);
      expect(response.statusCode, filename).toBe(202);
      accepted.push({ documentId: response.json().documentId, versionId: response.json().versionId, jobId: response.json().analysisJobId });
    }
    expect(accepted).toHaveLength(5);
    const latestSupportRunId = (await h.db.pool.query("SELECT id FROM analysis_runs WHERE document_version_id=$1", [accepted.at(-1)!.versionId])).rows[0]?.id as string;
    await h.docs.completeAnalysis(latestSupportRunId, [], false);
    const supportFindings = await h.app.inject({ method: "GET", url: `/api/v1/document-versions/${accepted.at(-1)!.versionId}/findings`, headers: h.headers(h.student) });
    expect(supportFindings.json().items).toEqual([]);

    const before = {
      documents: Number((await h.db.pool.query("SELECT count(*)::int AS count FROM documents WHERE application_id=$1", [h.applicationId])).rows[0]?.count),
      versions: Number((await h.db.pool.query("SELECT count(*)::int AS count FROM document_versions dv JOIN documents d ON d.id=dv.document_id WHERE d.application_id=$1", [h.applicationId])).rows[0]?.count),
      objects: Number((await h.db.pool.query("SELECT count(*)::int AS count FROM storage_objects so JOIN document_versions dv ON dv.storage_object_id=so.id JOIN documents d ON d.id=dv.document_id WHERE d.application_id=$1", [h.applicationId])).rows[0]?.count),
      files: await storageFileCount(h.directory),
    };
    const rejected: Array<[string, Uint8Array]> = [
      ["old.xls", Buffer.from("legacy")], ["macro.docm", Buffer.from("macro")], ["macro.xlsm", Buffer.from("macro")],
      ["fake.xlsx", buildSyntheticPdf({ pages: [[{ text: "Sahte uzantı", x: 30, y: 700 }]] })], ["empty.pdf", new Uint8Array()],
      ["broken.pdf", Buffer.from("not a valid PDF")], ["bomb.docx", buildSyntheticDocx({ paragraphs: ["x".repeat(2_000_000)] })],
    ];
    for (const [filename, bytes] of rejected) {
      const response = await h.uploadFile("DESTEKLEYICI", filename, "application/octet-stream", bytes);
      expect(response.statusCode, filename).not.toBe(202);
    }
    expect(Number((await h.db.pool.query("SELECT count(*)::int AS count FROM documents WHERE application_id=$1", [h.applicationId])).rows[0]?.count)).toBe(before.documents);
    expect(Number((await h.db.pool.query("SELECT count(*)::int AS count FROM document_versions dv JOIN documents d ON d.id=dv.document_id WHERE d.application_id=$1", [h.applicationId])).rows[0]?.count)).toBe(before.versions);
    expect(Number((await h.db.pool.query("SELECT count(*)::int AS count FROM storage_objects so JOIN document_versions dv ON dv.storage_object_id=so.id JOIN documents d ON d.id=dv.document_id WHERE d.application_id=$1", [h.applicationId])).rows[0]?.count)).toBe(before.objects);
    expect(await storageFileCount(h.directory)).toBe(before.files);
  }));

  it("[AC-01-S2] sürüm geçmişini ve eski analiz sonucunun güncel sonucu ezememesini doğrular", async () => withHarness(async h => {
    const versionFindings = await h.app.inject({ method: "GET", url: `/api/v1/document-versions/${h.versionId}/findings`, headers: h.headers(h.student) });
    expect(versionFindings.json()).toMatchObject({ documentVersionId: h.versionId, isCurrentVersion: true,
      ruleSetVersionId: expect.any(String), items: [{ findingId: expect.any(String), ruleId: "SYNTHETIC-01",
        status: "pass", sourceType: "deterministic_rule", blocksSubmission: false, requiresHumanReview: false,
        summary: h.finding.explanation, recommendedAction: "İşlem gerekmiyor.", location: { kind: "document" } }] });
    expect(versionFindings.json().items[0]).not.toHaveProperty("finding");
    expect((await h.app.inject({ method: "GET", url: `/api/v1/document-versions/${h.versionId}/findings?status=pass`, headers: h.headers(h.student) })).json().items).toHaveLength(1);
    expect((await h.app.inject({ method: "GET", url: `/api/v1/document-versions/${h.versionId}/findings?sourceType=deterministic_rule`, headers: h.headers(h.student) })).json().items).toHaveLength(1);
    expect((await h.app.inject({ method: "GET", url: `/api/v1/document-versions/${h.versionId}/findings?status=issue`, headers: h.headers(h.student) })).json().items).toEqual([]);
    expect((await h.app.inject({ method: "GET", url: `/api/v1/document-versions/${h.versionId}/findings?sourceType=ai`, headers: h.headers(h.student) })).json().items).toEqual([]);
    const appFindings = await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}/findings`, headers: h.headers(h.student) });
    expect(appFindings.json()).toMatchObject({ applicationId: h.applicationId, allDocumentsAnalyzed: true, canSubmit: true,
      blockingIssues: [], aiWarnings: [], uncertainItems: [], technicalErrors: [], aiExecutionSummary: expect.anything() });
    expect(appFindings.json()).not.toHaveProperty("items");
    expect(appFindings.json().documents[0]).not.toHaveProperty("findings");
    const detail = await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}`, headers: h.headers(h.student) });
    expect(appFindings.json().canSubmit).toBe(detail.json().canSubmit);

    const missingReason = await h.app.inject({ method: "POST", url: `/api/v1/document-versions/${h.versionId}/analysis-jobs`,
      headers: h.headers(h.student, randomUUID()), payload: { forceRerun: true } });
    expect(missingReason.statusCode).toBe(422);
    const noRunDocumentId = randomUUID();
    const noRunVersionId = randomUUID();
    const noRunStorageId = randomUUID();
    const studentUserId = (await h.db.pool.query("SELECT id FROM users WHERE account_handle='student-a'")).rows[0]?.id as string;
    await h.db.pool.query("INSERT INTO storage_objects(id,bucket,storage_key,checksum,byte_size) VALUES($1,'local',$2,$3,15)", [noRunStorageId, randomUUID(), "0".repeat(64)]);
    await h.db.pool.query("INSERT INTO documents(id,application_id,application_document_type) VALUES($1,$2,'NO-RULE-TEST')", [noRunDocumentId, h.applicationId]);
    await h.db.pool.query(`INSERT INTO document_versions(id,document_id,version_number,storage_object_id,sha256,document_type,mime_type,byte_size,file_name_safe,scan_status,is_current,uploaded_by_user_id)
      VALUES($1,$2,1,$3,$4,'pdf','application/pdf',15,'no-analysis.pdf','clean',true,$5)`, [noRunVersionId, noRunDocumentId, noRunStorageId, "0".repeat(64), studentUserId]);
    await h.db.pool.query("UPDATE documents SET current_version_id=$2 WHERE id=$1", [noRunDocumentId, noRunVersionId]);
    const noRunFindings = await h.app.inject({ method: "GET", url: `/api/v1/document-versions/${noRunVersionId}/findings`, headers: h.headers(h.student) });
    expect(noRunFindings.json()).toEqual({ documentVersionId: noRunVersionId, isCurrentVersion: true,
      ruleSetVersionId: appFindings.json().ruleSetVersionId, items: [] });
    await h.db.pool.query("UPDATE document_versions SET is_current=false WHERE id=$1", [noRunVersionId]);
    await h.db.pool.query("UPDATE documents SET current_version_id=NULL WHERE id=$1", [noRunDocumentId]);

    const next = await h.uploadFile("EK-1", "ek1-v2.pdf", "application/pdf",
      buildSyntheticPdf({ pages: [[{ text: "Güncel sürüm", x: 60, y: 700 }]] }), h.documentId);
    expect(next.statusCode).toBe(202);
    const currentVersionId = next.json().versionId as string;
    const currentRunId = next.json().analysisRunId as string;
    const documentsDuringAnalysis = await h.app.inject({ method: "GET", url: h.listPath, headers: h.headers(h.student) });
    const currentDocument = documentsDuringAnalysis.json().items.find((item: { documentId: string }) => item.documentId === h.documentId);
    expect(currentDocument.versions.find((item: { versionId: string }) => item.versionId === currentVersionId)).toMatchObject({
      analysisStatus: "queued", activeJobId: expect.any(String),
    });
    const duringUploadAnalysis = await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}`, headers: h.headers(h.student) });
    expect(duringUploadAnalysis.json().documentsSummary).toContainEqual(expect.objectContaining({ currentVersionId, analysisStatus: "queued" }));
    const currentFinding: Finding = { ...h.finding, id: randomUUID(), ruleId: "CURRENT-V2",
      document: { id: h.documentId, type: "pdf", version: 2 }, explanation: "Güncel sürüm sonucu." };
    const lateOldFinding: Finding = { ...h.finding, id: randomUUID(), ruleId: "OLD-V1-LATE", status: "issue",
      blocksSubmission: true, explanation: "Eski sürümün geç sonucu." };
    await h.docs.completeAnalysis(currentRunId, [currentFinding], false);
    await h.docs.completeAnalysis(h.analysisRunId, [lateOldFinding], false);
    const summary = await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}/findings`, headers: h.headers(h.student) });
    expect(summary.json().documents).toContainEqual(expect.objectContaining({ documentId: h.documentId,
      documentVersionId: currentVersionId, latestAnalysisRunId: currentRunId }));
    expect(summary.json().blockingIssues.map((item: { ruleId: string }) => item.ruleId)).not.toContain("OLD-V1-LATE");
    expect((await h.app.inject({ method: "GET", url: `/api/v1/document-versions/${currentVersionId}/findings`, headers: h.headers(h.student) })).json().items.map((item: { ruleId: string }) => item.ruleId)).toContain("CURRENT-V2");

    const retryStart = await h.app.inject({ method: "POST", url: `/api/v1/document-versions/${currentVersionId}/analysis-jobs`,
      headers: h.headers(h.student, randomUUID()), payload: { forceRerun: true, reason: "retry_after_error" } });
    const retryRunId = retryStart.json().analysisRunId as string;
    const retryJobId = retryStart.json().jobId as string;
    await h.docs.failAnalysis(retryRunId, "Geçici sentetik hata.", true);
    expect((await h.db.pool.query("SELECT status,is_active FROM analysis_runs WHERE id=$1", [retryRunId])).rows[0]).toEqual({ status: "queued", is_active: true });
    expect((await h.app.inject({ method: "GET", url: `/api/v1/document-versions/${currentVersionId}/findings`, headers: h.headers(h.student) })).json().analysisRunId).toBe(currentRunId);
    const documentDuringRetry = await h.app.inject({ method: "GET", url: h.listPath, headers: h.headers(h.student) });
    const versionDuringRetry = documentDuringRetry.json().items.find((item: { documentId: string }) => item.documentId === h.documentId)
      .versions.find((item: { versionId: string }) => item.versionId === currentVersionId);
    expect(versionDuringRetry).toMatchObject({ analysisStatus: "queued", activeJobId: retryJobId, latestAnalysisRunId: currentRunId });
    expect(await h.docs.beginAnalysis(retryRunId, retryJobId)).toBe(true);
    await h.docs.completeAnalysis(retryRunId, [currentFinding], false);
    expect((await h.db.pool.query("SELECT status,is_active,is_latest_for_version FROM analysis_runs WHERE id=$1", [retryRunId])).rows[0]).toEqual({ status: "completed", is_active: false, is_latest_for_version: true });

    const permanentStart = await h.app.inject({ method: "POST", url: `/api/v1/document-versions/${h.versionId}/analysis-jobs`,
      headers: h.headers(h.student, randomUUID()), payload: { forceRerun: true, reason: "retry_after_error" } });
    const permanentRunId = permanentStart.json().analysisRunId as string;
    await h.docs.failAnalysis(permanentRunId, "Kalıcı sentetik hata.", false);
    expect(await h.docs.beginAnalysis(permanentRunId, "permanent-retry-job")).toBe(false);
    const technicalError = await h.app.inject({ method: "GET", url: `/api/v1/document-versions/${h.versionId}/findings`, headers: h.headers(h.student) });
    expect(technicalError.json().items).toMatchObject([{ status: "technical_error", sourceType: "system", blocksSubmission: false,
      requiresHumanReview: true, recommendedAction: expect.stringContaining("teknik bir sorun") }]);
    expect(technicalError.json().items[0].recommendedAction).not.toMatch(/öğrenc/i);

    const currentPermanentStart = await h.app.inject({ method: "POST", url: `/api/v1/document-versions/${currentVersionId}/analysis-jobs`,
      headers: h.headers(h.student, randomUUID()), payload: { forceRerun: true, reason: "retry_after_error" } });
    await h.docs.failAnalysis(currentPermanentStart.json().analysisRunId, "Kalıcı güncel sürüm hatası.", false);
    expect((await h.docs.readiness(h.applicationId)).technicalErrorCount).toBe(1);
    const applicationErrors = await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}/findings`, headers: h.headers(h.student) });
    expect(applicationErrors.json().technicalErrors).toMatchObject([{ status: "technical_error", sourceType: "system",
      recommendedAction: expect.stringContaining("teknik bir sorun") }]);
  }));

  it("EK-1 değerlerini analizle birlikte saklar, okuma anında karşılaştırır ve yalnız güncel sürümün sonucunu döndürür", async () => withHarness(async h => {
    const profile = (await h.app.inject({ method: "GET", url: "/api/v1/students/me/profile", headers: h.headers(h.student) })).json();
    const before = (await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}/findings`, headers: h.headers(h.student) })).json();
    expect(before.documentDifferences).toEqual([]);
    expect(before.documentSuggestions).toEqual([]);

    const detail = (await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}`, headers: h.headers(h.student) })).json();
    const edited = await h.app.inject({ method: "PATCH", url: `/api/v1/applications/${h.applicationId}`, headers: h.headers(h.student), payload: {
      expectedVersion: detail.version, companyDraft: { name: "Başvuru Firma A.Ş." }, plannedStartDate: "2027-07-01", plannedEndDate: "2027-08-01",
    } });
    expect(edited.statusCode).toBe(200);

    const rerun = await h.app.inject({ method: "POST", url: `/api/v1/document-versions/${h.versionId}/analysis-jobs`,
      headers: h.headers(h.student, randomUUID()), payload: { forceRerun: true, reason: "retry_after_error" } });
    expect(rerun.statusCode).toBe(202);
    const savedValues = {
      companyName: "Belgedeki Firma Limited Şirketi",
      internshipStart: "05.07.2027",
      internshipEnd: "02.08.2027",
      studentName: "Başka Sentetik Öğrenci",
      studentNumber: "999999999999",
    };
    await h.docs.completeAnalysis(rerun.json().analysisRunId, [], false, undefined, undefined, savedValues);
    const stored = (await h.db.pool.query("SELECT document_comparison_values FROM analysis_runs WHERE id=$1", [rerun.json().analysisRunId])).rows[0];
    expect(stored.document_comparison_values).toEqual(savedValues);

    const mismatch = await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}/findings`, headers: h.headers(h.student) });
    expect(mismatch.statusCode).toBe(200);
    expect(mismatch.json().documentDifferences.map((item: { field: string }) => item.field)).toEqual([
      "companyName", "internshipStart", "internshipEnd", "studentName", "studentNumber",
    ]);
    expect(mismatch.json().documentSuggestions).toEqual([
      { field: "companyName", value: savedValues.companyName },
      { field: "internshipStart", value: "2027-07-05" },
      { field: "internshipEnd", value: "2027-08-02" },
    ]);
    expect(mismatch.json().canSubmit).toBe(before.canSubmit);
    expect(mismatch.json().blockingIssues).toEqual(before.blockingIssues);
    expect(mismatch.json().aiWarnings).toEqual(before.aiWarnings);
    expect(mismatch.json().uncertainItems).toEqual(before.uncertainItems);
    expect(mismatch.json().technicalErrors).toEqual(before.technicalErrors);
    expect((await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}/findings`, headers: h.headers(h.otherStudent) })).statusCode).toBe(404);
    expect((await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}/findings`, headers: h.headers(h.otherCommission) })).statusCode).toBe(404);
    expect((await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}/findings`, headers: h.headers(h.admin) })).statusCode).toBe(403);

    const current = (await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}`, headers: h.headers(h.student) })).json();
    const corrected = await h.app.inject({ method: "PATCH", url: `/api/v1/applications/${h.applicationId}`, headers: h.headers(h.student), payload: {
      expectedVersion: current.version, companyDraft: { name: savedValues.companyName }, plannedStartDate: "2027-07-05", plannedEndDate: "2027-08-02",
    } });
    expect(corrected.statusCode).toBe(200);
    const matched = await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}/findings`, headers: h.headers(h.student) });
    expect(matched.json().documentDifferences.map((item: { field: string }) => item.field)).toEqual(["studentName", "studentNumber"]);
    expect(matched.json().documentSuggestions).toEqual([]);

    const replacement = await h.uploadFile("EK-1", "ek1-next.pdf", "application/pdf",
      buildSyntheticPdf({ pages: [[{ text: "Yeni sentetik sürüm", x: 40, y: 700 }]] }), h.documentId);
    const replacementValues = { ...savedValues, companyName: "Başka Firma", studentName: profile.fullName, studentNumber: profile.studentNumber };
    await h.docs.completeAnalysis(replacement.json().analysisRunId, [], false, undefined, undefined, replacementValues);
    const newest = await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}/findings`, headers: h.headers(h.student) });
    expect(newest.json().documentDifferences).toEqual([
      expect.objectContaining({ field: "companyName", documentValue: "Başka Firma", documentVersionId: replacement.json().versionId }),
    ]);
    const newestDetail = (await h.app.inject({ method: "GET", url: `/api/v1/applications/${h.applicationId}`, headers: h.headers(h.student) })).json();
    const submitted = await h.app.inject({ method: "POST", url: `/api/v1/applications/${h.applicationId}/submit`,
      headers: h.headers(h.student, randomUUID()), payload: { expectedVersion: newestDetail.version, acknowledgeAiWarnings: true } });
    expect([200, 202]).toContain(submitted.statusCode);
    expect(submitted.json().status).toBe("GONDERILDI");
  }));

  it("yönetici bilgi belgesi rolünü erken denetler ve kayıtları tek transaction'da oluşturur", async () => withHarness(async h => {
    const unauthorized = await h.app.inject({ method: "POST", url: "/api/v1/admin/knowledge/documents",
      headers: { ...h.headers(h.student), "content-type": "multipart/form-data; boundary=unparsed-denied" }, payload: Buffer.from("must not be parsed") });
    expect(unauthorized.statusCode).toBe(403);
    const input = { docType: "synthetic-guide", title: `Sentetik dosya rehberi ${randomUUID()}`,
      effectiveFrom: "2026-09-01", sourceRef: "SYNTHETIC-REFERENCE", status: "draft" };
    const objectCountBefore = Number((await h.db.pool.query("SELECT count(*)::int AS count FROM storage_objects")).rows[0]?.count);
    const fileCountBefore = await storageFileCount(h.directory);
    const missingDocument = multipart({ metadata: JSON.stringify({ ...input, knowledgeDocId: randomUUID() }) }, "orphan-check.pdf", "application/pdf",
      buildSyntheticPdf({ pages: [[{ text: "Transaction rollback", x: 60, y: 700 }]] }));
    const failed = await h.app.inject({ method: "POST", url: "/api/v1/admin/knowledge/documents",
      headers: { ...h.headers(h.admin), "content-type": `multipart/form-data; boundary=${missingDocument.boundary}` }, payload: missingDocument.payload });
    expect(failed.statusCode).toBe(404);
    expect(Number((await h.db.pool.query("SELECT count(*)::int AS count FROM storage_objects")).rows[0]?.count)).toBe(objectCountBefore);
    expect(await storageFileCount(h.directory)).toBe(fileCountBefore);

    const valid = multipart({ metadata: JSON.stringify(input) }, "guide.pdf", "application/pdf",
      buildSyntheticPdf({ pages: [[{ text: "Section 1: Synthetic document upload example", x: 60, y: 700 }]] }));
    const created = await h.app.inject({ method: "POST", url: "/api/v1/admin/knowledge/documents",
      headers: { ...h.headers(h.admin), "content-type": `multipart/form-data; boundary=${valid.boundary}` }, payload: valid.payload });
    expect(created.statusCode).toBe(201);
    h.knowledgeRecords.push({ documentId: created.json().knowledgeDocId as string, versionId: created.json().versionId as string });
    const versionId = created.json().versionId as string;
    expect((await h.db.pool.query("SELECT storage_object_id FROM knowledge_versions WHERE id=$1", [versionId])).rows[0]?.storage_object_id).toBeTruthy();
    expect((await h.db.pool.query("SELECT content_text FROM knowledge_chunks WHERE knowledge_version_id=$1", [versionId])).rows[0]?.content_text).toContain("Synthetic document upload example");
    const unreadable = multipart({ metadata: JSON.stringify({ ...input, title: `Okunamayan ${randomUUID()}`, status: "published" }) }, "blank.pdf", "application/pdf", buildSyntheticPdf({ pages: [[]] }));
    const unreadableResponse = await h.app.inject({ method: "POST", url: "/api/v1/admin/knowledge/documents",
      headers: { ...h.headers(h.admin), "content-type": `multipart/form-data; boundary=${unreadable.boundary}` }, payload: unreadable.payload });
    expect(unreadableResponse.statusCode).toBe(422);
  }));

  it("gönderimde güncel analizleri döndürür ve analiz yetkisini başvuru durumu içinde uygular", async () => withHarness(async h => {
    const submitted = await h.app.inject({ method: "POST", url: `/api/v1/applications/${h.applicationId}/submit`,
      headers: h.headers(h.student, randomUUID()), payload: { expectedVersion: 1 } });
    expect(submitted.statusCode).toBe(200);
    expect(submitted.json().analysisJobs).toEqual([{ documentId: h.documentId, documentVersionId: h.versionId,
      jobId: h.analysisJobId, status: "completed", reused: true }]);
    const submittedStart = await h.app.inject({ method: "POST", url: `/api/v1/document-versions/${h.versionId}/analysis-jobs`,
      headers: h.headers(h.student, randomUUID()), payload: {} });
    expect(submittedStart.statusCode).toBe(409);
    expect(submittedStart.json().error.code).toBe("APPLICATION_NOT_EDITABLE");

    for (const finalizedStatus of ["ONAYLANDI", "REDDEDILDI", "IPTAL_EDILDI"]) {
      await h.db.pool.query("UPDATE internship_applications SET status=$2 WHERE id=$1", [h.applicationId, finalizedStatus]);
      for (const session of [h.student, h.commission]) {
        const response = await h.app.inject({ method: "POST", url: `/api/v1/document-versions/${h.versionId}/analysis-jobs`,
          headers: h.headers(session, randomUUID()), payload: { forceRerun: true, reason: "retry_after_error" } });
        expect(response.statusCode).toBe(409);
        expect(response.json().error.code).toBe("APPLICATION_FINALIZED");
      }
    }
    for (const session of [h.otherStudent, h.otherCommission, h.admin]) {
      const response = await h.app.inject({ method: "POST", url: `/api/v1/document-versions/${h.versionId}/analysis-jobs`,
        headers: h.headers(session, randomUUID()), payload: {} });
      expect(response.statusCode).toBe(session === h.admin ? 403 : 404);
    }
  }));
});
