import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { assertOwnedDatabase } from "./database.js";

export type MigrationFile = { name: string; sql: string };

export type MigrationResult = {
  databaseName: string;
  applied: string[];
  alreadyApplied: string[];
};

export function orderMigrationFiles(names: string[]): string[] {
  return names.filter((name) => /^\d+_[a-z0-9_-]+\.sql$/i.test(name)).sort((left, right) => {
    const leftNumber = BigInt(left.match(/^\d+/)?.[0] ?? "0");
    const rightNumber = BigInt(right.match(/^\d+/)?.[0] ?? "0");
    if (leftNumber !== rightNumber) return leftNumber < rightNumber ? -1 : 1;
    return left.localeCompare(right);
  });
}

export async function readMigrationFiles(directory: string): Promise<MigrationFile[]> {
  const names = orderMigrationFiles(await readdir(directory));
  return await Promise.all(names.map(async (name) => ({ name, sql: await readFile(`${directory}/${name}`, "utf8") })));
}

export async function applyMigrations(pool: Pool, migrations: MigrationFile[]): Promise<MigrationResult> {
  const databaseName = await assertOwnedDatabase(pool);
  await pool.query("CREATE TABLE IF NOT EXISTS schema_migrations (name varchar(200) PRIMARY KEY, checksum char(64) NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");

  const sortedNames = orderMigrationFiles(migrations.map((migration) => migration.name));
  if (sortedNames.length !== migrations.length || new Set(sortedNames).size !== migrations.length) {
    throw new Error("Migration adları numaralı SQL dosyaları olmalı ve benzersiz olmalıdır.");
  }
  const migrationByName = new Map(migrations.map((migration) => [migration.name, migration]));
  const applied: string[] = [];
  const alreadyApplied: string[] = [];

  for (const name of sortedNames) {
    const migration = migrationByName.get(name);
    if (migration === undefined) throw new Error(`Migration dosyası okunamadı: ${name}`);
    const checksum = createHash("sha256").update(migration.sql).digest("hex");
    const existing = await pool.query<{ checksum: string }>("SELECT checksum FROM schema_migrations WHERE name = $1", [name]);
    if (existing.rows[0] !== undefined) {
      if (existing.rows[0].checksum !== checksum) throw new Error(`Uygulanmış migration özeti değişmiş (${name}); migration durduruldu.`);
      alreadyApplied.push(name);
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(migration.sql);
      await client.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [name, checksum]);
      await client.query("COMMIT");
      applied.push(name);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  return { databaseName, applied, alreadyApplied };
}
