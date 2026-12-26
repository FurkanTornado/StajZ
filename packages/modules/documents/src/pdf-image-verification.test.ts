import type { RuleContext } from "@stajz/rules";
import { describe, expect, it } from "vitest";
import { buildSyntheticPdf, type SynthPdfOptions } from "../../../adapters/documents/src/test-helpers.js";
import {
  createMockAiTaskProfiles,
  createMockVisionReviewPort,
  verifyDocument,
  type VerificationAiConfig,
} from "./index.js";

const ruleContext: RuleContext = {
  profile: {
    id: "synthetic-ek1-reference",
    version: "fixture-v1",
    studentNumberCode: "13709",
    studentNumberFirstYear: 2015,
    requiredInternshipWorkdays: 20,
    submissionLeadTimeDays: 20,
    dependentRuleInputStatus: "uncertain",
  },
  calendar: { internshipWindows: [{ year: 2026, start: "2026-07-15", end: "2026-09-13" }] },
  holidays: [],
  evaluationDate: "2026-07-09",
};

const line = (text: string, x: number, y: number) => ({ text, x, y, fontSize: 9 });
const FORM = [[
  line("ZORUNLU STAJ KABUL FORMU", 140, 710),
  line("İŞVEREN VEYA YETKİLİNİN", 230, 355),
  line("Adı Soyadı", 37, 342),
  line("İmza / Kaşe", 390, 314),
  line("ÖĞRENCİNİN ONAYI", 40, 270),
  line("BÖLÜM STAJ KOMİSYON YETKİLİSİ ONAYI", 300, 270),
  line("NOT: açıklama", 50, 145),
]];
const IN_STAMP_BOX = [370, 285, 120, 28] as const;
const profiles = createMockAiTaskProfiles("1");

const vision = (options: Parameters<typeof createMockVisionReviewPort>[0] = {}): VerificationAiConfig => ({
  vision: createMockVisionReviewPort(options),
  profiles,
});

async function visualFindings(options: Omit<SynthPdfOptions, "pages">, ai: VerificationAiConfig = vision()) {
  const result = await verifyDocument({
    bytes: buildSyntheticPdf({ pages: FORM, ...options }),
    document: { id: "pdf-image", type: "pdf", version: 1 },
    ruleContext,
    ai,
  });
  if (result.outcome === "rejected") throw new Error(result.reason);
  return ["EK1-19", "EK1-20", "EK1-22"].map((ruleId) => result.findings.find((finding) => finding.ruleId === ruleId)!);
}

const statuses = async (...input: Parameters<typeof visualFindings>) => (await visualFindings(...input)).map((finding) => finding.status);

describe("verifyDocument with pasted images", () => {
  const modelStates: [string, VerificationAiConfig, string][] = [
    ["closed", { disabled: true }, "technical_error"],
    ["passing", vision(), "pass"],
    ["reporting an issue", vision({ ruleFindings: ["EK1-19", "EK1-20", "EK1-22"].map((ruleId) => ({ ruleId: ruleId as "EK1-19", status: "issue" as const, explanation: "Mock bulgu." })) }), "issue"],
    ["failing", vision({ mode: "unavailable" }), "technical_error"],
  ];

  it.each(modelStates)("keeps a code issue with the model %s", async (_name, ai, untouched) => {
    const [stamp, signature, student] = await visualFindings({ imageRect: IN_STAMP_BOX }, ai);
    for (const finding of [stamp!, signature!]) {
      expect(finding).toMatchObject({ status: "issue", sourceType: "deterministic_rule", blocksSubmission: false });
      expect(finding.explanation).toContain("sahtecilik kararı değildir");
    }
    expect(student!.status).toBe(untouched);
  });

  it.each(modelStates)("only withdraws a pass when the code is uncertain, with the model %s", async (_name, ai, untouched) => {
    // About a third of the image reaches into the student box from above its heading.
    expect((await statuses({ imageRect: [40, 270, 120, 28] }, ai))[2]).toBe(untouched === "pass" ? "uncertain" : untouched);
  });

  it("leaves a PDF without pasted images to the model", async () => {
    expect(await statuses({})).toEqual(["pass", "pass", "pass"]);
  });

  it.each<[string, Omit<SynthPdfOptions, "pages">]>([
    ["a rotated page", { imageRect: IN_STAMP_BOX, rotated: true }],
    ["repeated draws", { imageContent: Array.from({ length: 12 }, (_, index) => `q 10 0 0 10 ${370 + index * 11} 290 cm /Im1 Do Q`).join("\n") }],
    ["a form XObject", { imageContent: "q 60 0 0 14 0 0 cm /Fm1 Do Q", formMatrix: [2, 0, 0, 2, 6.2, 20.4] }],
    ["a stamp annotation", { stampRect: [370, 285, 490, 313] }],
  ])("locates an image on %s", async (_name, options) => {
    expect(await statuses(options)).toEqual(["issue", "issue", "pass"]);
  });

  it.each<[string, Omit<SynthPdfOptions, "pages">]>([
    ["cannot be decoded", { imageRect: IN_STAMP_BOX, image: { dictionary: "/Width 10 /Height 10 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", data: "not a jpeg" } }],
    ["exceeds the pixel limit", { imageRect: IN_STAMP_BOX, image: { dictionary: "/Width 20000 /Height 20000 /ColorSpace /DeviceRGB /BitsPerComponent 8", data: "abc" } }],
  ])("reads the document but stays uncertain when an image %s", async (_name, options) => {
    const findings = await visualFindings(options);
    expect(findings.map((finding) => finding.status)).not.toContain("pass");
    expect(findings[2]).toMatchObject({ status: "uncertain", location: { kind: "document" } });
  });
});
