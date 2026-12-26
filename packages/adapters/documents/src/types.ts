import type { CommonError, DocumentReference, FindingLocation, TextExtractionResult } from "@stajz/contracts";

export interface DocumentReadLimits {
  readonly maxFileBytes: number;
  readonly maxUncompressedBytes: number;
  readonly maxEntries: number;
  readonly maxCompressionRatio: number;
  readonly maxPages: number;
  readonly maxParagraphs: number;
  readonly maxTables: number;
  readonly maxTableCells: number;
  readonly maxSheets: number;
  readonly maxCellsPerSheet: number;
  readonly maxTotalCells: number;
  readonly maxXmlDepth: number;
  readonly maxImageDimension: number;
  readonly maxImagePixels: number;
}

export const DEFAULT_DOCUMENT_READ_LIMITS: DocumentReadLimits = {
  maxFileBytes: 20 * 1024 * 1024,
  maxUncompressedBytes: 50 * 1024 * 1024,
  maxEntries: 500,
  maxCompressionRatio: 100,
  maxPages: 50,
  maxParagraphs: 5_000,
  maxTables: 200,
  maxTableCells: 10_000,
  maxSheets: 20,
  maxCellsPerSheet: 10_000,
  maxTotalCells: 30_000,
  maxXmlDepth: 64,
  maxImageDimension: 16_384,
  maxImagePixels: 50_000_000,
};

export type DocumentReadErrorReason =
  | "legacy_format"
  | "macro_detected"
  | "corrupt_archive"
  | "zip_bomb_size"
  | "zip_bomb_entries"
  | "zip_bomb_ratio"
  | "xxe_detected"
  | "corrupt_xml"
  | "encrypted_file"
  | "invalid_magic_bytes"
  | "file_size_limit"
  | "limit_exceeded"
  | "corrupt_pdf"
  | "pdf_javascript_detected"
  | "corrupt_image"
  | "unsupported_format"
  | "invalid_path"
  | "duplicate_entry";

export class DocumentReadError extends Error {
  readonly error: CommonError;
  readonly reason: DocumentReadErrorReason;

  constructor(code: CommonError["code"], reason: DocumentReadErrorReason, message: string, retryable = false) {
    super(message);
    this.name = "DocumentReadError";
    this.error = { code, message, retryable };
    this.reason = reason;
  }
}

export type DocumentSecurityNote =
  | "external_relationships_ignored"
  | "embedded_objects_ignored"
  | "formula_not_executed";

export interface DocxParagraphPreviewBlock {
  readonly kind: "paragraph";
  readonly paragraphIndex: number;
  readonly text: string;
  readonly location: Extract<FindingLocation, { kind: "docx_paragraph" }>;
  readonly hasComputedValue?: boolean;
}

export interface DocxTablePreviewCell {
  readonly cellIndex: number;
  readonly text: string;
  readonly location: Extract<FindingLocation, { kind: "docx_table_cell" }>;
  readonly hasComputedValue?: boolean;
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

export interface DocxHeaderParagraphBlock {
  readonly kind: "paragraph";
  readonly text: string;
  readonly location: Extract<FindingLocation, { kind: "document" }>;
  readonly hasComputedValue?: boolean;
}

export interface DocxHeaderTableCell {
  readonly cellIndex: number;
  readonly text: string;
  readonly location: Extract<FindingLocation, { kind: "document" }>;
  readonly hasComputedValue?: boolean;
}

export interface DocxHeaderTableRow {
  readonly rowIndex: number;
  readonly cells: readonly DocxHeaderTableCell[];
}

export interface DocxHeaderTableBlock {
  readonly kind: "table";
  readonly rows: readonly DocxHeaderTableRow[];
}

export type DocxHeaderBlock = DocxHeaderParagraphBlock | DocxHeaderTableBlock;

export interface DocxSafePreview {
  readonly kind: "docx";
  readonly blocks: readonly DocxPreviewBlock[];
  readonly headers?: readonly DocxHeaderBlock[];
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

export interface UncertainCellInfo {
  readonly location: Extract<FindingLocation, { kind: "xlsx_cell" }>;
  readonly reason: string;
}

export interface DocumentReadResult {
  readonly document: DocumentReference;
  readonly extraction: TextExtractionResult;
  readonly preview: SafePreviewContent;
  readonly needsOcr: boolean;
  readonly uncertainCells: readonly UncertainCellInfo[];
  readonly securityNotes: readonly DocumentSecurityNote[];
  readonly pdfImages?: readonly PdfImageRegion[];
  readonly pdfImageInspectionComplete?: boolean;
}

export interface PdfImageRegion {
  readonly location: Extract<FindingLocation, { kind: "page_region" }>;
}

export interface ReadDocumentOptions {
  readonly filename?: string;
  readonly declaredMimeType?: string;
  readonly limits?: Partial<DocumentReadLimits>;
}

export function resolveLimits(overrides?: Partial<DocumentReadLimits>): DocumentReadLimits {
  const merged = { ...DEFAULT_DOCUMENT_READ_LIMITS, ...overrides };
  for (const [key, value] of Object.entries(merged)) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new DocumentReadError("invalid_input", "limit_exceeded", `Geçersiz okuma sınırı: ${key}.`);
    }
  }
  return merged;
}
