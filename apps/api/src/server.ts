import "dotenv/config";
import { PgBoss } from "pg-boss";
import { createDocumentStorage, createMockMalwareScanner } from "@stajz/adapter-documents";
import { createDatabase, PgBossDocumentAnalysisQueue, PostgresDocumentsRepository, PostgresIdentityRepository } from "@stajz/postgres";
import { ScenarioIdentityProvider } from "@stajz/identity";
import { buildApiApp } from "./app.js";
import { readApiConfig } from "./config.js";
import { createChatRoutes } from "./routes/chat.js";
import { createInternshipRoutes } from "./routes/internships.js";
import { createDocumentRoutes } from "./routes/documents.js";
import { createKnowledgeRoutes } from "./routes/knowledge.js";

const config = readApiConfig();
const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl.length === 0) throw new Error("DATABASE_URL zorunludur.");

const database = createDatabase(databaseUrl);
const { db, pool } = database;
const identityRepository = new PostgresIdentityRepository(db);
const identityProvider = new ScenarioIdentityProvider(identityRepository);
const documentRepository = new PostgresDocumentsRepository(pool);
const documentStorage = createDocumentStorage(process.env);
const scanner = config.documentScanMode === "mock" && config.nodeEnv !== "production" ? createMockMalwareScanner() : undefined;
const analysisBoss = new PgBoss({ connectionString: databaseUrl });
await analysisBoss.start();
await analysisBoss.createQueue("document-analysis", { retryLimit: 3, retryDelay: 5, retryBackoff: true });
const analysisQueue = new PgBossDocumentAnalysisQueue(analysisBoss);
const evidence = {
  read: (applicationId: string) => documentRepository.readiness(applicationId),
  readMany: (applicationIds: readonly string[]) => documentRepository.readinessMany(applicationIds),
};
const app = buildApiApp({
  config,
  identityRepository,
  identityProvider,
  routeModules: [createInternshipRoutes(database, evidence), createDocumentRoutes(database, { storage: documentStorage, ...(scanner ? { scanner } : {}), queue: analysisQueue }), createKnowledgeRoutes(database, { storage: documentStorage, ...(scanner ? { scanner } : {}) }), createChatRoutes(database)],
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
