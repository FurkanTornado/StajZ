import { readdir, readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readDocx } from "../../../../../packages/adapters/documents/src/docx-reader.js";
import { readXlsx } from "../../../../../packages/adapters/documents/src/xlsx-reader.js";
import type { SessionUser } from "@stajz/contracts";
import {
  buildSyntheticDocx,
  buildSyntheticXlsx,
} from "../../../../../packages/adapters/documents/src/test-helpers.js";
import { findRoute } from "../../routing.js";
import {
  createHttpDocumentCheckClient,
  DocumentCheckApiError,
  IdempotencyKeyManager,
} from "./client.js";
import { DocxPreviewView } from "./DocxPreviewView.js";
import {
  aggregateDocumentFindings,
  countReviewBreakdown,
  filterFindings,
  formatDocumentTypeLabel,
  formatFindingsCountLabel,
  formatLocationLabel,
  formatReviewBreakdownText,
  getAttentionCount,
  getCoLocatedFindings,
  getFindingPresentation,
  getLocationKey,
  groupFindingsByLocation,
  isAttentionFinding,
  loadFindingsByDocument,
  pickLeadAttentionFinding,
  sortDocumentsByAttention,
  statusFilterLabel,
  summarizeFindings,
} from "./findings-model.js";
import { FindingsPanel } from "./FindingsPanel.js";
import {
  columnLettersToIndex,
  indexToColumnLetters,
  isXlsxCellInRange,
  normalizePageRegion,
  pageRegionToPercentBox,
  pageRegionToPixelBox,
  parseXlsxRange,
  splitTextByRange,
} from "./geometry.js";
import { createMockDocumentCheckClient } from "./mock-client.js";
import { buildSyntheticEk1Pdf, buildSyntheticScanPng } from "./mock-fixtures.js";
import { getMarkerBadgeSide } from "./marker-hit-area.js";
import { documentCheckRoutes } from "./routes.js";
import { getToneStyles } from "./styles.js";
import type {
  AnalysisJobDetailResponse,
  DocumentCheckClient,
  DocumentFindingItem,
  DocumentVersionItem,
} from "./types.js";
import {
  buildVersionMetadataMap,
  loadVersionSnapshot,
  normalizeAnalysisStatus,
  resolveVersionAnalysisStatus,
  startJobPoller,
  startVersionStatusPoller,
  VersionLoadGuard,
} from "./version-loader.js";
import { XlsxPreviewView } from "./XlsxPreviewView.js";

function makeFinding(overrides: Partial<DocumentFindingItem>): DocumentFindingItem {
  return {
    findingId: "f-default",
    ruleId: "EK1-07",
    ruleSetVersionId: "rsv-1",
    status: "issue",
    sourceType: "deterministic_rule",
    blocksSubmission: true,
    requiresHumanReview: false,
    summary: "Örnek bulgu",
    recommendedAction: "Alanı düzeltin.",
    location: { kind: "document" },
    ...overrides,
  };
}

function makeVersion(overrides: Partial<DocumentVersionItem>): DocumentVersionItem {
  return {
    versionId: "ver-1",
    versionNumber: 1,
    isCurrent: true,
    sha256: "a".repeat(64),
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    byteSize: 1024,
    scanStatus: "clean",
    analysisStatus: "completed",
    createdAt: "2027-06-01T10:00:00Z",
    ...overrides,
  };
}

describe("document-check geometry calculations", () => {
  it("converts page_region to zoom-invariant percentages and proportional pixel boxes", () => {
    const region = { kind: "page_region" as const, page: 1, x: 0.5, y: 0.25, width: 0.4, height: 0.1 };
    const percent = pageRegionToPercentBox(region);
    expect(percent).toEqual({
      leftPercent: 50,
      topPercent: 25,
      widthPercent: 40,
      heightPercent: 10,
    });

    const box1x = pageRegionToPixelBox(region, 600, 800);
    const box2x = pageRegionToPixelBox(region, 1200, 1600);
    expect(box1x).toEqual({ left: 300, top: 200, width: 240, height: 80 });
    expect(box2x).toEqual({ left: 600, top: 400, width: 480, height: 160 });
    expect(box2x!.left / 1200).toBeCloseTo(box1x!.left / 600, 6);
    expect(box2x!.top / 1600).toBeCloseTo(box1x!.top / 800, 6);
  });

  it("clamps overflowing page_region bounds and rejects invalid coordinates", () => {
    const clamped = normalizePageRegion({
      kind: "page_region",
      page: 2,
      x: 0.8,
      y: 0.9,
      width: 0.5,
      height: 0.5,
    });
    expect(clamped).not.toBeNull();
    expect(clamped!.x + clamped!.width).toBeLessThanOrEqual(1);
    expect(clamped!.y + clamped!.height).toBeLessThanOrEqual(1);

    expect(
      normalizePageRegion({ kind: "page_region", page: 0, x: 0.1, y: 0.1, width: 0.2, height: 0.2 }),
    ).toBeNull();
    expect(
      normalizePageRegion({ kind: "page_region", page: 1, x: 0.1, y: 0.1, width: 0, height: 0.2 }),
    ).toBeNull();
  });

  it("parses XLSX single cells, multi-cell ranges, and multi-letter columns", () => {
    expect(columnLettersToIndex("A")).toBe(1);
    expect(columnLettersToIndex("Z")).toBe(26);
    expect(columnLettersToIndex("AA")).toBe(27);
    expect(indexToColumnLetters(27)).toBe("AA");

    expect(parseXlsxRange("C10")).toEqual({
      start: { column: "C", columnIndex: 3, row: 10 },
      end: { column: "C", columnIndex: 3, row: 10 },
    });
    expect(parseXlsxRange("C9:B8")).toEqual({
      start: { column: "B", columnIndex: 2, row: 8 },
      end: { column: "C", columnIndex: 3, row: 9 },
    });

    expect(isXlsxCellInRange("C", 10, "C10")).toBe(true);
    expect(isXlsxCellInRange("B", 10, "C10")).toBe(false);
    expect(isXlsxCellInRange("B", 8, "B8:C9")).toBe(true);
    expect(isXlsxCellInRange("C", 9, "B8:C9")).toBe(true);
    expect(isXlsxCellInRange("D", 9, "B8:C9")).toBe(false);
    expect(isXlsxCellInRange("AB", 14, "AA12:AC15")).toBe(true);
    expect(parseXlsxRange("INVALID")).toBeNull();
  });

  it("slices DOCX plain text safely without creating HTML", () => {
    const raw = "<script>alert(1)</script> 19 iş günü";
    expect(splitTextByRange(raw, { start: 26, end: 36 })).toEqual({
      before: "<script>alert(1)</script> ",
      highlight: "19 iş günü",
      after: "",
      applied: true,
    });
    expect(splitTextByRange(raw, undefined)).toEqual({
      before: "",
      highlight: raw,
      after: "",
      applied: false,
    });
    expect(splitTextByRange(raw, { start: 10, end: 5 }).applied).toBe(false);
  });
});

describe("document-check findings model (all 5 locations and all 5 statuses)", () => {
  const allFiveFindings: DocumentFindingItem[] = [
    makeFinding({
      findingId: "f1-issue-page",
      ruleId: "EK1-07",
      status: "issue",
      sourceType: "deterministic_rule",
      blocksSubmission: true,
      location: { kind: "page_region", page: 1, x: 0.5, y: 0.3, width: 0.4, height: 0.06 },
    }),
    makeFinding({
      findingId: "f2-uncertain-same-page",
      ruleId: "EK1-07M",
      status: "uncertain",
      sourceType: "ai",
      blocksSubmission: false,
      requiresHumanReview: true,
      location: { kind: "page_region", page: 1, x: 0.5, y: 0.3, width: 0.4, height: 0.06 },
      aiExecution: {
        mode: "mock",
        isMock: true,
        providerId: "mock-local",
        modelId: "mock-v1",
        modelVersion: "1.0",
        taskProfileId: "ek1",
        taskProfileVersion: "v1",
      },
    }),
    makeFinding({
      findingId: "f3-pass-docx-p",
      ruleId: "DLK-01",
      status: "pass",
      sourceType: "deterministic_rule",
      blocksSubmission: false,
      location: { kind: "docx_paragraph", paragraphIndex: 0 },
    }),
    makeFinding({
      findingId: "f4-na-docx-cell",
      ruleId: "DLK-02",
      status: "not_applicable",
      sourceType: "deterministic_rule",
      blocksSubmission: false,
      location: { kind: "docx_table_cell", tableIndex: 0, rowIndex: 1, cellIndex: 1 },
    }),
    makeFinding({
      findingId: "f5-tech-xlsx",
      ruleId: "TKV-99",
      status: "technical_error",
      sourceType: "system",
      blocksSubmission: false,
      requiresHumanReview: true,
      location: { kind: "xlsx_cell", sheetName: "Takvim", range: "C10" },
    }),
    makeFinding({
      findingId: "f6-doc-wide",
      ruleId: "EK1-00",
      status: "not_applicable",
      sourceType: "deterministic_rule",
      blocksSubmission: false,
      location: { kind: "document" },
    }),
  ];

  it("distinguishes pass, issue, uncertain, and technical_error in text and only blocks submission when blocksSubmission is true", () => {
    expect(getFindingPresentation(allFiveFindings[0]!)).toMatchObject({
      label: "Kesin eksik",
      blocksSubmission: true,
      isTechnicalError: false,
    });
    expect(getFindingPresentation(allFiveFindings[1]!)).toMatchObject({
      label: "Belirsiz · Komisyon bakacak",
      blocksSubmission: false,
      isTechnicalError: false,
    });
    expect(getFindingPresentation(allFiveFindings[2]!)).toMatchObject({
      label: "Geçerli",
      blocksSubmission: false,
    });
    expect(getFindingPresentation(allFiveFindings[3]!)).toMatchObject({
      label: "Uygulanmaz",
      blocksSubmission: false,
    });
    expect(getFindingPresentation(allFiveFindings[4]!)).toMatchObject({
      label: "Teknik hata",
      blocksSubmission: false,
      isTechnicalError: true,
    });

    // AI kaynaklı issue blocksSubmission: false ise gönderimi engellemez ve yazıyla belirsizden ayrılır.
    const nonBlockingIssue = makeFinding({
      status: "issue",
      sourceType: "ai",
      blocksSubmission: false,
    });
    expect(getFindingPresentation(nonBlockingIssue)).toMatchObject({
      label: "Hatalı · Komisyon bakacak",
      blocksSubmission: false,
    });

    expect(statusFilterLabel("attention")).toBe("Öne çıkanlar");
    expect(statusFilterLabel("pass")).toBe("Geçerli");
    expect(statusFilterLabel("issue")).toBe("Hatalı");
    expect(statusFilterLabel("uncertain")).toBe("Belirsiz");
    expect(statusFilterLabel("technical_error")).toBe("Teknik hata");

    expect(isAttentionFinding(allFiveFindings[0]!)).toBe(true);
    expect(isAttentionFinding(allFiveFindings[1]!)).toBe(true);
    expect(isAttentionFinding(allFiveFindings[2]!)).toBe(false);
    expect(isAttentionFinding(allFiveFindings[3]!)).toBe(false);
    expect(isAttentionFinding(allFiveFindings[4]!)).toBe(true);
    expect(filterFindings(allFiveFindings, "attention").map((f) => f.findingId)).toEqual([
      "f1-issue-page",
      "f2-uncertain-same-page",
      "f5-tech-xlsx",
    ]);
    expect(filterFindings(allFiveFindings, "pass").map((f) => f.findingId)).toEqual([
      "f3-pass-docx-p",
    ]);

    const summary = summarizeFindings(allFiveFindings);
    expect(summary).toEqual({
      totalCount: 6,
      blockingCount: 1,
      reviewCount: 1,
      passCount: 1,
      notApplicableCount: 2,
      technicalErrorCount: 1,
      hasMockAi: true,
    });
  });

  it("renders 'Gönderimi engeller' only for blocksSubmission: true and labels mock AI findings visibly", () => {
    const blockingHtml = renderToStaticMarkup(
      createElement(FindingsPanel, {
        findings: allFiveFindings,
        summary: summarizeFindings(allFiveFindings),
        selectedFindingId: "f1-issue-page",
        reducedMotion: true,
        focusFindingSignal: 0,
        onSelectFinding: () => {},
        onJumpToMarker: () => {},
      }),
    );
    expect(blockingHtml).toContain("Kesin eksik");
    expect(blockingHtml).toContain("Belirsiz · Komisyon bakacak");
    expect(blockingHtml).toContain("Geçerli");
    expect(blockingHtml).toContain("Teknik hata");
    expect(blockingHtml).toContain("Gönderimi engeller");
    expect(blockingHtml).toContain("Mock AI");

    const uncertainHtml = renderToStaticMarkup(
      createElement(FindingsPanel, {
        findings: allFiveFindings,
        summary: summarizeFindings(allFiveFindings),
        selectedFindingId: "f2-uncertain-same-page",
        reducedMotion: true,
        focusFindingSignal: 0,
        onSelectFinding: () => {},
        onJumpToMarker: () => {},
      }),
    );
    expect(uncertainHtml).toContain("Gönderimi engellemez");
    expect(uncertainHtml).toContain("Mock AI sonucu");
    expect(uncertainHtml).not.toContain(">Gönderimi engeller<");
  });

  it("uses translucent highlighter colors and a thin selected edge without marker outlines", () => {
    const expectedColors = {
      blocking: [
        "var(--document-marker-blocking-fill)",
        "var(--document-marker-blocking-fill-active)",
        "var(--document-marker-blocking-outline)",
      ],
      review: [
        "var(--document-marker-review-fill)",
        "var(--document-marker-review-fill-active)",
        "var(--document-marker-review-outline)",
      ],
      pass: [
        "var(--document-marker-pass-fill)",
        "var(--document-marker-pass-fill-active)",
        "var(--document-marker-pass-outline)",
      ],
    } as const;

    for (const tone of ["blocking", "review", "pass", "technical", "neutral"] as const) {
      const styles = getToneStyles(tone);
      expect(styles.markerStyle.mixBlendMode).toBe("multiply");
      expect(styles.activeMarkerStyle.mixBlendMode).toBe("multiply");
      expect(String(styles.markerStyle.boxShadow)).toMatch(/^0 0 0 2px /);
      expect(String(styles.activeMarkerStyle.boxShadow)).toMatch(/^0 0 0 2px white, 0 0 0 3px /);
      expect(styles.markerStyle.outline).toBeUndefined();
      expect(styles.activeMarkerStyle.outline).toBeUndefined();
      expect(styles.markerStyle.outlineWidth).toBeUndefined();
      expect(styles.activeMarkerStyle.outlineWidth).toBeUndefined();
    }

    for (const tone of ["blocking", "review", "pass"] as const) {
      const [fill, activeFill, outline] = expectedColors[tone];
      const styles = getToneStyles(tone);
      expect(styles.markerStyle.backgroundColor).toBe(fill);
      expect(styles.markerStyle.boxShadow).toBe(`0 0 0 2px ${fill}`);
      expect(styles.activeMarkerStyle.backgroundColor).toBe(activeFill);
      expect(styles.activeMarkerStyle.boxShadow).toBe(`0 0 0 2px white, 0 0 0 3px ${outline}`);
    }
  });

  it("places the count badge 3px to the right when it fits and to the left when it does not", () => {
    const overlay = { left: 0, right: 400 };
    expect(getMarkerBadgeSide({ left: 300, right: 360 }, overlay, 24)).toBe("right");
    expect(getMarkerBadgeSide({ left: 340, right: 380 }, overlay, 24)).toBe("left");
  });

  it("groups co-located findings together and never creates markers for document-wide findings", () => {
    const groups = groupFindingsByLocation(allFiveFindings);
    expect(groups).toHaveLength(4);
    expect(groups.some((g) => g.locationKey === "document")).toBe(false);

    const sharedKey = getLocationKey(allFiveFindings[0]!.location);
    const sharedGroup = groups.find((g) => g.locationKey === sharedKey);
    expect(sharedGroup).toBeDefined();
    expect(sharedGroup!.findings.map((f) => f.findingId)).toEqual([
      "f1-issue-page",
      "f2-uncertain-same-page",
    ]);
    expect(sharedGroup!.primaryLabel).toBe("Kesin eksik");
    expect(sharedGroup!.hasBlocking).toBe(true);

    const coLocated = getCoLocatedFindings(allFiveFindings, "f2-uncertain-same-page");
    expect(coLocated.map((f) => f.findingId)).toEqual([
      "f1-issue-page",
      "f2-uncertain-same-page",
    ]);
    expect(getCoLocatedFindings(allFiveFindings, "f6-doc-wide")).toEqual([]);
  });

  it("formats readable labels for all 5 location kinds", () => {
    expect(formatLocationLabel(allFiveFindings[0]!.location)).toBe("Sayfa 1");
    expect(formatLocationLabel(allFiveFindings[2]!.location)).toBe("Paragraf 1");
    expect(formatLocationLabel(allFiveFindings[3]!.location)).toBe("Tablo 1, satır 2, sütun 2");
    expect(formatLocationLabel(allFiveFindings[4]!.location)).toBe("Takvim · C10");
    expect(formatLocationLabel(allFiveFindings[5]!.location)).toBe("Belge geneli");
  });
});

describe("real API preview format verification for XLSX and DOCX markers", () => {
  it("renders markers accurately on real readXlsx preview output including single cells, ranges, and XSS plain text", async () => {
    const bytes = buildSyntheticXlsx({
      sheets: [
        {
          name: "Takvim",
          cells: [
            { ref: "A1", type: "inlineStr", value: "Tarih" },
            { ref: "B1", type: "inlineStr", value: "Gün" },
            { ref: "C1", type: "inlineStr", value: "Saat" },
            { ref: "A2", type: "inlineStr", value: "15 Temmuz" },
            { ref: "B2", type: "inlineStr", value: "<script>alert(1)</script>" },
            { ref: "C2", value: "8" },
            { ref: "B3", type: "inlineStr", value: "Cumartesi" },
            { ref: "C3", formula: "SUM(C2:C2)", value: "8" },
          ],
        },
        {
          name: "Özet",
          cells: [{ ref: "A1", type: "inlineStr", value: "Toplam" }],
        },
      ],
    });
    const read = readXlsx(bytes, { id: "doc-xlsx", type: "xlsx", version: 1 });
    expect(read.preview.kind).toBe("xlsx");

    // Gerçek API yanıtı doğrulamasından geçtiğini kontrol et.
    const apiPayload = {
      versionId: "00000000-0000-4000-8000-000000000101",
      applicationDocumentType: "DESTEKLEYICI",
      contentKind: read.preview.kind,
      safeContent: read.preview,
    };
    const httpClient = createHttpDocumentCheckClient(async () =>
      new Response(JSON.stringify(apiPayload), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const validated = await httpClient.getPreviewContent(apiPayload.versionId);
    expect(validated.safeContent.kind).toBe("xlsx");

    const xlsxFindings: DocumentFindingItem[] = [
      makeFinding({
        findingId: "f-xlsx-single",
        ruleId: "TKV-01",
        status: "issue",
        blocksSubmission: true,
        summary: "Resmî tatilde çalışma saati girilmiş.",
        location: { kind: "xlsx_cell", sheetName: "Takvim", range: "C2" },
      }),
      makeFinding({
        findingId: "f-xlsx-range",
        ruleId: "TKV-02",
        status: "uncertain",
        sourceType: "ai",
        blocksSubmission: false,
        summary: "Hafta sonu satırı komisyon kontrolü gerektiriyor.",
        location: { kind: "xlsx_cell", sheetName: "Takvim", range: "B3:C3" },
      }),
    ];
    const groups = groupFindingsByLocation(xlsxFindings);
    expect(groups).toHaveLength(2);

    if (validated.safeContent.kind === "xlsx") {
      const html = renderToStaticMarkup(
        createElement(XlsxPreviewView, {
          preview: validated.safeContent,
          locationGroups: groups,
          selectedLocationKey: getLocationKey(xlsxFindings[0]!.location),
          selectedFindingId: "f-xlsx-single",
          reducedMotion: true,
          focusMarkerSignal: 0,
          onActivateGroup: () => {},
          onJumpToFindings: () => {},
        }),
      );
      expect(html).toContain('data-xlsx-cell="C2" data-xlsx-highlighted="true"');
      expect(html).toContain('data-xlsx-cell="B3" data-xlsx-highlighted="true"');
      expect(html).toContain('data-xlsx-cell="C3" data-xlsx-highlighted="true"');
      expect(html).toContain('data-marker-selected="true"');
      expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(html).not.toContain("<script>");
    }
  });

  it("renders markers accurately on real readDocx preview output including paragraphs, textRange, and table cells", async () => {
    const bytes = buildSyntheticDocx({
      paragraphs: [
        "Staj Komisyonu Başkanlığına",
        "Toplam 19 iş günü staj yapacağım. <script>alert('xss')</script>",
      ],
      tables: [{ rows: [["Firma", "Tarih"], ["Mavi Kıyı", ""]] }],
    });
    const read = readDocx(bytes, { id: "doc-docx", type: "docx", version: 1 });
    expect(read.preview.kind).toBe("docx");

    const apiPayload = {
      versionId: "00000000-0000-4000-8000-000000000102",
      applicationDocumentType: "DESTEKLEYICI",
      contentKind: read.preview.kind,
      safeContent: read.preview,
    };
    const httpClient = createHttpDocumentCheckClient(async () =>
      new Response(JSON.stringify(apiPayload), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const validated = await httpClient.getPreviewContent(apiPayload.versionId);
    expect(validated.safeContent.kind).toBe("docx");

    const docxFindings: DocumentFindingItem[] = [
      makeFinding({
        findingId: "f-docx-p",
        ruleId: "DLK-01",
        status: "issue",
        blocksSubmission: true,
        summary: "Staj süresi 20 iş gününden kısa.",
        location: { kind: "docx_paragraph", paragraphIndex: 1, textRange: { start: 7, end: 17 } },
      }),
      makeFinding({
        findingId: "f-docx-cell",
        ruleId: "DLK-02",
        status: "issue",
        blocksSubmission: true,
        summary: "Tarih hücresi boş.",
        location: { kind: "docx_table_cell", tableIndex: 0, rowIndex: 1, cellIndex: 1 },
      }),
    ];
    const groups = groupFindingsByLocation(docxFindings);
    expect(groups).toHaveLength(2);

    if (validated.safeContent.kind === "docx") {
      const html = renderToStaticMarkup(
        createElement(DocxPreviewView, {
          preview: validated.safeContent,
          locationGroups: groups,
          selectedLocationKey: getLocationKey(docxFindings[0]!.location),
          selectedFindingId: "f-docx-p",
          reducedMotion: true,
          focusMarkerSignal: 0,
          onActivateGroup: () => {},
          onJumpToFindings: () => {},
        }),
      );
      expect(html).toContain('data-marker-key="docx_paragraph:1"');
      expect(html).toContain('data-marker-key="docx_table_cell:0:1:1"');
      expect(html).toContain("<mark");
      expect(html).toContain("19 iş günü");
      expect(html).toContain("Boş bırakılmış");
      expect(html).not.toContain("<script>");
    }
  });
});

describe("version switching race protection and polling lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ignores stale version responses that resolve after switching to a newer version", async () => {
    let resolveSlowV1!: (value: { versionId: string; applicationDocumentType: string; contentKind: "docx"; safeContent: { kind: "docx"; blocks: [] } }) => void;
    const slowV1Promise = new Promise<{ versionId: string; applicationDocumentType: string; contentKind: "docx"; safeContent: { kind: "docx"; blocks: [] } }>((resolve) => {
      resolveSlowV1 = resolve;
    });

    const client: DocumentCheckClient = {
      isMockClient: true,
      getApplicationDocuments: async () => ({ items: [], documentTypes: [] }),
      getDocumentVersions: async () => ({
        documentId: "d1",
        applicationDocumentType: "Dilekçe",
        currentVersionId: "ver-2",
        items: [],
      }),
      getPreviewContent: async (versionId) => {
        if (versionId === "ver-1") return slowV1Promise;
        return {
          versionId: "ver-2",
          applicationDocumentType: "Dilekçe",
          contentKind: "docx",
          safeContent: { kind: "docx", blocks: [] },
        };
      },
      getVersionFindings: async (versionId) => ({
        documentVersionId: versionId,
        isCurrentVersion: versionId === "ver-2",
        ruleSetVersionId: "rsv-1",
        items: [
          makeFinding({
            findingId: `finding-${versionId}`,
            summary: `Bulgu ${versionId}`,
          }),
        ],
      }),
      createAnalysisJob: async () => {
        throw new Error("not used");
      },
      getAnalysisJob: async () => {
        throw new Error("not used");
      },
      downloadVersionBytes: async () => new Uint8Array(0),
      getDownloadUrl: (versionId) => `/api/v1/document-versions/${versionId}/download`,
    };

    const guard = new VersionLoadGuard();
    let committedVersionId: string | null = null;
    let committedFindingIds: string[] = [];

    const req1 = guard.begin("ver-1");
    const task1 = loadVersionSnapshot(client, makeVersion({ versionId: "ver-1", isCurrent: false }), req1.signal).then(
      (snap) => {
        if (guard.isCurrent(req1.token, "ver-1")) {
          committedVersionId = snap.versionId;
          committedFindingIds = snap.findings?.items.map((i) => i.findingId) ?? [];
        }
      },
    );

    const req2 = guard.begin("ver-2");
    expect(req1.signal.aborted).toBe(true);
    expect(req2.signal.aborted).toBe(false);

    const snap2 = await loadVersionSnapshot(client, makeVersion({ versionId: "ver-2", isCurrent: true }), req2.signal);
    if (guard.isCurrent(req2.token, "ver-2")) {
      committedVersionId = snap2.versionId;
      committedFindingIds = snap2.findings?.items.map((i) => i.findingId) ?? [];
    }
    expect(committedVersionId).toBe("ver-2");
    expect(committedFindingIds).toEqual(["finding-ver-2"]);

    resolveSlowV1({
      versionId: "ver-1",
      applicationDocumentType: "Dilekçe",
      contentKind: "docx",
      safeContent: { kind: "docx", blocks: [] },
    });
    await task1;

    expect(committedVersionId).toBe("ver-2");
    expect(committedFindingIds).toEqual(["finding-ver-2"]);
  });

  it("polls queued/running analysis jobs and stops cleanly on terminal state or unmount", async () => {
    vi.useFakeTimers();
    const statuses: AnalysisJobDetailResponse["status"][] = ["queued", "running", "completed"];
    let pollCalls = 0;
    const seen: string[] = [];

    const poller = startJobPoller({
      jobId: "job-1",
      intervalMs: 1000,
      poll: async (jobId) => {
        const status = statuses[Math.min(pollCalls, statuses.length - 1)]!;
        pollCalls += 1;
        return {
          jobId,
          analysisRunId: "run-1",
          runNumber: 1,
          documentVersionId: "ver-1",
          isCurrentVersion: true,
          isLatestForVersion: status === "completed",
          status,
          ruleSetVersionId: "rsv-1",
          policyVersionId: "pol-1",
          analysisProfileVersion: 1,
          triggerKind: "auto_upload",
          requiresHumanReview: false,
          aiExecution: {
            mode: "mock",
            isMock: true,
            providerId: "mock",
            modelId: "mock-v1",
            modelVersion: "1",
            taskProfileId: "ek1",
            taskProfileVersion: "v1",
          },
        };
      },
      onUpdate: (job) => seen.push(job.status),
      onError: () => {
        throw new Error("unexpected error");
      },
    });

    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(5000);

    expect(seen).toEqual(["queued", "running", "completed"]);
    expect(pollCalls).toBe(3);
    poller.stop();

    let unmountCalls = 0;
    const unmountPoller = startJobPoller({
      jobId: "job-2",
      intervalMs: 1000,
      poll: async () => {
        unmountCalls += 1;
        throw new Error("should not run after stop");
      },
      onUpdate: () => {},
      onError: () => {},
    });
    unmountPoller.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(unmountCalls).toBe(0);
  });

  it("polls version list when activeJobId is absent and stops on completion or version change/unmount", async () => {
    vi.useFakeTimers();
    const statuses = ["queued", "running", "completed"] as const;
    let pollCalls = 0;
    const seen: (string | undefined)[] = [];

    const poller = startVersionStatusPoller({
      versionId: "ver-1",
      intervalMs: 1000,
      poll: async () => {
        const status = statuses[Math.min(pollCalls, statuses.length - 1)]!;
        pollCalls += 1;
        return {
          versions: {
            documentId: "doc-1",
            applicationDocumentType: "EK-1",
            currentVersionId: "ver-1",
            items: [makeVersion({ versionId: "ver-1", analysisStatus: status })],
          },
          status,
        };
      },
      onUpdate: (snap) => seen.push(snap.status),
      onError: () => {
        throw new Error("unexpected error");
      },
    });

    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(5000);

    expect(seen).toEqual(["queued", "running", "completed"]);
    expect(pollCalls).toBe(3);
    poller.stop();

    // Sürüm değişince / sayfa kapanınca istek durur ve sinyal iptal edilir.
    let abortedSeen = false;
    let callsAfterStop = 0;
    const abortablePoller = startVersionStatusPoller({
      versionId: "ver-2",
      intervalMs: 500,
      poll: async (signal) => {
        callsAfterStop += 1;
        signal.addEventListener("abort", () => {
          abortedSeen = true;
        });
        return new Promise(() => {
          // Bilerek askıda bırakılır; stop() çağrısı signal'ı iptal etmelidir.
        });
      },
      onUpdate: () => {},
      onError: () => {},
    });

    await vi.advanceTimersByTimeAsync(500);
    expect(callsAfterStop).toBe(1);
    abortablePoller.stop();
    expect(abortedSeen).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(callsAfterStop).toBe(1);
  });

  it("merges application document metadata with version list status accurately", () => {
    const metaMap = buildVersionMetadataMap({
      documentId: "doc-1",
      applicationDocumentType: "EK-1",
      currentVersionId: "ver-1",
      versions: [
        {
          versionId: "ver-1",
          versionNumber: 1,
          fileNameSafe: "ek1.pdf",
          mimeType: "application/pdf",
          byteSize: 500,
          scanStatus: "clean",
          isCurrent: true,
          activeJobId: "job-123",
          analysisStatus: "queued",
          createdAt: "2027-06-01T10:00:00Z",
        },
      ],
    });
    const meta = metaMap.get("ver-1");
    expect(meta).toEqual({
      fileNameSafe: "ek1.pdf",
      activeJobId: "job-123",
      analysisStatus: "queued",
    });
    // versionHistory aktif koşuda analysisStatus döndürmese bile metadata'daki queued durumu korunur.
    const verWithoutStatus = makeVersion({ versionId: "ver-1" });
    delete verWithoutStatus.analysisStatus;
    expect(resolveVersionAnalysisStatus(verWithoutStatus, meta)).toBe("queued");
    expect(normalizeAnalysisStatus("unknown")).toBeUndefined();
  });
});

describe("HTTP contract client, error differentiation, and response validation", () => {
  it("calls exact contract endpoints, supports integer analysisProfileVersion and null jobId, and separates 401/403/404/409/503", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes("/applications/") && url.endsWith("/documents")) {
        return new Response(
          JSON.stringify({ items: [], documentTypes: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/versions")) {
        return new Response(
          JSON.stringify({ documentId: "doc 1", applicationDocumentType: "EK-1", currentVersionId: "v1", items: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/analysis-jobs") && init?.method === "POST") {
        if (url.includes("v-conflict")) {
          return new Response(
            JSON.stringify({
              error: {
                code: "APPLICATION_NOT_EDITABLE",
                message: "Bu başvuru durumunda öğrenci analizi başlatamaz.",
                requestId: "req-409",
                retryable: false,
              },
            }),
            { status: 409, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("v-unavail")) {
          return new Response(
            JSON.stringify({
              error: {
                code: "ANALYSIS_QUEUE_UNAVAILABLE",
                message: "Belge analizi kuyruğu kullanılamıyor.",
                requestId: "req-503",
                retryable: true,
              },
            }),
            { status: 503, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            jobId: null,
            analysisRunId: "r1",
            runNumber: 2,
            documentVersionId: "v1",
            status: "queued",
            ruleSetVersionId: "rsv-1",
            analysisProfileVersion: 1,
            triggerKind: "manual_retry",
            reused: false,
            aiExecution: { mode: "disabled", isMock: false, providerId: null, modelId: null, modelVersion: null, taskProfileId: "t", taskProfileVersion: "1" },
          }),
          { status: 202, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("v-forbidden")) {
        return new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "Yetki yok", requestId: "req403", retryable: false } }), {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/preview-content")) {
        return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Bulunamadı", requestId: "req404", retryable: false } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/findings")) {
        return new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Oturum yok", requestId: "req401", retryable: false } }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      throw new TypeError("Failed to fetch");
    };

    const client = createHttpDocumentCheckClient(mockFetch);
    expect(client.isMockClient).toBe(false);

    await client.getApplicationDocuments("app 1");
    expect(calls[0]?.url).toBe("/api/v1/applications/app%201/documents");

    await client.getDocumentVersions("doc 1");
    expect(calls[1]?.url).toBe("/api/v1/documents/doc%201/versions");

    const started = await client.createAnalysisJob(
      "v1",
      { forceRerun: true, reason: "retry_after_error" },
      { csrfToken: "csrf-abc", idempotencyKey: "idem-1" },
    );
    expect(started.jobId).toBeNull();
    expect(started.analysisProfileVersion).toBe(1);
    const headers = calls[2]?.init?.headers as Record<string, string>;
    expect(headers["x-csrf-token"]).toBe("csrf-abc");
    expect(headers["idempotency-key"]).toBe("idem-1");

    await expect(
      client.createAnalysisJob("v-conflict", { forceRerun: true, reason: "retry_after_error" }, { csrfToken: "c", idempotencyKey: "k1" }),
    ).rejects.toMatchObject({ kind: "conflict", status: 409, code: "APPLICATION_NOT_EDITABLE", retryable: false });

    await expect(
      client.createAnalysisJob("v-unavail", { forceRerun: true, reason: "retry_after_error" }, { csrfToken: "c", idempotencyKey: "k2" }),
    ).rejects.toMatchObject({ kind: "service_unavailable", status: 503, retryable: true });

    await expect(client.getPreviewContent("v-forbidden")).rejects.toMatchObject({
      kind: "forbidden",
      status: 403,
      retryable: false,
    });
    await expect(client.getPreviewContent("v1")).rejects.toMatchObject({
      kind: "not_found",
      status: 404,
      retryable: false,
    });
    await expect(client.getVersionFindings("v1")).rejects.toMatchObject({
      kind: "unauthorized",
      status: 401,
      retryable: false,
    });
    await expect(client.getAnalysisJob("j1")).rejects.toBeInstanceOf(DocumentCheckApiError);
    await expect(client.getAnalysisJob("j1")).rejects.toMatchObject({
      kind: "network",
      retryable: true,
    });

    const idem = new IdempotencyKeyManager();
    const k1 = idem.getOrCreate("retry:v1", "same", () => "k-1");
    expect(idem.getOrCreate("retry:v1", "same", () => "k-2")).toBe(k1);
    idem.clear("retry:v1");
    expect(idem.getOrCreate("retry:v1", "same", () => "k-3")).toBe("k-3");
  });

  it("rejects malformed or incomplete 200 responses as retryable invalid_response instead of crashing the UI", async () => {
    const brokenJsonClient = createHttpDocumentCheckClient(async () =>
      new Response("<html>unexpected gateway page</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    await expect(brokenJsonClient.getDocumentVersions("doc-1")).rejects.toMatchObject({
      kind: "invalid_response",
      retryable: true,
    });

    const incompleteClient = createHttpDocumentCheckClient(async (input) => {
      const url = String(input);
      if (url.includes("/versions")) {
        return new Response(JSON.stringify({ documentId: "doc-1" }), { status: 200 });
      }
      if (url.includes("/preview-content")) {
        return new Response(
          JSON.stringify({ versionId: "v1", applicationDocumentType: "EK-1", contentKind: "docx", safeContent: { kind: "docx" } }),
          { status: 200 },
        );
      }
      if (url.includes("/findings")) {
        return new Response(
          JSON.stringify({ documentVersionId: "v1", isCurrentVersion: true, ruleSetVersionId: "r1", items: [{ findingId: "f1" }] }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    await expect(incompleteClient.getDocumentVersions("doc-1")).rejects.toMatchObject({
      kind: "invalid_response",
      retryable: true,
    });
    await expect(incompleteClient.getPreviewContent("v1")).rejects.toMatchObject({
      kind: "invalid_response",
      retryable: true,
    });
    await expect(incompleteClient.getVersionFindings("v1")).rejects.toMatchObject({
      kind: "invalid_response",
      retryable: true,
    });
    await expect(incompleteClient.getApplicationDocuments("app-1")).rejects.toMatchObject({
      kind: "invalid_response",
      retryable: true,
    });
  });

  it("registers student route /basvurular/:applicationId/belgeler/:documentId and links from application detail", async () => {
    const student: SessionUser = {
      id: "u-st",
      displayName: "Deniz Aksoy",
      roles: ["student"],
      assignedDepartmentIds: [],
      isSynthetic: true,
      capabilities: [],
    };
    const admin: SessionUser = { ...student, id: "u-ad", roles: ["admin"] };

    const matched = findRoute(documentCheckRoutes, "/basvurular/app-1/belgeler/doc-1", student);
    expect(matched?.params).toEqual({ applicationId: "app-1", documentId: "doc-1" });
    expect(findRoute(documentCheckRoutes, "/basvurular/app-1/belgeler/doc-1", null)).toBeNull();
    expect(findRoute(documentCheckRoutes, "/basvurular/app-1/belgeler/doc-1", admin)).toBeNull();

    const internshipsSource = await readFile(new URL("../internships/routes.tsx", import.meta.url), "utf8");
    expect(internshipsSource).toContain("/basvurular/");
    expect(internshipsSource).toContain("/belgeler/");
  });

  it("generates valid synthetic PDF (with rotated page 2) and PNG fixtures and includes untrusted XSS text samples", async () => {
    const pdfBytes = buildSyntheticEk1Pdf(1);
    const pdfText = new TextDecoder("latin1").decode(pdfBytes);
    expect(pdfText.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfText).toContain("/Rotate 90");

    const pngBytes = buildSyntheticScanPng(1);
    expect(Array.from(pngBytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    const docxClient = createMockDocumentCheckClient("docx");
    const docxPreview = await docxClient.getPreviewContent("ver-docx-1");
    expect(docxPreview.safeContent.kind).toBe("docx");
    if (docxPreview.safeContent.kind === "docx") {
      const joined = docxPreview.safeContent.blocks
        .filter((b) => b.kind === "paragraph")
        .map((b) => b.text)
        .join(" ");
      expect(joined).toContain("<script>alert('xss')</script>");
    }
  });

  it("enforces plain text rendering, CSS token usage without hex colors, and no static mock imports in production TSX", async () => {
    const dir = new URL(".", import.meta.url);
    const tsxFiles = (await readdir(dir)).filter((name) => name.endsWith(".tsx"));
    expect(tsxFiles.length).toBeGreaterThanOrEqual(6);

    for (const file of tsxFiles) {
      const source = await readFile(new URL(file, dir), "utf8");
      expect(source).not.toContain("dangerouslySetInnerHTML");
      expect(source).not.toContain("innerHTML");
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
      expect(source).not.toMatch(/M01-W03|G09-P02|G08-P02/);
      expect(source).not.toMatch(/\b(401|403|404|409|415|422|500|503)\b/);
      expect(source).not.toMatch(/^\s*import\s+.*from\s+["']\.\/mock-client/m);
      expect(source).not.toMatch(/^\s*import\s+.*from\s+["']\.\/mock-fixtures/m);
    }

    const clientSource = await readFile(new URL("./client.ts", dir), "utf8");
    expect(clientSource).not.toMatch(/^\s*import\s+.*from\s+["']\.\/mock-client/m);
    expect(clientSource).not.toMatch(/^\s*import\s+.*from\s+["']\.\/mock-fixtures/m);
  });

  it("counts non-blocking deterministic issues, uncertain AI, blocking, technical error, and pass findings consistently", async () => {
    const baseFinding = {
      ruleSetVersionId: "rs-1",
      requiresHumanReview: true,
      recommendedAction: "Kontrol et.",
      location: { kind: "document" as const },
    };
    const mixed: DocumentFindingItem[] = [
      {
        ...baseFinding,
        findingId: "0001-uncertain-ai",
        ruleId: "AI-01",
        status: "uncertain",
        sourceType: "ai",
        blocksSubmission: false,
        summary: "Belirsiz AI bulgusu",
      },
      {
        ...baseFinding,
        findingId: "0002-nonblocking-rule",
        ruleId: "EK1-07",
        status: "issue",
        sourceType: "deterministic_rule",
        blocksSubmission: false,
        summary: "Firma telefonu biçimi hatalı",
      },
      {
        ...baseFinding,
        findingId: "0003-blocking",
        ruleId: "EK1-02",
        status: "issue",
        sourceType: "deterministic_rule",
        blocksSubmission: true,
        summary: "İmza alanı eksik",
      },
      {
        ...baseFinding,
        findingId: "0004-tech",
        ruleId: "SYS-01",
        status: "technical_error",
        sourceType: "system",
        blocksSubmission: false,
        summary: "OCR servisi yanıt vermedi",
      },
      {
        ...baseFinding,
        findingId: "0005-pass",
        ruleId: "EK1-01",
        status: "pass",
        sourceType: "deterministic_rule",
        blocksSubmission: false,
        summary: "Öğrenci numarası geçerli",
      },
    ];

    const summary = summarizeFindings(mixed);
    expect(summary).toEqual({
      totalCount: 5,
      blockingCount: 1,
      reviewCount: 2,
      passCount: 1,
      notApplicableCount: 0,
      technicalErrorCount: 1,
      hasMockAi: false,
    });
    expect(getAttentionCount(summary)).toBe(4);
    expect(formatFindingsCountLabel(summary)).toBe("1 eksik, 2 uyarı, 1 teknik hata");
    expect(countReviewBreakdown(mixed)).toEqual({ nonBlockingIssueCount: 1, uncertainCount: 1 });
    expect(formatReviewBreakdownText(1, 1)).toBe("1 hatalı alan, 1 belirsiz");

    // Blocking leads first; without blocking, deterministic non-blocking issue beats uncertain AI
    expect(pickLeadAttentionFinding(mixed)?.findingId).toBe("0003-blocking");
    const withoutBlocking = mixed.filter((f) => !f.blocksSubmission);
    expect(pickLeadAttentionFinding(withoutBlocking)?.findingId).toBe("0002-nonblocking-rule");
    expect(formatFindingsCountLabel(summarizeFindings(withoutBlocking))).toBe("2 uyarı, 1 teknik hata");

    // Document type labels preserve unknown codes
    expect(formatDocumentTypeLabel("EK-1")).toBe("EK-1");
    expect(formatDocumentTypeLabel("DESTEKLEYICI")).toBe("Destekleyici belge");
    expect(formatDocumentTypeLabel("CUSTOM_FORM")).toBe("CUSTOM_FORM");

    // Loading helper keeps errors explicit (never clean "Eksik yok") and orders attention docs first
    const docs = [
      { documentId: "clean", currentVersionId: "v-clean" },
      { documentId: "err", currentVersionId: "v-err" },
      { documentId: "warn", currentVersionId: "v-warn" },
      { documentId: "block", currentVersionId: "v-block" },
    ];
    const states = await loadFindingsByDocument(docs, async (versionId) => {
      if (versionId === "v-err") throw new Error("network");
      if (versionId === "v-warn") return { items: [mixed[0]!, mixed[1]!] };
      if (versionId === "v-block") return { items: [mixed[2]!] };
      return { items: [mixed[4]!] };
    });

    expect(states.get("err")?.status).toBe("error");
    expect(states.get("err")?.summary).toBeNull();
    expect(sortDocumentsByAttention(docs, states).map((d) => d.documentId)).toEqual([
      "block",
      "warn",
      "err",
      "clean",
    ]);

    const agg = aggregateDocumentFindings(docs, states);
    expect(agg.blockingCount).toBe(1);
    expect(agg.reviewCount).toBe(2);
    expect(agg.nonBlockingIssueCount).toBe(1);
    expect(agg.uncertainCount).toBe(1);
    expect(agg.hasError).toBe(true);
    expect(agg.firstBlockingDocumentId).toBe("block");
  });
});
