import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("workspace package discovery", () => {
  it("uses the tests directory directly", async () => {
    const workspace = await readFile(new URL("../../../../pnpm-workspace.yaml", import.meta.url), "utf8");
    expect(workspace).toContain("  - tests\n");
    expect(workspace).not.toContain("tests/*");
  });
});
