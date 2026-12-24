import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACCEPTANCE_SCENARIOS } from "../scenarios/ac-scenarios.js";

const repoRoot = process.cwd();

describe("acceptance scenario evidence map", () => {
  for (const scenario of ACCEPTANCE_SCENARIOS) {
    if (scenario.state === "not_run") {
      it.skip(`[${scenario.id}] NOT_RUN: ${scenario.skipReason}`, () => undefined);
      continue;
    }
    it(`[${scenario.id}] names its executed evidence`, async () => {
      expect(scenario.evidence.length).toBeGreaterThan(0);
      for (const evidence of scenario.evidence) {
        const contents = await readFile(join(repoRoot, evidence.file), "utf8");
        expect(contents, `${scenario.id} -> ${evidence.file}`).toContain(evidence.testId);
      }
    });
  }

  it("activates AC-01-S1 through AC-09-S1 and leaves only AC-10-S1 not run", () => {
    expect(ACCEPTANCE_SCENARIOS).toHaveLength(17);
    expect(ACCEPTANCE_SCENARIOS.filter((scenario) => scenario.state === "active")).toHaveLength(16);
    expect(ACCEPTANCE_SCENARIOS.filter((scenario) => scenario.state === "not_run").map((scenario) => scenario.id))
      .toEqual(["AC-10-S1"]);
  });

  it("[AC-09-S1] contains no unsupported measured accuracy or capacity promise in developer docs and screens", async () => {
    const tracked = await readFile(join(repoRoot, "README.md"), "utf8");
    const testReadme = await readFile(join(repoRoot, "tests/README.md"), "utf8");
    const { execFileSync } = await import("node:child_process");
    const files = execFileSync("git", ["ls-files", "apps/web/src"], { cwd: repoRoot, encoding: "utf8" })
      .split("\n")
      .filter((file) => /\.(?:tsx?|css)$/.test(file));
    const screens = (await Promise.all(files.map((file) => readFile(join(repoRoot, file), "utf8")))).join("\n");
    const text = `${tracked}\n${testReadme}\n${screens}`;
    const measuredAccuracyPromise = /(?:\b\d+(?:[.,]\d+)?\s*%[^\n]{0,60}(?:doğruluk|accuracy|precision|recall)|(?:doğruluk|accuracy|precision|recall)[^\n]{0,60}\b\d+(?:[.,]\d+)?\s*%)/giu;
    const unsupportedHundredThousandPromise = /(?:kaldırır|destekler|işleyebilir|handles?|supports?)[^\n]{0,80}(?:100[.,]?000|100000)[^\n]{0,40}(?:kullanıcı|user)/giu;
    expect([...text.matchAll(measuredAccuracyPromise)]).toEqual([]);
    expect([...text.matchAll(unsupportedHundredThousandPromise)]).toEqual([]);
    expect(tracked).toMatch(/10\.000[^\n]*(?:gelecek|senaryo)/i);
    expect(tracked).toMatch(/100\.000[^\n]*(?:kapsamı? dışı|MVP dışı)/i);
  });
});
