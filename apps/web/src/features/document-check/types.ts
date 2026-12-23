import type { Static } from "@sinclair/typebox";
import type {
  AiExecution,
  AnalysisJobResponseSchema,
  AnalysisJobStartBodySchema,
  AnalysisJobStartResponseSchema,
  AnalysisJobStatus,
  ApplicationDocumentsResponseSchema,
  DocumentFindingItemSchema,
  DocumentPreviewResponseSchema,
  DocumentVersionSummarySchema,
  DocumentVersionsResponseSchema,
  FindingLocation,
  FindingsResponseSchema,
  ResultStatus,
  SafePreviewContent,
} from "@stajz/contracts";

export type ApplicationDocumentsResponse = Static<typeof ApplicationDocumentsResponseSchema>;
export type ApplicationDocumentItem = ApplicationDocumentsResponse["items"][number];
export type ApplicationDocumentVersionSummary = Static<typeof DocumentVersionSummarySchema>;

export type DocumentVersionsResponse = Static<typeof DocumentVersionsResponseSchema>;
export type DocumentVersionItem = DocumentVersionsResponse["items"][number];

export type DocumentPreviewContentResponse = Static<typeof DocumentPreviewResponseSchema>;
export type DocumentFindingItem = Static<typeof DocumentFindingItemSchema>;
export type FindingSourceType = DocumentFindingItem["sourceType"];
export type DocumentVersionFindingsResponse = Static<typeof FindingsResponseSchema>;

export type CreateAnalysisJobRequest = Static<typeof AnalysisJobStartBodySchema>;
export type CreateAnalysisJobResponse = Static<typeof AnalysisJobStartResponseSchema>;
export type AnalysisJobDetailResponse = Static<typeof AnalysisJobResponseSchema>;

export type DocxSafePreview = Extract<SafePreviewContent, { kind: "docx" }>;
export type XlsxSafePreview = Extract<SafePreviewContent, { kind: "xlsx" }>;
export type PdfSafePreview = Extract<SafePreviewContent, { kind: "pdf" }>;
export type ImageSafePreview = Extract<SafePreviewContent, { kind: "image" }>;
export type XlsxPreviewSheet = XlsxSafePreview["sheets"][number];
export type XlsxPreviewCell = XlsxPreviewSheet["rows"][number]["cells"][number];

export type DocumentCheckErrorKind =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "service_unavailable"
  | "invalid_response"
  | "network"
  | "server";

export interface DocumentVersionMetadata {
  readonly fileNameSafe?: string;
  readonly activeJobId?: string;
  readonly analysisStatus?: AnalysisJobStatus;
}

export interface DocumentCheckClient {
  readonly isMockClient: boolean;
  getApplicationDocuments(
    applicationId: string,
    signal?: AbortSignal,
  ): Promise<ApplicationDocumentsResponse>;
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

export type { AiExecution, AnalysisJobStatus, FindingLocation, ResultStatus, SafePreviewContent };
