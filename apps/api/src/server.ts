import "dotenv/config";
import { createAppChatProviderFromEnv } from "@stajz/adapter-ai";
import { PgBoss } from "pg-boss";
import { createDocumentStorage, createMockMalwareScanner } from "@stajz/adapter-documents";
import { createDatabase, DOCUMENT_ANALYSIS_QUEUE_OPTIONS, PgBossDocumentAnalysisQueue, PostgresDocumentsRepository, PostgresIdentityRepository, PostgresInternshipsTransaction } from "@stajz/postgres";
import type { InternshipsTransaction } from "@stajz/internships";
import { ScenarioIdentityProvider } from "@stajz/identity";
import { buildApiApp } from "./app.js";
import { readApiConfig } from "./config.js";
import { createCommissionRoutes } from "./routes/commission.js";
import { createNotificationRoutes } from "./routes/notifications.js";
import { createChatRoutes } from "./routes/chat.js";
import { createInternshipRoutes } from "./routes/internships.js";
import { createDocumentRoutes } from "./routes/documents.js";
import { createKnowledgeRoutes } from "./routes/knowledge.js";

const config = readApiConfig();
const chatProvider = createAppChatProviderFromEnv();
const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl.length === 0) throw new Error("DATABASE_URL zorunludur.");

const database = createDatabase(databaseUrl, "stajz_api");
const { db, pool } = database;
const identityRepository = new PostgresIdentityRepository(db);
const identityProvider = new ScenarioIdentityProvider(identityRepository);
const documentRepository = new PostgresDocumentsRepository(pool);
const documentStorage = createDocumentStorage(process.env);
const scanner = config.documentScanMode === "mock" && config.nodeEnv !== "production" ? createMockMalwareScanner() : undefined;
const analysisBoss = new PgBoss({ connectionString: databaseUrl });
analysisBoss.on("error", (error: Error & { code?: string }) => {
  console.error(JSON.stringify({ event: "pgboss_error", errorName: error.name || "Error", errorCode: error.code ?? "unknown" }));
});
await analysisBoss.start();
await analysisBoss.createQueue("document-analysis", DOCUMENT_ANALYSIS_QUEUE_OPTIONS);
const analysisQueue = new PgBossDocumentAnalysisQueue(analysisBoss, pool);
function transactionClient(tx: InternshipsTransaction) {
  if (!(tx instanceof PostgresInternshipsTransaction)) throw new Error("PostgreSQL transaction required");
  return tx.client;
}
const evidence = {
  readInTransaction: async (tx: InternshipsTransaction, id: string) =>
    (await documentRepository.readinessMany([id],transactionClient(tx))).get(id)!,
  analysisJobsInTransaction: (tx: InternshipsTransaction,id: string) =>
    documentRepository.analysisJobsForApplication(id,transactionClient(tx)),
  read: (applicationId: string) => documentRepository.readiness(applicationId),
  readMany: (applicationIds: readonly string[]) => documentRepository.readinessMany(applicationIds),
  analysisJobs: (applicationId: string) => documentRepository.analysisJobsForApplication(applicationId),
};
const app = buildApiApp({
  config,
  identityRepository,
  identityProvider,
  routeModules: [
    createInternshipRoutes(database, evidence),
    createCommissionRoutes(database),
    createNotificationRoutes(database),
    createDocumentRoutes(database, { storage: documentStorage, ...(scanner ? { scanner } : {}), queue: analysisQueue }),
    createKnowledgeRoutes(database, { storage: documentStorage, ...(scanner ? { scanner } : {}) }),
    createChatRoutes(database, {
      ...(chatProvider.chatPort === undefined ? {} : { chatPort: chatProvider.chatPort }),
      taskProfile: chatProvider.taskProfile,
    }),
  ],
});

const close = async () => {
  await app.close();
  await analysisBoss.stop();
  await pool.end();
};
process.once("SIGINT", () => { void close(); });
process.once("SIGTERM", () => { void close(); });

try {
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  app.log.error({ errorName: error instanceof Error ? error.name : "UnknownError" }, "api_start_failed");
  await close();
  process.exitCode = 1;
}
