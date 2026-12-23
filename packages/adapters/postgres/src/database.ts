import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.js";

export function createDatabase(connectionString: string) {
  const pool = new Pool({ connectionString, max: 8, application_name: "stajz" });
  pool.on("error", (error: NodeJS.ErrnoException) => {
    console.error(JSON.stringify({ event: "postgres_pool_error", errorName: error.name || "Error", errorCode: error.code ?? "unknown" }));
  });
  return { pool, db: drizzle(pool, { schema }) };
}

export function assertOwnedDatabaseName(databaseName: string): void {
  if (!databaseName.startsWith("stajz_")) {
    throw new Error("Veritabanı komutları yalnızca stajz_ önekli veritabanında çalıştırılabilir.");
  }
}

export async function assertOwnedDatabase(pool: Pool): Promise<string> {
  const result = await pool.query<{ databaseName: string }>("SELECT current_database() AS \"databaseName\"");
  const databaseName = result.rows[0]?.databaseName;
  if (databaseName === undefined) throw new Error("Veritabanı adı okunamadı.");
  assertOwnedDatabaseName(databaseName);
  return databaseName;
}
