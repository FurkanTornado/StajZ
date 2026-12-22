import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { isFinding } from "@stajz/contracts";

interface DocumentLocations {
  readonly docx: {
    readonly file: string;
    readonly document: { readonly id: string; readonly type: "docx"; readonly version: number };
    readonly findings: readonly { readonly field: string; readonly location: unknown }[];
  };
  readonly xlsx: {
    readonly file: string;
    readonly document: { readonly id: string; readonly type: "xlsx"; readonly version: number };
    readonly findings: readonly { readonly field: string; readonly location: unknown }[];
  };
}

describe("synthetic office document fixtures", () => {
  it("includes small DOCX/XLSX package samples and valid expected positions", async () => {
    const manifestUrl = new URL("../fixtures/document-locations.json", import.meta.url);
    const locations = JSON.parse(await readFile(manifestUrl, "utf8")) as DocumentLocations;
    for (const record of [locations.docx, locations.xlsx]) {
      const file = new URL(`../fixtures/${record.file}`, import.meta.url);
      const bytes = await readFile(file);
      expect(bytes.subarray(0, 2).toString()).toBe("PK");
      for (const item of record.findings) {
        expect(isFinding({
          id: `fixture:${item.field}`,
          ruleId: "EK1-04",
          ruleVersion: "fixture-v1",
          document: record.document,
          status: "pass",
          sourceType: "deterministic_rule",
          blocksSubmission: false,
          explanation: "Sentetik belge konumu.",
          location: item.location,
        })).toBe(true);
      }
    }
  });

  it("keeps the machine-readable fixture catalog parseable", async () => {
    const catalog = JSON.parse(await readFile(new URL("../fixtures/fixture-catalog.json", import.meta.url), "utf8")) as {
      readonly sourceSections: readonly number[];
      readonly openDecisions: readonly { readonly id: string; readonly fixtures: readonly string[] }[];
    };
    expect(catalog.sourceSections).toEqual([1, 2, 3, 4, 7]);
    expect(catalog.openDecisions.map((decision) => decision.id)).toHaveLength(11);
    expect(catalog.openDecisions.find((decision) => decision.id === "AK-01")?.fixtures).toEqual([
      "FX-EK1-21-A01",
      "FX-EK1-21-A02",
    ]);
  });
});
