import "dotenv/config";
import { createAppChatProviderFromEnv } from "@stajz/adapter-ai";
import { createDatabase, PostgresIdentityRepository } from "@stajz/postgres";
import { ScenarioIdentityProvider } from "@stajz/identity";
import { buildApiApp } from "./app.js";
import { readApiConfig } from "./config.js";
import { createChatRoutes } from "./routes/chat.js";
import { createInternshipRoutes } from "./routes/internships.js";
import { createKnowledgeRoutes } from "./routes/knowledge.js";

const config = readApiConfig();
const chatProvider = createAppChatProviderFromEnv();
const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl.length === 0) throw new Error("DATABASE_URL zorunludur.");

const database = createDatabase(databaseUrl);
const { db, pool } = database;
const identityRepository = new PostgresIdentityRepository(db);
const identityProvider = new ScenarioIdentityProvider(identityRepository);
const app = buildApiApp({
  config,
  identityRepository,
  identityProvider,
  routeModules: [
    createInternshipRoutes(database),
    createKnowledgeRoutes(database),
    createChatRoutes(database, {
      ...(chatProvider.chatPort === undefined ? {} : { chatPort: chatProvider.chatPort }),
      taskProfile: chatProvider.taskProfile,
    }),
  ],
});

const close = async () => {
  await app.close();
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
