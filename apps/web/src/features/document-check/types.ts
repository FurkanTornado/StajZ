import type {
  AiExecution,
  AnalysisJobStatus,
  FindingLocation,
  ResultStatus,
} from "@stajz/contracts";

/**
 * 2. aşamada bu dosyadaki DTO ve önizleme tipleri @stajz/contracts içinden alınacaktır.
 * Alan adları api_sozlesmeleri.md §2.3–2.5 ve SafePreviewContent ile bire bir aynıdır.
 */

export type FindingSourceType = "deterministic_rule" | "ai" | "system";

export interface DocxParagraphPreviewBlock {
  readonly kind: "paragraph";
  readonly paragraphIndex: number;
  readonly text: string;
  readonly location: Extract<FindingLocation, { kind: "docx_paragraph" }>;
}

export interface DocxTablePreviewCell {
  readonly cellIndex: number;
  readonly text: string;
  readonly location: Extract<FindingLocation, { kind: "docx_table_cell" }>;
}

export interface DocxTablePreviewRow {
  readonly rowIndex: number;
  readonly cells: readonly DocxTablePreviewCell[];
}

export interface DocxTablePreviewBlock {
  readonly kind: "table";
  readonly tableIndex: number;
  readonly rows: readonly DocxTablePreviewRow[];
}

export type DocxPreviewBlock = DocxParagraphPreviewBlock | DocxTablePreviewBlock;

export interface DocxSafePreview {
  readonly kind: "docx";
  readonly blocks: readonly DocxPreviewBlock[];
}

export type XlsxCellValueStatus =
  | "present"
  | "empty"
  | "formula_cached"
  | "formula_missing_value";

export interface XlsxPreviewCell {
  readonly address: string;
  readonly column: string;
  readonly row: number;
  readonly text: string;
  readonly valueStatus: XlsxCellValueStatus;
  readonly formulaIgnored: boolean;
  readonly location: Extract<FindingLocation, { kind: "xlsx_cell" }>;
}

export interface XlsxPreviewRow {
  readonly rowIndex: number;
  readonly cells: readonly XlsxPreviewCell[];
}

export interface XlsxPreviewSheet {
  readonly sheetName: string;
  readonly rows: readonly XlsxPreviewRow[];
}

export interface XlsxSafePreview {
  readonly kind: "xlsx";
  readonly sheets: readonly XlsxPreviewSheet[];
}

export interface PdfPreviewSegment {
  readonly text: string;
  readonly location: Extract<FindingLocation, { kind: "page_region" }>;
}

export interface PdfPreviewPage {
  readonly page: number;
  readonly segments: readonly PdfPreviewSegment[];
}

export interface PdfSafePreview {
  readonly kind: "pdf";
  readonly pageCount: number;
  readonly hasEmbeddedText: boolean;
  readonly pages: readonly PdfPreviewPage[];
}

export interface ImageSafePreview {
  readonly kind: "image";
  readonly width: number;
  readonly height: number;
  readonly segments: readonly {
    readonly text: string;
    readonly location: FindingLocation;
  }[];
}

export type SafePreviewContent =
  | DocxSafePreview
  | XlsxSafePreview
  | PdfSafePreview
  | ImageSafePreview;

export interface DocumentVersionItem {
  readonly versionId: string;
  readonly versionNumber: number;
  readonly isCurrent: boolean;
  readonly sha256: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly scanStatus: string;
  readonly latestAnalysisRunId?: string;
  readonly activeJobId?: string;
  readonly analysisStatus?: AnalysisJobStatus;
  readonly aiExecution?: AiExecution;
  readonly createdAt: string;
  readonly fileNameSafe?: string;
}

export interface DocumentVersionsResponse {
  readonly documentId: string;
  readonly applicationDocumentType: string;
  readonly currentVersionId: string | null;
  readonly items: readonly DocumentVersionItem[];
}

export interface DocumentPreviewContentResponse {
  readonly versionId: string;
  readonly applicationDocumentType: string;
  readonly contentKind: SafePreviewContent["kind"];
  readonly safeContent: SafePreviewContent;
}

export interface DocumentFindingItem {
  readonly findingId: string;
  readonly ruleId: string;
  readonly ruleSetVersionId: string;
  readonly status: ResultStatus;
  readonly sourceType: FindingSourceType;
  readonly blocksSubmission: boolean;
  readonly requiresHumanReview: boolean;
  readonly expectedValue?: string;
  readonly observedValue?: string;
  readonly summary: string;
  readonly recommendedAction: string;
  readonly location: FindingLocation;
  readonly aiExecution?: AiExecution;
}

export interface DocumentVersionFindingsResponse {
  readonly documentVersionId: string;
  readonly isCurrentVersion: boolean;
  readonly analysisRunId?: string;
  readonly ruleSetVersionId: string;
  readonly items: readonly DocumentFindingItem[];
}

export interface CreateAnalysisJobRequest {
  readonly forceRerun?: boolean;
  readonly reason?: "retry_after_error" | "model_profile_change";
}

export interface CreateAnalysisJobResponse {
  readonly jobId: string;
  readonly analysisRunId: string;
  readonly runNumber: number;
  readonly documentVersionId: string;
  readonly status: AnalysisJobStatus;
  readonly ruleSetVersionId: string;
  readonly analysisProfileVersion: string;
  readonly triggerKind: string;
  readonly reused: boolean;
  readonly aiExecution: AiExecution;
}

export interface AnalysisJobDetailResponse {
  readonly jobId: string;
  readonly analysisRunId: string;
  readonly runNumber: number;
  readonly documentVersionId: string;
  readonly isCurrentVersion: boolean;
  readonly isLatestForVersion: boolean;
  readonly status: AnalysisJobStatus;
  readonly ruleSetVersionId: string;
  readonly policyVersionId: string;
  readonly analysisProfileVersion: string;
  readonly triggerKind: string;
  readonly requiresHumanReview: boolean;
  readonly errorSummary?: string;
  readonly aiExecution: AiExecution;
  readonly startedAt?: string;
  readonly completedAt?: string;
}

export type DocumentCheckErrorKind =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "network"
  | "server";

export interface DocumentCheckClient {
  readonly isMockClient: boolean;
  getDocumentVersions(documentId: string, signal?: AbortSignal): Promise<DocumentVersionsResponse>;
  getPreviewContent(
    versionId: string,
    query?: { sheet?: string; page?: number },
    signal?: AbortSignal,
  ): Promise<DocumentPreviewContentResponse>;
  getVersionFindings(
    versionId: string,
    query?: { status?: ResultStatus; sourceType?: FindingSourceType },
    signal?: AbortSignal,
  ): Promise<DocumentVersionFindingsResponse>;
  createAnalysisJob(
    versionId: string,
    body: CreateAnalysisJobRequest,
    options: { csrfToken: string | null; idempotencyKey: string; signal?: AbortSignal },
  ): Promise<CreateAnalysisJobResponse>;
  getAnalysisJob(jobId: string, signal?: AbortSignal): Promise<AnalysisJobDetailResponse>;
  downloadVersionBytes(versionId: string, signal?: AbortSignal): Promise<Uint8Array>;
  getDownloadUrl(versionId: string): string;
}

export type { AiExecution, AnalysisJobStatus, FindingLocation, ResultStatus };
