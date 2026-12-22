import "dotenv/config";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { assertOwnedDatabase } from "./database.js";

const connectionString = process.env.DATABASE_URL;
if (connectionString === undefined || connectionString.length === 0) throw new Error("DATABASE_URL zorunludur.");

const pool = new Pool({ connectionString, application_name: "stajz-g06-migrate", max: 1 });
const migrationPath = fileURLToPath(new URL("../migrations/0001_identity.sql", import.meta.url));

try {
  const databaseName = await assertOwnedDatabase(pool);
  const migration = await readFile(migrationPath, "utf8");
  const checksum = createHash("sha256").update(migration).digest("hex");
  await pool.query("CREATE TABLE IF NOT EXISTS g06_schema_migrations (name varchar(200) PRIMARY KEY, checksum char(64) NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
  const existing = await pool.query<{ checksum: string }>("SELECT checksum FROM g06_schema_migrations WHERE name = $1", ["0001_identity"]);
  if (existing.rows[0] !== undefined) {
    if (existing.rows[0].checksum !== checksum) throw new Error("Uygulanmış migration özeti değişmiş; migration durduruldu.");
    process.stdout.write(`${databaseName}: migration zaten uygulanmış.\n`);
  } else {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(migration);
      await client.query("INSERT INTO g06_schema_migrations (name, checksum) VALUES ($1, $2)", ["0001_identity", checksum]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    process.stdout.write(`${databaseName}: 0001_identity uygulandı.\n`);
  }
} finally {
  await pool.end();
}
