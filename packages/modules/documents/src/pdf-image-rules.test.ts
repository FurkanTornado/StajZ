import type { PdfImageRegion, PdfPreviewPage } from "@stajz/adapter-documents";
import { describe, expect, it } from "vitest";
import { evaluatePdfImages, type PdfImageInput } from "./pdf-image-rules.js";

type Rect = readonly [x0: number, y0: number, x1: number, y1: number];

const region = ([x0, y0, x1, y1]: Rect, page = 1): PdfImageRegion["location"] => ({
  kind: "page_region", page, x: x0, y: y0, width: x1 - x0, height: y1 - y0,
});

/** Normalized text layout of the real EK-1 form, with invented values. */
const FORM: readonly (readonly [string, Rect])[] = [
  ["ZORUNLU STAJ KABUL FORMU (Yaz stajı)", [0.234, 0.103, 0.612, 0.116]],
  ["ÖĞRENCİNİN", [0.445, 0.263, 0.556, 0.275]],
  ["İŞVEREN VEYA YETKİLİNİN", [0.384, 0.55, 0.617, 0.562]],
  ["Adı Soyadı", [0.062, 0.566, 0.139, 0.578]],
  ["Uydurma Yetkili", [0.203, 0.564, 0.314, 0.579]],
  ["E-Posta adresi", [0.062, 0.601, 0.159, 0.613]],
  ["yetkili@uydurma.example.com", [0.203, 0.599, 0.479, 0.613]],
  ["İmza / Kaşe", [0.648, 0.601, 0.728, 0.613]],
  ["ÖĞRENCİNİN ONAYI", [0.066, 0.656, 0.237, 0.668]],
  ["BÖLÜM STAJ KOMİSYON YETKİLİSİ ONAYI", [0.5, 0.656, 0.861, 0.668]],
  ["Tarih: 01.07.2026", [0.066, 0.797, 0.187, 0.809]],
  ["İmza:", [0.321, 0.797, 0.359, 0.809]],
  ["NOT: 1-Öğrenci, staj kabul formunu onaylatır.", [0.083, 0.811, 0.917, 0.822]],
];

const LOGO: Rect = [0.077, 0.058, 0.158, 0.115];
const STAMP: Rect = [0.62, 0.615, 0.82, 0.65];
const STUDENT: Rect = [0.36, 0.775, 0.47, 0.805];
const COMMISSION: Rect = [0.72, 0.74, 0.87, 0.79];
const COMPANY: Rect = [0.25, 0.49, 0.45, 0.53];
const FULL_PAGE: Rect = [0, 0, 1, 1];
const TILES: Rect[] = Array.from({ length: 8 }, (_, index) => [0, index / 8, 1, (index + 1) / 8]);

const page = (lines: typeof FORM): PdfPreviewPage => ({
  page: 1,
  segments: lines.map(([text, rect]) => ({ text, location: region(rect) })),
});

function run(images: readonly Rect[], overrides: Partial<PdfImageInput> = {}): Record<string, string> {
  const decisions = evaluatePdfImages({
    pages: [page(FORM)],
    images: images.map((rect) => ({ location: region(rect) })),
    inspectionComplete: true,
    ...overrides,
  });
  return Object.fromEntries([...decisions].map(([ruleId, decision]) => [ruleId, decision.status]));
}

const STAMP_ISSUE = { "EK1-19": "issue", "EK1-20": "issue" };
const ALL_UNCERTAIN = { "EK1-19": "uncertain", "EK1-20": "uncertain", "EK1-22": "uncertain" };

describe("pasted stamp and signature images", () => {
  it("assigns each image to its own box", () => {
    expect(run([LOGO, STAMP])).toEqual(STAMP_ISSUE);
    expect(run([LOGO, STUDENT])).toEqual({ "EK1-22": "issue" });
    expect(run([LOGO, STAMP, STUDENT])).toEqual({ ...STAMP_ISSUE, "EK1-22": "issue" });
    expect(run([LOGO, COMMISSION])).toEqual({});
    expect(run([LOGO, COMPANY])).toEqual({});
  });

  it("points at the image it found", () => {
    const decision = evaluatePdfImages({ pages: [page(FORM)], images: [{ location: region(STAMP) }], inspectionComplete: true }).get("EK1-19");
    expect(decision?.location).toEqual(region(STAMP));
    expect(decision?.explanation).toContain("sahtecilik kararı değildir");
  });

  it("ignores the scan itself, whole or tiled", () => {
    expect(run([FULL_PAGE, LOGO])).toEqual({});
    expect(run([...TILES, LOGO])).toEqual({});
  });

  it("is only uncertain about images added on top of a scan", () => {
    const uncertain = { "EK1-19": "uncertain", "EK1-20": "uncertain" };
    expect(run([FULL_PAGE, STAMP])).toEqual(uncertain);
    expect(run([...TILES, STAMP])).toEqual(uncertain);
  });

  it("grades partial overlap with a box", () => {
    // The stamp box starts at y = 0.562; the images are 0.1 high.
    const shifted = (inside: number): Rect => [0.6, 0.562 - 0.1 + inside * 0.1, 0.8, 0.562 + inside * 0.1];
    expect(run([shifted(0.6)])).toEqual(STAMP_ISSUE);
    expect(run([shifted(0.3)])).toEqual({ "EK1-19": "uncertain", "EK1-20": "uncertain" });
    expect(run([shifted(0.05)])).toEqual({});
  });

  it("falls back to everything below the form title when neither box is found", () => {
    const pages = [page(FORM.slice(0, 2))];
    expect(run([COMPANY], { pages })).toEqual(ALL_UNCERTAIN);
    expect(run([LOGO], { pages })).toEqual({});
    expect(run([FULL_PAGE], { pages })).toEqual({});
    expect(run([LOGO], { pages: [page([])] })).toEqual(ALL_UNCERTAIN);
  });

  it("falls back only for the box that is missing", () => {
    const pages = [page(FORM.filter(([text]) => !text.startsWith("NOT:")))];
    expect(run([STAMP], { pages })).toEqual({ ...STAMP_ISSUE, "EK1-22": "uncertain" });
  });

  it("is uncertain about every rule when images could not be inspected, keeping found issues", () => {
    expect(run([], { inspectionComplete: false })).toEqual(ALL_UNCERTAIN);
    expect(run([STUDENT], { inspectionComplete: false })).toEqual({ ...ALL_UNCERTAIN, "EK1-22": "issue" });
  });
});
