import "dotenv/config";
import { createDatabase, PostgresIdentityRepository } from "@stajz/postgres";
import { ScenarioIdentityProvider } from "@stajz/identity";
import { buildApiApp } from "./app.js";
import { readApiConfig } from "./config.js";

const config = readApiConfig();
const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl.length === 0) throw new Error("DATABASE_URL zorunludur.");

const { db, pool } = createDatabase(databaseUrl);
const identityRepository = new PostgresIdentityRepository(db);
const identityProvider = new ScenarioIdentityProvider(identityRepository);
const app = buildApiApp({ config, identityRepository, identityProvider });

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
