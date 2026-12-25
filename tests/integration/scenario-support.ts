import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalDocumentStorage, createMockMalwareScanner } from "../../packages/adapters/documents/src/storage.js";
import { createAppChatProviderFromEnv } from "../../packages/adapters/ai/src/config.js";
import { buildSyntheticPdf } from "../../packages/adapters/documents/src/test-helpers.js";
import { createDatabase, PostgresDocumentsRepository, PostgresIdentityRepository } from "../../packages/adapters/postgres/src/index.js";
import { ScenarioIdentityProvider } from "../../packages/modules/identity/src/index.js";
import { buildApiApp } from "../../apps/api/src/app.js";
import { createChatRoutes } from "../../apps/api/src/routes/chat.js";
import { createCommissionRoutes } from "../../apps/api/src/routes/commission.js";
import { createDocumentRoutes } from "../../apps/api/src/routes/documents.js";
import { createInternshipRoutes } from "../../apps/api/src/routes/internships.js";
import { createKnowledgeRoutes } from "../../apps/api/src/routes/knowledge.js";
import { createNotificationRoutes } from "../../apps/api/src/routes/notifications.js";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
export const APP_ORIGIN = "http://127.0.0.1:5213";
export const ACTIVE_TERM_ID = "00000000-0000-4000-8000-000000000701";

export type Session = { cookie: string; csrfToken: string; userId: string };
export type RouteRegistration = { method: string; url: string };
export type ScenarioHarness = Awaited<ReturnType<typeof createScenarioHarness>>;

function cookie(headers: Record<string, unknown>, name: string): string {
  const raw = headers["set-cookie"];
  const entries = Array.isArray(raw) ? raw : [raw];
  const value = entries.find((entry) => typeof entry === "string" && entry.startsWith(`${name}=`));
  if (typeof value !== "string") throw new Error(`${name} cookie missing`);
  return value.split(";", 1)[0] ?? "";
}

export async function login(app: ReturnType<typeof buildApiApp>, accountHandle: string): Promise<Session> {
  const csrf = await app.inject({ method: "GET", url: "/api/v1/auth/csrf" });
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: {
      cookie: cookie(csrf.headers, "stajz_login_csrf"),
      "x-csrf-token": csrf.json().csrfToken as string,
      origin: APP_ORIGIN,
    },
    payload: { accountHandle },
  });
  if (response.statusCode !== 200) throw new Error(`Scenario login failed for ${accountHandle}: ${response.statusCode}`);
  return {
    cookie: cookie(response.headers, "stajz_session"),
    csrfToken: response.json().csrfToken as string,
    userId: response.json().user.id as string,
  };
}

export function headers(session: Session, key?: string): Record<string, string> {
  return {
    cookie: session.cookie,
    "x-csrf-token": session.csrfToken,
    origin: APP_ORIGIN,
    ...(key === undefined ? {} : { "idempotency-key": key }),
  };
}

export async function createScenarioHarness() {
  if (!TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is required for this PostgreSQL scenario.");
  const database = createDatabase(TEST_DATABASE_URL);
  const currentName = (await database.pool.query("SELECT current_database() AS name")).rows[0]?.name as string;
  if (!currentName.startsWith("stajz_test_")) {
    await database.pool.end();
    throw new Error("Scenario tests may use only a stajz_test_ database.");
  }

  const directory = await mkdtemp(join(tmpdir(), "stajz-g13p01-"));
  const storage = new LocalDocumentStorage(directory);
  const scanner = createMockMalwareScanner();
  const identityRepository = new PostgresIdentityRepository(database.db);
  const documents = new PostgresDocumentsRepository(database.pool);
  const queue = { async enqueue(runId: string) { return `scenario-job-${runId}-${randomUUID()}`; } };
  const chatProvider = createAppChatProviderFromEnv({ AI_PROVIDER_MODE: "mock" });
  const registeredRoutes: RouteRegistration[] = [];
  const app = buildApiApp({
    config: {
      nodeEnv: "test",
      host: "127.0.0.1",
      port: 0,
      appOrigin: APP_ORIGIN,
      demoScenariosEnabled: true,
      sessionCookieName: "stajz_session",
      sessionCookieSecure: false,
      sessionTtlSeconds: 3_600,
      logLevel: "silent",
      documentScanMode: "mock",
      documentStorageDriver: "local",
      documentStorageDirectory: directory,
    },
    identityRepository,
    identityProvider: new ScenarioIdentityProvider(identityRepository),
    onRouteRegistered: (route) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      for (const method of methods) registeredRoutes.push({ method, url: route.url });
    },
    routeModules: [
      createInternshipRoutes(database, {
        read: (id) => documents.readiness(id),
        readMany: (ids) => documents.readinessMany(ids),
        analysisJobs: (id) => documents.analysisJobsForApplication(id),
      }),
      createCommissionRoutes(database),
      createNotificationRoutes(database),
      createDocumentRoutes(database, { storage, scanner, queue }),
      createKnowledgeRoutes(database, { storage, scanner }),
      createChatRoutes(database, {
        ...(chatProvider.chatPort === undefined ? {} : { chatPort: chatProvider.chatPort }),
        taskProfile: chatProvider.taskProfile,
      }),
    ],
  });
  await app.ready();

  return {
    app,
    database,
    storage,
    directory,
    registeredRoutes,
    async close() {
      await app.close();
      await database.pool.end();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

export async function createDraft(app: ReturnType<typeof buildApiApp>, session: Session, marker: string): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/applications",
    headers: headers(session, randomUUID()),
    payload: {
      termId: ACTIVE_TERM_ID,
      internshipType: "zorunlu_yaz",
      companyDraft: { name: marker },
      plannedStartDate: "2027-07-01",
      plannedEndDate: "2027-07-30",
    },
  });
  if (response.statusCode !== 201) throw new Error(`Draft creation failed: ${response.statusCode} ${response.body}`);
  return response.json().id as string;
}

export function buildPdfMultipart(marker: string, applicationDocumentType = "EK-1") {
  const boundary = `stajz-${randomUUID()}`;
  const bytes = buildSyntheticPdf({ pages: [[{ text: `Firma: ${marker}`, x: 60, y: 700 }]] });
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="applicationDocumentType"\r\n\r\n${applicationDocumentType}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sentetik.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
    Buffer.from(bytes),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { boundary, bytes, payload };
}

export async function uploadDocument(
  app: ReturnType<typeof buildApiApp>,
  session: Session,
  applicationId: string,
  marker: string,
) {
  const multipart = buildPdfMultipart(marker);
  const response = await app.inject({
    method: "POST",
    url: `/api/v1/applications/${applicationId}/documents`,
    headers: {
      ...headers(session, randomUUID()),
      "content-type": `multipart/form-data; boundary=${multipart.boundary}`,
    },
    payload: multipart.payload,
  });
  if (response.statusCode !== 202) throw new Error(`Document upload failed: ${response.statusCode} ${response.body}`);
  return { ...response.json(), bytes: multipart.bytes } as {
    documentId: string;
    versionId: string;
    analysisRunId: string;
    analysisJobId: string;
    bytes: Uint8Array;
  };
}

export function parseSse(body: string): Array<{ event: string; data: Record<string, unknown> }> {
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const frame of body.split("\n\n")) {
    const event = /^event: (.+)$/m.exec(frame)?.[1];
    const data = /^data: (.+)$/m.exec(frame)?.[1];
    if (event && data) events.push({ event, data: JSON.parse(data) as Record<string, unknown> });
  }
  return events;
}
