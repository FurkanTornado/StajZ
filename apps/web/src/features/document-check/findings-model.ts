import type { FindingLocation, ResultStatus } from "@stajz/contracts";
import type { DocumentFindingItem } from "./types.js";

export type FindingTone = "blocking" | "review" | "pass" | "neutral" | "technical";

export interface FindingPresentation {
  readonly label: string;
  readonly tone: FindingTone;
  readonly priority: number;
  readonly blocksSubmission: boolean;
  readonly isTechnicalError: boolean;
}

export interface FindingLocationGroup {
  readonly locationKey: string;
  readonly location: Exclude<FindingLocation, { kind: "document" }>;
  readonly findings: readonly DocumentFindingItem[];
  readonly primaryTone: FindingTone;
  readonly primaryLabel: string;
  readonly hasBlocking: boolean;
}

export interface FindingsSummary {
  readonly totalCount: number;
  readonly blockingCount: number;
  readonly reviewCount: number;
  readonly passCount: number;
  readonly notApplicableCount: number;
  readonly technicalErrorCount: number;
  readonly hasMockAi: boolean;
}

const TONE_PRIORITY: Record<FindingTone, number> = {
  blocking: 7,
  review: 4,
  technical: 3,
  pass: 2,
  neutral: 1,
};

const NON_BLOCKING_DETERMINISTIC_ISSUE_PRIORITY = 6;
const NON_BLOCKING_ISSUE_PRIORITY = 5;

/**
 * Yalnızca blocksSubmission === true olan deterministik bulgu gönderimi durdurur.
 * Teknik hata öğrencinin hatası gibi etiketlenmez ve gönderimi durdurmaz.
 * Öğrencinin düzeltebileceği kesin kural hatası, belirsiz AI bulgusundan önce sıralanır.
 */
export function getFindingPresentation(
  finding: Pick<DocumentFindingItem, "status" | "blocksSubmission" | "sourceType">,
): FindingPresentation {
  const blocksSubmission = finding.blocksSubmission === true;

  if (finding.status === "technical_error") {
    return {
      label: "Teknik hata",
      tone: "technical",
      priority: TONE_PRIORITY.technical,
      blocksSubmission: false,
      isTechnicalError: true,
    };
  }

  if (finding.status === "issue") {
    if (blocksSubmission) {
      return {
        label: "Kesin eksik",
        tone: "blocking",
        priority: TONE_PRIORITY.blocking,
        blocksSubmission: true,
        isTechnicalError: false,
      };
    }
    return {
      label: "Hatalı · Komisyon bakacak",
      tone: "review",
      priority:
        finding.sourceType === "deterministic_rule"
          ? NON_BLOCKING_DETERMINISTIC_ISSUE_PRIORITY
          : NON_BLOCKING_ISSUE_PRIORITY,
      blocksSubmission: false,
      isTechnicalError: false,
    };
  }

  if (finding.status === "uncertain") {
    return {
      label: "Belirsiz · Komisyon bakacak",
      tone: "review",
      priority: TONE_PRIORITY.review,
      blocksSubmission: false,
      isTechnicalError: false,
    };
  }

  if (finding.status === "pass") {
    return {
      label: "Geçerli",
      tone: "pass",
      priority: TONE_PRIORITY.pass,
      blocksSubmission: false,
      isTechnicalError: false,
    };
  }

  return {
    label: "Uygulanmaz",
    tone: "neutral",
    priority: TONE_PRIORITY.neutral,
    blocksSubmission: false,
    isTechnicalError: false,
  };
}

export function getLocationKey(location: FindingLocation): string {
  switch (location.kind) {
    case "document":
      return "document";
    case "page_region":
      return [
        "page_region",
        location.page,
        location.x.toFixed(4),
        location.y.toFixed(4),
        location.width.toFixed(4),
        location.height.toFixed(4),
      ].join(":");
    case "docx_paragraph":
      return `docx_paragraph:${location.paragraphIndex}`;
    case "docx_table_cell":
      return `docx_table_cell:${location.tableIndex}:${location.rowIndex}:${location.cellIndex}`;
    case "xlsx_cell":
      return `xlsx_cell:${location.sheetName}:${location.range.toUpperCase()}`;
  }
}

export function formatLocationLabel(location: FindingLocation): string {
  switch (location.kind) {
    case "document":
      return "Belge geneli";
    case "page_region":
      return `Sayfa ${location.page}`;
    case "docx_paragraph":
      return `Paragraf ${location.paragraphIndex + 1}`;
    case "docx_table_cell":
      return `Tablo ${location.tableIndex + 1}, satır ${location.rowIndex + 1}, sütun ${location.cellIndex + 1}`;
    case "xlsx_cell":
      return `${location.sheetName} · ${location.range.toUpperCase()}`;
  }
}

export function sortFindingsForDisplay(findings: readonly DocumentFindingItem[]): DocumentFindingItem[] {
  return [...findings].sort((a, b) => {
    const pa = getFindingPresentation(a);
    const pb = getFindingPresentation(b);
    if (pb.priority !== pa.priority) return pb.priority - pa.priority;
    return a.findingId.localeCompare(b.findingId, "tr");
  });
}

/**
 * Konumu "document" olan bulgular belgede işaret üretmez; yalnız listede görünür.
 * Aynı konuma düşen birden çok bulgu tek bir etkileşimli işarette toplanır ve hepsine ulaşılır.
 */
export function groupFindingsByLocation(findings: readonly DocumentFindingItem[]): FindingLocationGroup[] {
  const byKey = new Map<
    string,
    {
      location: Exclude<FindingLocation, { kind: "document" }>;
      findings: DocumentFindingItem[];
    }
  >();

  for (const finding of findings) {
    if (finding.location.kind === "document") continue;
    const key = getLocationKey(finding.location);
    const existing = byKey.get(key);
    if (existing !== undefined) {
      existing.findings.push(finding);
    } else {
      byKey.set(key, {
        location: finding.location,
        findings: [finding],
      });
    }
  }

  const groups: FindingLocationGroup[] = [];
  for (const [locationKey, entry] of byKey.entries()) {
    const sorted = sortFindingsForDisplay(entry.findings);
    const lead = sorted[0];
    if (lead === undefined) continue;
    const leadPresentation = getFindingPresentation(lead);
    groups.push({
      locationKey,
      location: entry.location,
      findings: sorted,
      primaryTone: leadPresentation.tone,
      primaryLabel: leadPresentation.label,
      hasBlocking: sorted.some((item) => item.blocksSubmission === true),
    });
  }
  return groups;
}

export function getCoLocatedFindings(
  findings: readonly DocumentFindingItem[],
  selectedFindingId: string | null,
): readonly DocumentFindingItem[] {
  if (selectedFindingId === null) return [];
  const selected = findings.find((item) => item.findingId === selectedFindingId);
  if (selected === undefined || selected.location.kind === "document") return [];
  const key = getLocationKey(selected.location);
  return sortFindingsForDisplay(findings.filter((item) => getLocationKey(item.location) === key));
}

export function summarizeFindings(
  findings: readonly DocumentFindingItem[],
  extraMockFlag = false,
): FindingsSummary {
  let blockingCount = 0;
  let reviewCount = 0;
  let passCount = 0;
  let notApplicableCount = 0;
  let technicalErrorCount = 0;
  let hasMockAi = extraMockFlag;

  for (const finding of findings) {
    if (finding.aiExecution?.isMock === true) {
      hasMockAi = true;
    }
    const presentation = getFindingPresentation(finding);
    if (presentation.blocksSubmission) {
      blockingCount += 1;
    } else if (presentation.isTechnicalError) {
      technicalErrorCount += 1;
    } else if (finding.status === "pass") {
      passCount += 1;
    } else if (finding.status === "not_applicable") {
      notApplicableCount += 1;
    } else {
      reviewCount += 1;
    }
  }

  return {
    totalCount: findings.length,
    blockingCount,
    reviewCount,
    passCount,
    notApplicableCount,
    technicalErrorCount,
    hasMockAi,
  };
}

export type FindingFilter = "attention" | ResultStatus | "all";

export function isAttentionFinding(
  finding: Pick<DocumentFindingItem, "status">,
): boolean {
  return (
    finding.status === "issue" ||
    finding.status === "uncertain" ||
    finding.status === "technical_error"
  );
}

export function filterFindings(
  findings: readonly DocumentFindingItem[],
  filter: FindingFilter,
): DocumentFindingItem[] {
  if (filter === "all") return [...findings];
  if (filter === "attention") return findings.filter(isAttentionFinding);
  return findings.filter((item) => item.status === filter);
}

export function statusFilterLabel(status: FindingFilter): string {
  switch (status) {
    case "attention":
      return "Öne çıkanlar";
    case "all":
      return "Tümü";
    case "issue":
      return "Hatalı";
    case "uncertain":
      return "Belirsiz";
    case "pass":
      return "Geçerli";
    case "not_applicable":
      return "Uygulanmaz";
    case "technical_error":
      return "Teknik hata";
  }
}

export function formatDocumentTypeLabel(code: string): string {
  switch (code) {
    case "EK-1":
      return "EK-1";
    case "DESTEKLEYICI":
      return "Destekleyici belge";
    default:
      return code;
  }
}

export function getAttentionCount(summary: FindingsSummary): number {
  return summary.blockingCount + summary.reviewCount + summary.technicalErrorCount;
}

export function formatFindingsCountLabel(summary: FindingsSummary): string {
  const parts: string[] = [];
  if (summary.blockingCount > 0) parts.push(`${summary.blockingCount} eksik`);
  if (summary.reviewCount > 0) parts.push(`${summary.reviewCount} uyarı`);
  if (summary.technicalErrorCount > 0) parts.push(`${summary.technicalErrorCount} teknik hata`);
  return parts.length > 0 ? parts.join(", ") : "Eksik yok";
}

export function pickLeadAttentionFinding(
  findings: readonly DocumentFindingItem[],
): DocumentFindingItem | null {
  return sortFindingsForDisplay(findings).find(isAttentionFinding) ?? null;
}

export interface DocumentFindingsState {
  readonly status: "loading" | "loaded" | "error";
  readonly findings: readonly DocumentFindingItem[];
  readonly summary: FindingsSummary | null;
  readonly leadFinding: DocumentFindingItem | null;
}

export function countReviewBreakdown(
  findings: readonly Pick<DocumentFindingItem, "status" | "blocksSubmission">[],
): { readonly nonBlockingIssueCount: number; readonly uncertainCount: number } {
  let nonBlockingIssueCount = 0;
  let uncertainCount = 0;
  for (const item of findings) {
    if (item.status === "issue" && item.blocksSubmission !== true) {
      nonBlockingIssueCount += 1;
    } else if (item.status === "uncertain") {
      uncertainCount += 1;
    }
  }
  return { nonBlockingIssueCount, uncertainCount };
}

export function sortDocumentsByAttention<T extends { readonly documentId: string }>(
  docs: readonly T[],
  states: ReadonlyMap<string, DocumentFindingsState>,
): T[] {
  const rank = (docId: string): number => {
    const state = states.get(docId);
    if (!state || state.status === "loading") return 4;
    if (state.status === "error" || state.summary === null) return 3;
    if (state.summary.blockingCount > 0) return 0;
    if (state.summary.reviewCount > 0) return 1;
    if (state.summary.technicalErrorCount > 0) return 2;
    return 5;
  };
  return docs
    .map((doc, index) => ({ doc, index, rank: rank(doc.documentId) }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
    .map((entry) => entry.doc);
}

export interface ApplicationDocumentFindingsAggregate {
  readonly blockingCount: number;
  readonly reviewCount: number;
  readonly technicalErrorCount: number;
  readonly nonBlockingIssueCount: number;
  readonly uncertainCount: number;
  readonly attentionCount: number;
  readonly firstBlockingDocumentId: string | undefined;
  readonly hasError: boolean;
  readonly allLoaded: boolean;
}

export function aggregateDocumentFindings(
  docs: readonly { readonly documentId: string }[],
  states: ReadonlyMap<string, DocumentFindingsState>,
): ApplicationDocumentFindingsAggregate {
  let blockingCount = 0;
  let reviewCount = 0;
  let technicalErrorCount = 0;
  let nonBlockingIssueCount = 0;
  let uncertainCount = 0;
  let firstBlockingDocumentId: string | undefined;
  let hasError = false;
  let allLoaded = true;

  for (const doc of docs) {
    const state = states.get(doc.documentId);
    if (!state || state.status === "loading") {
      allLoaded = false;
      continue;
    }
    if (state.status === "error" || state.summary === null) {
      hasError = true;
      continue;
    }
    blockingCount += state.summary.blockingCount;
    reviewCount += state.summary.reviewCount;
    technicalErrorCount += state.summary.technicalErrorCount;
    const breakdown = countReviewBreakdown(state.findings);
    nonBlockingIssueCount += breakdown.nonBlockingIssueCount;
    uncertainCount += breakdown.uncertainCount;
    if (firstBlockingDocumentId === undefined && state.summary.blockingCount > 0) {
      firstBlockingDocumentId = doc.documentId;
    }
  }

  return {
    blockingCount,
    reviewCount,
    technicalErrorCount,
    nonBlockingIssueCount,
    uncertainCount,
    attentionCount: blockingCount + reviewCount + technicalErrorCount,
    firstBlockingDocumentId,
    hasError,
    allLoaded,
  };
}

export function formatReviewBreakdownText(
  nonBlockingIssueCount: number,
  uncertainCount: number,
): string {
  const parts: string[] = [];
  if (nonBlockingIssueCount > 0) parts.push(`${nonBlockingIssueCount} hatalı alan`);
  if (uncertainCount > 0) parts.push(`${uncertainCount} belirsiz`);
  return parts.join(", ");
}

export async function loadFindingsByDocument(
  docs: readonly {
    readonly documentId: string;
    readonly currentVersionId: string | null;
    readonly versions?: ReadonlyArray<{ readonly versionId: string; readonly isCurrent: boolean }>;
  }[],
  fetchVersionFindings: (versionId: string, signal?: AbortSignal) => Promise<{ readonly items: readonly DocumentFindingItem[] }>,
  signal?: AbortSignal,
): Promise<Map<string, DocumentFindingsState>> {
  const result = new Map<string, DocumentFindingsState>();
  await Promise.all(
    docs.map(async (doc) => {
      const versionId =
        doc.currentVersionId ??
        doc.versions?.find((v) => v.isCurrent)?.versionId ??
        doc.versions?.[0]?.versionId ??
        null;
      if (versionId === null) {
        result.set(doc.documentId, {
          status: "loaded",
          findings: [],
          summary: summarizeFindings([]),
          leadFinding: null,
        });
        return;
      }
      try {
        const response = await fetchVersionFindings(versionId, signal);
        const items = response.items;
        result.set(doc.documentId, {
          status: "loaded",
          findings: items,
          summary: summarizeFindings(items),
          leadFinding: pickLeadAttentionFinding(items),
        });
      } catch {
        result.set(doc.documentId, {
          status: "error",
          findings: [],
          summary: null,
          leadFinding: null,
        });
      }
    }),
  );
  return result;
}
