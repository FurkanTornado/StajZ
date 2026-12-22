import { describe, expect, it } from "vitest";
import { TestDatabaseHelper } from "@stajz/testkit";

const runLocalPgSmoke = process.env.STAJZ_TEST_PG === "1";

describe("local PostgreSQL TestDatabaseHelper smoke (opt-in via STAJZ_TEST_PG=1)", () => {
  it.skipIf(!runLocalPgSmoke)(
    "creates and drops only its own stajz_test_ database",
    async () => {
      const port = process.env.STAJZ_POSTGRES_PORT === undefined
        ? undefined
        : Number(process.env.STAJZ_POSTGRES_PORT);
      const helper = new TestDatabaseHelper({
        ...(process.env.STAJZ_POSTGRES_HOST === undefined ? {} : { host: process.env.STAJZ_POSTGRES_HOST }),
        ...(port === undefined || Number.isNaN(port) ? {} : { port }),
        ...(process.env.STAJZ_POSTGRES_USER === undefined ? {} : { user: process.env.STAJZ_POSTGRES_USER }),
      });
      const suffix = `smoke_${process.pid}`;
      const db = await helper.create(suffix);
      try {
        const result = await db.query("SELECT current_database();");
        expect(result.stdout.trim()).toBe(db.name);
        expect(db.name.startsWith("stajz_test_")).toBe(true);
      } finally {
        await helper.dropAllCreated();
      }
      expect(helper.getCreatedDatabases()).toEqual([]);
    },
  );
});
