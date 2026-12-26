import type { PdfImageRegion, PdfPreviewPage } from "@stajz/adapter-documents";
import type { Finding } from "@stajz/contracts";

/** Combined image coverage from which a page counts as a scan. */
const SCAN_COVERAGE = 0.88;
/** A part of a tiled scan reduces the combined area by more than rounding noise when removed. */
const AREA_EPSILON = 0.001;

export type PdfImageRuleId = "EK1-19" | "EK1-20" | "EK1-22";

export interface PdfImageDecision {
  readonly status: "issue" | "uncertain";
  readonly location: Finding["location"];
  readonly explanation: string;
}

export interface PdfImageInput {
  readonly pages: readonly PdfPreviewPage[];
  readonly images: readonly PdfImageRegion[];
  readonly inspectionComplete: boolean;
}

type PageRegion = PdfImageRegion["location"];

interface Box {
  readonly page: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface Line {
  readonly text: string;
  readonly region: PageRegion;
}

const NOT_FORGERY = "İnsan incelemesi gerekir; bu görsel bulgu sahtecilik kararı değildir.";
const EXPLANATIONS = {
  issue: `İmza veya kaşe alanında PDF’e eklenmiş resim bulundu. ${NOT_FORGERY}`,
  uncertain: `PDF sayfasındaki resim nedeniyle imza veya kaşe alanı güvenle değerlendirilemedi. ${NOT_FORGERY}`,
  incomplete: `PDF içindeki resimler teknik nedenle incelenemedi. ${NOT_FORGERY}`,
};

function normalize(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("tr-TR").replace(/\s*\/\s*/g, "/");
}

const bottomOf = (region: PageRegion): number => region.y + region.height;
const rightOf = (region: PageRegion): number => region.x + region.width;

const find = (lines: readonly Line[], phrase: string): PageRegion | undefined =>
  lines.find((line) => line.text.includes(phrase))?.region;

/** İmza/Kaşe box: between the employer and student headings, right of every label and value there. */
function stampBox(lines: readonly Line[], page: number): Box | undefined {
  const employer = find(lines, "işveren veya yetkilinin");
  const student = find(lines, "öğrencinin onayı");
  if (employer === undefined || student === undefined) return undefined;
  const top = bottomOf(employer);
  const section = lines.filter(({ region }) => {
    const middle = region.y + region.height / 2;
    return middle > top && middle < student.y;
  });
  if (!section.some((line) => line.text.includes("imza/kaşe"))) return undefined;
  const left = Math.max(0, ...section.filter((line) => !line.text.includes("imza/kaşe")).map((line) => rightOf(line.region)));
  return { page, left, top, right: 1, bottom: student.y };
}

/** Student approval box: heading down to the "NOT:" line, left of the commission column. */
function studentBox(lines: readonly Line[], page: number): Box | undefined {
  const heading = find(lines, "öğrencinin onayı");
  const commission = find(lines, "bölüm staj komisyon yetkilisi onayı");
  if (heading === undefined || commission === undefined) return undefined;
  const note = lines.find((line) => line.text.startsWith("not:") && line.region.y > heading.y)?.region;
  if (note === undefined) return undefined;
  return { page, left: 0, top: heading.y, right: commission.x, bottom: note.y };
}

function unionArea(regions: readonly PageRegion[]): number {
  const xs = [...new Set(regions.flatMap((region) => [region.x, rightOf(region)]))].sort((a, b) => a - b);
  let area = 0;
  for (let index = 0; index < xs.length - 1; index += 1) {
    const left = xs[index]!;
    const right = xs[index + 1]!;
    const spans = regions
      .filter((region) => region.x < right && rightOf(region) > left)
      .sort((a, b) => a.y - b.y);
    let covered = 0;
    let end = 0;
    for (const span of spans) {
      covered += Math.max(0, bottomOf(span) - Math.max(end, span.y));
      end = Math.max(end, bottomOf(span));
    }
    area += (right - left) * covered;
  }
  return area;
}

/** Separates the scan itself from images that were added on top of it. */
function addedImages(regions: readonly PageRegion[]): { scanned: boolean; added: readonly PageRegion[] } {
  const total = unionArea(regions);
  if (total < SCAN_COVERAGE) return { scanned: false, added: regions };
  const added = regions.filter(
    (region) =>
      region.width * region.height < SCAN_COVERAGE &&
      total - unionArea(regions.filter((other) => other !== region)) <= AREA_EPSILON,
  );
  return { scanned: true, added };
}

/** Share of the image's area that lies inside the box. */
function shareInside(image: PageRegion, box: Box): number {
  if (image.page !== box.page) return 0;
  const width = Math.min(rightOf(image), box.right) - Math.max(image.x, box.left);
  const height = Math.min(bottomOf(image), box.bottom) - Math.max(image.y, box.top);
  return width > 0 && height > 0 ? (width * height) / (image.width * image.height) : 0;
}

/**
 * Model-free check for stamps and signatures pasted into a PDF as images (EK1-19, EK1-20, EK1-22).
 * Returns only the rules it has something to say about; it never passes a rule.
 */
export function evaluatePdfImages(input: PdfImageInput): ReadonlyMap<PdfImageRuleId, PdfImageDecision> {
  const pages = input.pages.map((page) => ({
    page: page.page,
    lines: page.segments.map((segment) => ({ text: normalize(segment.text), region: segment.location })),
  }));
  const title = pages
    .flatMap(({ page, lines }) => {
      const region = find(lines, "zorunlu staj kabul formu");
      return region === undefined ? [] : [{ page, bottom: bottomOf(region) }];
    })
    .at(0);
  const belowTitle = (image: PageRegion): boolean =>
    title === undefined ||
    image.page > title.page ||
    (image.page === title.page && image.y + image.height / 2 > title.bottom);

  const images = [...new Set(input.images.map((image) => image.location.page))].flatMap((page) => {
    const { scanned, added } = addedImages(input.images.filter((image) => image.location.page === page).map((image) => image.location));
    return added.map((region) => ({ region, scanned }));
  });

  const decisions = new Map<PdfImageRuleId, PdfImageDecision>();
  const decide = (ruleIds: readonly PdfImageRuleId[], status: "issue" | "uncertain", location: Finding["location"], explanation = EXPLANATIONS[status]): void => {
    for (const ruleId of ruleIds) {
      const current = decisions.get(ruleId)?.status;
      if (current === "issue" || current === status) continue;
      decisions.set(ruleId, { status, location, explanation });
    }
  };

  const targets = [
    { ruleIds: ["EK1-19", "EK1-20"], boxes: pages.flatMap(({ page, lines }) => stampBox(lines, page) ?? []) },
    { ruleIds: ["EK1-22"], boxes: pages.flatMap(({ page, lines }) => studentBox(lines, page) ?? []) },
  ] as const;
  for (const { ruleIds, boxes } of targets) {
    for (const { region, scanned } of images) {
      if (boxes.length === 0) {
        if (belowTitle(region)) decide(ruleIds, "uncertain", region);
        continue;
      }
      const share = Math.max(...boxes.map((box) => shareInside(region, box)));
      if (share >= 0.5) decide(ruleIds, scanned ? "uncertain" : "issue", region);
      else if (share >= 0.1) decide(ruleIds, "uncertain", region);
    }
  }

  if (!input.inspectionComplete) {
    decide(["EK1-19", "EK1-20", "EK1-22"], "uncertain", { kind: "document" }, EXPLANATIONS.incomplete);
  }
  return decisions;
}

/** A code issue overrides the model; code uncertainty only withdraws the model's pass. */
export function applyPdfImageDecisions(findings: readonly Finding[], input: PdfImageInput): Finding[] {
  const decisions = evaluatePdfImages(input);
  return findings.map((finding) => {
    const decision = decisions.get(finding.ruleId as PdfImageRuleId);
    if (decision === undefined || (decision.status === "uncertain" && finding.status !== "pass")) return finding;
    return {
      id: finding.id,
      ruleId: finding.ruleId,
      ruleVersion: finding.ruleVersion,
      document: finding.document,
      status: decision.status,
      sourceType: "deterministic_rule",
      blocksSubmission: false,
      explanation: decision.explanation,
      location: decision.location,
    };
  });
}
