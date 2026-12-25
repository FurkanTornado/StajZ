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
});
