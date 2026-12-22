import { describe, expect, it } from "vitest";
import { assertOwnedDatabaseName } from "./database.js";

describe("database ownership guard", () => {
  it("allows any StajZ database and rejects names outside its prefix", () => {
    expect(() => assertOwnedDatabaseName("stajz_migration_test")).not.toThrow();
    expect(() => assertOwnedDatabaseName("other_project_test")).toThrow("stajz_ önekli");
  });
});
