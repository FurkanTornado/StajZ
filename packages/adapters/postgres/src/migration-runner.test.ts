import { describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { applyMigrations, orderMigrationFiles } from "./migration-runner.js";

describe("PostgreSQL migration runner", () => {
  it("orders only numbered SQL migration files", () => {
    expect(orderMigrationFiles(["notes.md", "0002_users.sql", "0001_identity.sql", "seed.sql", "0003_audit.sql"]))
      .toEqual(["0001_identity.sql", "0002_users.sql", "0003_audit.sql"]);
  });

  it("applies every new migration in its own transaction and checks stored summaries", async () => {
    const appliedSummaries = new Map<string, string>();
    const transactions: string[][] = [];
    const pool = {
      async query(query: string, values: unknown[] = []) {
        if (query.startsWith("SELECT current_database")) return { rows: [{ databaseName: "stajz_migration_test" }] };
        if (query.startsWith("SELECT checksum FROM schema_migrations")) {
          const checksum = appliedSummaries.get(String(values[0]));
          return { rows: checksum === undefined ? [] : [{ checksum }] };
        }
        if (query.startsWith("INSERT INTO schema_migrations")) {
          appliedSummaries.set(String(values[0]), String(values[1]));
        }
        return { rows: [] };
      },
      async connect() {
        const events: string[] = [];
        transactions.push(events);
        return {
          async query(query: string, values: unknown[] = []) {
            events.push(query.trim());
            if (query.startsWith("INSERT INTO schema_migrations")) {
              appliedSummaries.set(String(values[0]), String(values[1]));
            }
            return { rows: [] };
          },
          release() {},
        };
      },
    } as unknown as Pool;

    await applyMigrations(pool, [
      { name: "0002_users.sql", sql: "CREATE TABLE users (id integer);" },
      { name: "0001_identity.sql", sql: "CREATE TABLE institutions (id integer);" },
    ]);

    expect(transactions).toHaveLength(2);
    expect(transactions[0]?.[0]).toBe("BEGIN");
    expect(transactions[0]?.[1]).toContain("institutions");
    expect(transactions[0]?.at(-1)).toBe("COMMIT");
    expect(transactions[1]?.[0]).toBe("BEGIN");
    expect(transactions[1]?.[1]).toContain("users");
    expect(transactions[1]?.at(-1)).toBe("COMMIT");

    await expect(applyMigrations(pool, [{ name: "0001_identity.sql", sql: "changed" }]))
      .rejects.toThrow("migration özeti değişmiş");
  });
});
