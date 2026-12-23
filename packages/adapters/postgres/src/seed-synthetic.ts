import "dotenv/config";
import { fileURLToPath } from "node:url";
import { createDatabase, assertOwnedDatabase } from "./database.js";
import { departments, institutions, roleAssignments, users } from "./schema.js";
import { readMigrationFiles } from "./migration-runner.js";
import { assertSeedAllowed } from "./seed-guard.js";

assertSeedAllowed(process.env.NODE_ENV);

const connectionString = process.env.DATABASE_URL;
if (connectionString === undefined || connectionString.length === 0) throw new Error("DATABASE_URL zorunludur.");

const { pool, db } = createDatabase(connectionString);

try {
  const databaseName = await assertOwnedDatabase(pool);
  await db.transaction(async (transaction) => {
    await transaction.insert(institutions).values({
      id: "00000000-0000-4000-8000-000000000601",
      code: "STAJZ-SYNTHETIC",
      name: "Sentetik StajZ Kurumu",
    }).onConflictDoNothing();
    await transaction.insert(departments).values([
      { id: "00000000-0000-4000-8000-000000000611", institutionId: "00000000-0000-4000-8000-000000000601", code: "SYN-A", name: "Sentetik Bölüm A" },
      { id: "00000000-0000-4000-8000-000000000612", institutionId: "00000000-0000-4000-8000-000000000601", code: "SYN-B", name: "Sentetik Bölüm B" },
    ]).onConflictDoNothing();
    await transaction.insert(users).values([
      { id: "00000000-0000-4000-8000-000000000621", accountHandle: "student-a", displayName: "Öğrenci A", isSynthetic: true },
      { id: "00000000-0000-4000-8000-000000000622", accountHandle: "commission-a", displayName: "Komisyon A", isSynthetic: true },
      { id: "00000000-0000-4000-8000-000000000623", accountHandle: "student-b", displayName: "Öğrenci B", isSynthetic: true },
      { id: "00000000-0000-4000-8000-000000000624", accountHandle: "commission-b", displayName: "Komisyon B", isSynthetic: true },
      { id: "00000000-0000-4000-8000-000000000625", accountHandle: "demo-admin", displayName: "Yönetici", isSynthetic: true },
    ]).onConflictDoNothing();
    await transaction.insert(roleAssignments).values([
      { id: "00000000-0000-4000-8000-000000000631", userId: "00000000-0000-4000-8000-000000000621", role: "student", departmentId: "00000000-0000-4000-8000-000000000611" },
      { id: "00000000-0000-4000-8000-000000000632", userId: "00000000-0000-4000-8000-000000000622", role: "commission", departmentId: "00000000-0000-4000-8000-000000000611" },
      { id: "00000000-0000-4000-8000-000000000633", userId: "00000000-0000-4000-8000-000000000623", role: "student", departmentId: "00000000-0000-4000-8000-000000000612" },
      { id: "00000000-0000-4000-8000-000000000634", userId: "00000000-0000-4000-8000-000000000624", role: "commission", departmentId: "00000000-0000-4000-8000-000000000612" },
      { id: "00000000-0000-4000-8000-000000000635", userId: "00000000-0000-4000-8000-000000000625", role: "admin", departmentId: null },
    ]).onConflictDoNothing();
  });
  const seedDirectory = fileURLToPath(new URL("../seeds/", import.meta.url));
  for (const seed of await readMigrationFiles(seedDirectory)) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(seed.sql);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    process.stdout.write(`${databaseName}: ${seed.name} hazırlandı.\n`);
  }
  process.stdout.write(`${databaseName}: sentetik hesaplar hazırlandı (5 hesap, 2 bölüm).\n`);
} finally {
  await pool.end();
}
