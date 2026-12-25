import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDatabase } from "../../packages/adapters/postgres/src/database.js";
import { buildSyntheticPdf } from "../../packages/adapters/documents/src/test-helpers.js";
import { describe, expect, it } from "vitest";

const databaseUrl = process.env.TEST_DATABASE_URL;
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
if (!databaseUrl) console.warn("[NOT_RUN] API/worker connection-loss scenario requires TEST_DATABASE_URL.");
const postgresSuite = describe.skipIf(!databaseUrl);

type ManagedProcess = { child: ChildProcess; name: string; output: string };

function setCookieHeader(response: Response, name: string): string {
  const value = response.headers.getSetCookie().find((item) => item.startsWith(`${name}=`));
  if (!value) throw new Error(`${name} cookie was not set.`);
  return value.split(";", 1)[0] ?? "";
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") return reject(new Error("Could not allocate a test port."));
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

function start(name: string, executable: string, cwd: string, environment: NodeJS.ProcessEnv): ManagedProcess {
  const child = spawn(executable, ["src/server.ts"], {
    cwd,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  const managed: ManagedProcess = { child, name, output: "" };
  const append = (chunk: Buffer) => { managed.output = `${managed.output}${chunk.toString("utf8")}`.slice(-4_000); };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  return managed;
}

async function stop(managed: ManagedProcess): Promise<void> {
  const child = managed.child;
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try {
    if (process.platform === "win32") child.kill("SIGTERM");
    else process.kill(-child.pid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  const finished = await Promise.race([exited.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5_000))]);
  if (!finished) {
    try {
      if (process.platform === "win32") child.kill("SIGKILL");
      else process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
    await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 2_000))]);
  }
}

async function waitForApi(baseUrl: string, processes: readonly ManagedProcess[]): Promise<void> {
  await expect.poll(async () => {
    const exited = processes.find(({ child }) => child.exitCode !== null || child.signalCode !== null);
    if (exited) throw new Error(`${exited.name} exited early: ${exited.output}`);
    try {
      const response = await fetch(`${baseUrl}/api/v1/auth/scenario-accounts`);
      return response.status;
    } catch {
      return 0;
    }
  }, { timeout: 30_000, interval: 100 }).toBe(200);
}

function validDocument(marker: string): Buffer {
  const lines = [
    "document.code=EK-1", "student.number=202313709999", "student.name=Deneme Öğrenci",
    "student.national_id=10000000146", "student.email=ogrenci@example.test", "student.phone=0500 000 00 00",
    `company.name=${marker}`, "company.activity_area=Yazılım geliştirme", "company.phone=0200 000 00 00",
    "company.email=firma@example.test", "company.employee_count=50", "company.engineer_info=2 (Bilgisayar Mühendisi)",
    "internship.abroad=H", "internship.start=17.08.2026", "internship.end=11.09.2026", "internship.saturday=H",
    "internship.paid=H", "authority.name=Örnek Yetkili", "authority.title=Yazılım Müdürü",
    "authority.email=yetkili@example.test", "authority.phone=0500 000 00 01", "student.approval_date=08.07.2026",
    "internship.days=Yaz stajı, 20 gün",
  ];
  return Buffer.from(buildSyntheticPdf({ pages: [lines.map((text, index) => ({ text, x: 40, y: 760 - index * 20 }))] }));
}

postgresSuite("real API and worker connection-loss regression", () => {
  it("survives repeated backend termination under concurrent routes and finishes one application flow once", async () => {
    const database = createDatabase(databaseUrl!);
    const currentName = (await database.pool.query("SELECT current_database() AS name")).rows[0]?.name as string;
    expect(currentName).toMatch(/^stajz_test_/);
    await database.pool.end();

    const port = await freePort();
    const origin = `http://127.0.0.1:${port + 1}`;
    const baseUrl = `http://127.0.0.1:${port}`;
    const storageDirectory = await mkdtemp(join(tmpdir(), "stajz-g13p01-connection-") );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "test",
      API_HOST: "127.0.0.1",
      API_PORT: String(port),
      APP_ORIGIN: origin,
      DATABASE_URL: databaseUrl,
      TEST_DATABASE_URL: databaseUrl,
      DEMO_SCENARIOS_ENABLED: "true",
      DOCUMENT_SCAN_MODE: "mock",
      DOCUMENT_STORAGE_DRIVER: "local",
      DOCUMENT_STORAGE_DIR: storageDirectory,
      AI_PROVIDER_MODE: "mock",
      SESSION_COOKIE_SECURE: "false",
      LOG_LEVEL: "silent",
    };
    const processes = [
      start("worker", join(repoRoot, "apps/worker/node_modules/.bin/tsx"), join(repoRoot, "apps/worker"), env),
      start("API", join(repoRoot, "apps/api/node_modules/.bin/tsx"), join(repoRoot, "apps/api"), env),
    ];
    const control = createDatabase(databaseUrl!);
    try {
      await waitForApi(baseUrl, processes);
      console.info("[AC-08-S1] API and worker processes ready for disconnect pressure.");
      const csrfResponse = await fetch(`${baseUrl}/api/v1/auth/csrf`);
      const csrfToken = ((await csrfResponse.json()) as { csrfToken: string }).csrfToken;
      const csrfCookie = setCookieHeader(csrfResponse, "stajz_login_csrf");
      const loginResponse = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { cookie: csrfCookie, "x-csrf-token": csrfToken, origin, "content-type": "application/json" },
        body: JSON.stringify({ accountHandle: "student-a" }),
      });
      expect(loginResponse.status).toBe(200);
      const sessionCookie = setCookieHeader(loginResponse, "stajz_session");
      const session = (await loginResponse.json()) as { csrfToken: string };
      const headers = { cookie: sessionCookie, "x-csrf-token": session.csrfToken, origin, "content-type": "application/json" };

      const marker = `G13-LOSS-${randomUUID()}`;
      const applications = await Promise.all(Array.from({ length: 3 }, (_, index) =>
        fetch(`${baseUrl}/api/v1/applications`, {
          method: "POST",
          headers: { ...headers, "idempotency-key": randomUUID() },
          body: JSON.stringify({
            termId: "00000000-0000-4000-8000-000000000701",
            internshipType: "zorunlu_yaz",
            companyDraft: { name: `${marker}-${index}` },
            plannedStartDate: "2027-07-01",
            plannedEndDate: "2027-07-30",
          }),
        }),
      ));
      expect(applications.map((response) => response.status)).toEqual([201, 201, 201]);
      const applicationIds = await Promise.all(applications.map(async (response) => (await response.json()).id as string));

      const uploads = await Promise.all(applicationIds.map(async (applicationId, index) => {
        const form = new FormData();
        form.set("applicationDocumentType", "EK-1");
        const documentBytes = validDocument(`${marker}-${index}`);
        const blobBuffer = new ArrayBuffer(documentBytes.byteLength);
        new Uint8Array(blobBuffer).set(documentBytes);
        form.set("file", new Blob([blobBuffer], { type: "application/pdf" }), `load-${index}.pdf`);
        return await fetch(`${baseUrl}/api/v1/applications/${applicationId}/documents`, {
          method: "POST",
          headers: { cookie: sessionCookie, "x-csrf-token": session.csrfToken, origin, "idempotency-key": randomUUID() },
          body: form,
        });
      }));
      expect(uploads.map((response) => response.status)).toEqual([202, 202, 202]);
      const uploaded = await Promise.all(uploads.map((response) => response.json() as Promise<{ analysisJobId: string }>));
      console.info("[AC-08-S1] concurrent synthetic uploads enqueued before backend termination.");

      const apiBlocker = await control.pool.connect();
      await apiBlocker.query("BEGIN");
      await apiBlocker.query("LOCK TABLE internship_applications IN ACCESS EXCLUSIVE MODE");
      const blockedApiRequest = fetch(`${baseUrl}/api/v1/applications/${applicationIds[0]}`, {
        headers: { cookie: sessionCookie }, signal: AbortSignal.timeout(10_000),
      });
      const apiWait = await expect.poll(async () => {
        const result = await control.pool.query<{ pid: number }>(`SELECT pid FROM pg_stat_activity
          WHERE application_name='stajz_api' AND wait_event_type='Lock' AND state='active'
          AND query LIKE '%internship_applications%' ORDER BY query_start LIMIT 1`);
        return result.rows[0]?.pid;
      }, { timeout: 10_000, interval: 25 }).toBeTypeOf("number");
      void apiWait;
      const apiPidResult = await control.pool.query<{ pid: number }>(`SELECT pid FROM pg_stat_activity
        WHERE application_name='stajz_api' AND wait_event_type='Lock' AND state='active'
        AND query LIKE '%internship_applications%' ORDER BY query_start LIMIT 1`);
      const apiPid = apiPidResult.rows[0]?.pid;
      expect(apiPid).toBeDefined();
      expect((await control.pool.query("SELECT pg_terminate_backend($1) AS terminated", [apiPid])).rows[0]?.terminated).toBe(true);
      await apiBlocker.query("ROLLBACK").catch(() => undefined);
      apiBlocker.release();
      const apiResponse = await blockedApiRequest;
      expect(apiResponse.status).toBe(500);

      const workerBlocker = await control.pool.connect();
      await workerBlocker.query("BEGIN");
      await workerBlocker.query("LOCK TABLE analysis_runs IN SHARE MODE");
      const workerPidResult = await expect.poll(async () => {
        const result = await control.pool.query<{ pid: number }>(`SELECT pid FROM pg_stat_activity
          WHERE application_name='stajz_worker' AND wait_event_type='Lock' AND state='active'
          AND query LIKE '%analysis_runs%' ORDER BY query_start LIMIT 1`);
        return result.rows[0]?.pid;
      }, { timeout: 20_000, interval: 25 }).toBeTypeOf("number");
      void workerPidResult;
      const workerPid = (await control.pool.query<{ pid: number }>(`SELECT pid FROM pg_stat_activity
        WHERE application_name='stajz_worker' AND wait_event_type='Lock' AND state='active'
        AND query LIKE '%analysis_runs%' ORDER BY query_start LIMIT 1`)).rows[0]?.pid;
      expect(workerPid).toBeDefined();
      expect((await control.pool.query("SELECT pg_terminate_backend($1) AS terminated", [workerPid])).rows[0]?.terminated).toBe(true);
      await workerBlocker.query("ROLLBACK");
      workerBlocker.release();

      console.info("[AC-08-S1] terminated confirmed lock-waiting API and worker pool backends.");

      const healthy = await fetch(`${baseUrl}/api/v1/auth/scenario-accounts`);
      expect(healthy.status).toBe(200);
      await expect.poll(async () => {
        const result = await control.pool.query(
          "SELECT count(*)::int AS completed FROM analysis_runs WHERE background_job_id=ANY($1::text[]) AND status='completed'",
          [uploaded.map((entry) => entry.analysisJobId)],
        );
        return result.rows[0]?.completed ?? 0;
      }, { timeout: 30_000, interval: 100 }).toBe(3);

      const submit = await fetch(`${baseUrl}/api/v1/applications/${applicationIds[0]}/submit`, {
        method: "POST",
        headers: { ...headers, "idempotency-key": randomUUID() },
        body: JSON.stringify({ expectedVersion: 1, acknowledgeAiWarnings: true }),
      });
      expect(submit.status).toBe(200);
      await expect.poll(async () => {
        const result = await control.pool.query("SELECT status FROM internship_applications WHERE id=$1", [applicationIds[0]]);
        return result.rows[0]?.status;
      }, { timeout: 30_000, interval: 100 }).toBe("KOMISYON_INCELEMESINDE");
      console.info("[AC-08-S1] all document jobs and application status transitions recovered.");

      const counts = await control.pool.query(
        `SELECT e.transition_id,count(*)::int AS count FROM application_status_events e
         WHERE e.application_id=$1 GROUP BY e.transition_id ORDER BY e.transition_id`,
        [applicationIds[0]],
      );
      expect(counts.rows).toContainEqual({ transition_id: "T00", count: 1 });
      expect(counts.rows).toContainEqual({ transition_id: "T02", count: 1 });
      expect(counts.rows).toContainEqual({ transition_id: "T04", count: 1 });
      expect(counts.rows).toContainEqual({ transition_id: "T05", count: 1 });
      const loginCsrf = await fetch(`${baseUrl}/api/v1/auth/csrf`);
      const commissionCsrf = (await loginCsrf.json() as { csrfToken: string }).csrfToken;
      const commissionCookie = setCookieHeader(loginCsrf, "stajz_login_csrf");
      const commissionLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { cookie: commissionCookie, "x-csrf-token": commissionCsrf, origin, "content-type": "application/json" },
        body: JSON.stringify({ accountHandle: "commission-a" }),
      });
      expect(commissionLogin.status).toBe(200);
      const commissionSession = (await commissionLogin.json()) as { csrfToken: string };
      const commissionCookieValue = setCookieHeader(commissionLogin, "stajz_session");
      const detail = await fetch(`${baseUrl}/api/v1/applications/${applicationIds[0]}`, { headers: { cookie: commissionCookieValue } });
      expect(detail.status).toBe(200);
      const review = await detail.json() as { version: number; documentsSummary: Array<{ documentId: string; currentVersionId: string }> };
      const key = randomUUID();
      const decide = () => fetch(`${baseUrl}/api/v1/commission/applications/${applicationIds[0]}/decision`, {
        method: "POST",
        headers: {
          cookie: commissionCookieValue,
          "x-csrf-token": commissionSession.csrfToken,
          origin,
          "content-type": "application/json",
          "idempotency-key": key,
        },
        body: JSON.stringify({
          expectedVersion: review.version,
          expectedDocumentVersions: review.documentsSummary.map((item) => ({ documentId: item.documentId, versionId: item.currentVersionId })),
          decision: "approve",
          reason: "Tek bağlantı kesintisi sonrası tek karar.",
        }),
      });
      const decisions = await Promise.all([decide(), decide()]);
      expect(decisions.map((response) => response.status)).toEqual([200, 200]);
      expect(decisions.filter((response) => response.headers.get("idempotent-replayed") === "true")).toHaveLength(1);
      const decisionCount = await control.pool.query("SELECT count(*)::int AS count FROM review_decisions WHERE application_id=$1", [applicationIds[0]]);
      expect(decisionCount.rows[0]?.count).toBe(1);
      const finalEvents = await control.pool.query(
        "SELECT count(*)::int AS count FROM application_status_events WHERE application_id=$1 AND transition_id='T09'",
        [applicationIds[0]],
      );
      expect(finalEvents.rows[0]?.count).toBe(1);
      const notifications = await control.pool.query(
        `SELECT recipient_user_id,status_event_id,count(*)::int AS count FROM notifications
         WHERE target_id=$1 GROUP BY recipient_user_id,status_event_id HAVING count(*)>1`,
        [applicationIds[0]],
      );
      expect(notifications.rows).toEqual([]);
      console.info("[AC-08-S1] idempotent review persisted one decision and no duplicate notification.");
    } finally {
      await control.pool.end();
      for (const managed of [...processes].reverse()) await stop(managed);
      await rm(storageDirectory, { recursive: true, force: true });
    }
  }, 90_000);
});
