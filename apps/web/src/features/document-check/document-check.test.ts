import { readdir, readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@stajz/contracts";
import { findRoute } from "../../routing.js";
import {
  createHttpDocumentCheckClient,
  DocumentCheckApiError,
  IdempotencyKeyManager,
} from "./client.js";
import {
  formatLocationLabel,
  getCoLocatedFindings,
  getFindingPresentation,
  getLocationKey,
  groupFindingsByLocation,
  summarizeFindings,
} from "./findings-model.js";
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
import { documentCheckRoutes } from "./routes.js";
import type {
  AnalysisJobDetailResponse,
  DocumentCheckClient,
  DocumentFindingItem,
  DocumentVersionItem,
} from "./types.js";
import { loadVersionSnapshot, startJobPoller, VersionLoadGuard } from "./version-loader.js";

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
    sha256: "abc",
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

  it("distinguishes all 5 statuses in text and only blocks submission when blocksSubmission is true", () => {
    expect(getFindingPresentation(allFiveFindings[0]!)).toMatchObject({
      label: "Kesin eksik",
      blocksSubmission: true,
      isTechnicalError: false,
    });
    expect(getFindingPresentation(allFiveFindings[1]!)).toMatchObject({
      label: "Komisyon bakacak",
      blocksSubmission: false,
      isTechnicalError: false,
    });
    expect(getFindingPresentation(allFiveFindings[2]!)).toMatchObject({
      label: "Uygun",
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

    // AI kaynaklı issue blocksSubmission: false ise gönderimi durdurmaz.
    const nonBlockingIssue = makeFinding({
      status: "issue",
      sourceType: "ai",
      blocksSubmission: false,
    });
    expect(getFindingPresentation(nonBlockingIssue)).toMatchObject({
      label: "Komisyon bakacak",
      blocksSubmission: false,
    });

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

  it("groups co-located findings together and never creates markers for document-wide findings", () => {
    const groups = groupFindingsByLocation(allFiveFindings);
    // 6 bulgudan 1'i document-wide (dışlanır), 2'si aynı page_region'da (tek grupta) -> 4 grup.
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

    // 1) Önce yavaş v1 başlatılır.
    const req1 = guard.begin("ver-1");
    const task1 = loadVersionSnapshot(client, makeVersion({ versionId: "ver-1", isCurrent: false }), req1.signal).then(
      (snap) => {
        if (guard.isCurrent(req1.token, "ver-1")) {
          committedVersionId = snap.versionId;
          committedFindingIds = snap.findings?.items.map((i) => i.findingId) ?? [];
        }
      },
    );

    // 2) Hemen v2'ye geçilir; v1'in AbortSignal'i iptal edilir.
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

    // 3) Geç gelen v1 yanıtı çözülür ama v2'nin üstüne YAZAMAZ.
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
          analysisProfileVersion: "apv-1",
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
    // Terminal sonrası ek süre geçse bile tekrar sormaz.
    await vi.advanceTimersByTimeAsync(5000);

    expect(seen).toEqual(["queued", "running", "completed"]);
    expect(pollCalls).toBe(3);
    poller.stop();

    // Sayfa kapanınca (stop()) polling hemen durur.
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
});

describe("HTTP contract client, route access, and static security constraints", () => {
  it("calls exact contract endpoints, sends CSRF/Idempotency headers, and never masks real API errors with mock data", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes("/versions")) {
        return new Response(
          JSON.stringify({ documentId: "doc 1", applicationDocumentType: "EK-1", currentVersionId: "v1", items: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/analysis-jobs") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            jobId: "j1",
            analysisRunId: "r1",
            runNumber: 2,
            documentVersionId: "v1",
            status: "queued",
            ruleSetVersionId: "rsv-1",
            analysisProfileVersion: "apv-1",
            triggerKind: "manual_retry",
            reused: false,
            aiExecution: { mode: "disabled", isMock: false, providerId: null, modelId: null, modelVersion: null, taskProfileId: "t", taskProfileVersion: "1" },
          }),
          { status: 202, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/preview-content")) {
        return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Bulunamadı", requestId: "req1", retryable: false } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/findings")) {
        return new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Oturum yok", requestId: "req2", retryable: false } }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      throw new TypeError("Failed to fetch");
    };

    const client = createHttpDocumentCheckClient(mockFetch);
    expect(client.isMockClient).toBe(false);

    await client.getDocumentVersions("doc 1");
    expect(calls[0]?.url).toBe("/api/v1/documents/doc%201/versions");

    await client.createAnalysisJob(
      "v1",
      { forceRerun: true, reason: "retry_after_error" },
      { csrfToken: "csrf-abc", idempotencyKey: "idem-1" },
    );
    expect(calls[1]?.url).toBe("/api/v1/document-versions/v1/analysis-jobs");
    const headers = calls[1]?.init?.headers as Record<string, string>;
    expect(headers["x-csrf-token"]).toBe("csrf-abc");
    expect(headers["idempotency-key"]).toBe("idem-1");

    await expect(client.getPreviewContent("v1")).rejects.toMatchObject({
      kind: "not_found",
      status: 404,
    });
    await expect(client.getVersionFindings("v1")).rejects.toMatchObject({
      kind: "unauthorized",
      status: 401,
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

  it("registers student route /basvurular/:applicationId/belgeler/:documentId with proper access control", () => {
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
      expect(source).not.toMatch(/\b(401|403|404|409|415|422|500)\b/);
      // Hiçbir TSX dosyası mock-client'ı statik import etmez.
      expect(source).not.toMatch(/^\s*import\s+.*from\s+["']\.\/mock-client/m);
      expect(source).not.toMatch(/^\s*import\s+.*from\s+["']\.\/mock-fixtures/m);
    }

    const clientSource = await readFile(new URL("./client.ts", dir), "utf8");
    expect(clientSource).not.toMatch(/^\s*import\s+.*from\s+["']\.\/mock-client/m);
    expect(clientSource).not.toMatch(/^\s*import\s+.*from\s+["']\.\/mock-fixtures/m);
  });
});
