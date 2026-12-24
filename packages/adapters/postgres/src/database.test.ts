import { describe, expect, it } from "vitest";
import { assertOwnedDatabaseName, createDatabase } from "./database.js";

describe("database ownership guard", () => {
  it("allows any StajZ database and rejects names outside its prefix", () => {
    expect(() => assertOwnedDatabaseName("stajz_migration_test")).not.toThrow();
    expect(() => assertOwnedDatabaseName("other_project_test")).toThrow("stajz_ önekli");
  });
});

describe("database connection error handling", () => {
  it("keeps a shared Pool error listener attached", async () => {
    const { pool } = createDatabase("postgresql://localhost/stajz_test_pool_listener");
    expect(pool.listenerCount("error")).toBeGreaterThan(0);
    await pool.end();
  });

  const testDatabaseUrl = process.env.TEST_DATABASE_URL;
  const postgresSuite = describe.skipIf(!testDatabaseUrl);
  if (!testDatabaseUrl) console.warn("[NOT_RUN] checked-out PostgreSQL disconnect test requires TEST_DATABASE_URL.");

  postgresSuite("checked-out PostgreSQL client disconnect (requires TEST_DATABASE_URL)", () => {
    it("returns a controlled query error, survives, and opens a fresh connection", async () => {
      const { pool } = createDatabase(testDatabaseUrl!);
      const dbName = (await pool.query("SELECT current_database() AS name")).rows[0]?.name as string;
      expect(dbName).toMatch(/^stajz_test_/);

      const client = await pool.connect();
      const pid = (await client.query("SELECT pg_backend_pid() AS pid")).rows[0]?.pid as number;
      const runningQuery = client.query("SELECT pg_sleep(30) /* stajz_g13p01_connection_drop */");
      try {
        let running = false;
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const result = await pool.query(
            `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
              WHERE pid=$1 AND state='active' AND query LIKE '%stajz_g13p01_connection_drop%') AS running`,
            [pid],
          );
          if (result.rows[0]?.running === true) { running = true; break; }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(running).toBe(true);
        const terminated = await pool.query("SELECT pg_terminate_backend($1) AS terminated", [pid]);
        expect(terminated.rows[0]?.terminated).toBe(true);
        await expect(runningQuery).rejects.toThrow();
      } finally {
        client.release();
      }

      const recovered = await pool.query("SELECT pg_backend_pid() AS pid, 1 AS healthy");
      expect(recovered.rows[0]?.healthy).toBe(1);
      expect(recovered.rows[0]?.pid).not.toBe(pid);
      await pool.end();
    }, 15_000);
  });
});
