import "dotenv/config";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { applyMigrations, readMigrationFiles } from "./migration-runner.js";

const connectionString = process.env.DATABASE_URL;
if (connectionString === undefined || connectionString.length === 0) throw new Error("DATABASE_URL zorunludur.");

const pool = new Pool({ connectionString, application_name: "stajz-migrate", max: 1 });
const migrationDirectory = fileURLToPath(new URL("../migrations/", import.meta.url));

try {
  const result = await applyMigrations(pool, await readMigrationFiles(migrationDirectory));
  for (const name of result.applied) process.stdout.write(`${result.databaseName}: ${name} uygulandı.\n`);
  for (const name of result.alreadyApplied) process.stdout.write(`${result.databaseName}: ${name} zaten uygulanmış.\n`);
} finally {
  await pool.end();
}
