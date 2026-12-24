import { describe, expect, it } from "vitest";
import { assertOwnedDatabase, createDatabase } from "../../packages/adapters/postgres/src/database.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) console.warn("[NOT_RUN] PostgreSQL ownership guard requires TEST_DATABASE_URL.");

describe.skipIf(!testDatabaseUrl)("integration test database ownership", () => {
  it("accepts only the configured task-owned stajz_test_ database", async () => {
    const database = createDatabase(testDatabaseUrl!);
    try {
      const name = await assertOwnedDatabase(database.pool);
      expect(name).toMatch(/^stajz_test_/);
      const health = await database.pool.query("SELECT 1 AS healthy");
      expect(health.rows[0]?.healthy).toBe(1);
    } finally {
      await database.pool.end();
    }
  });
});
