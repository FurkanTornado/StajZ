import { describe, expect, it } from "vitest";
import { assertSeedAllowed } from "./seed-guard.js";

describe("synthetic seed environment guard", () => {
  it("refuses to run in production", () => {
    expect(() => assertSeedAllowed("production")).toThrow("production ortamında çalıştırılamaz");
    expect(() => assertSeedAllowed("development")).not.toThrow();
  });
});
