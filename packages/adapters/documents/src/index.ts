import type { DocumentReference } from "@stajz/contracts";
import { readDocx } from "./docx-reader.js";
import { readImage } from "./image-reader.js";
import { readPdf } from "./pdf-reader.js";
import {
  DocumentReadError,
  resolveLimits,
  type DocumentReadResult,
  type ReadDocumentOptions,
} from "./types.js";
import { readXlsx } from "./xlsx-reader.js";

const LEGACY_EXTENSIONS = new Set([".doc", ".xls", ".ppt"]);
const MACRO_EXTENSIONS = new Set([".docm", ".xlsm", ".xlsb", ".pptm", ".dotm", ".xltm"]);
const MACRO_MIME_PATTERN = /(?:macroenabled|excel\.sheet\.binary)/i;
const LEGACY_MIME_PATTERN = /^(?:application\/msword|application\/vnd\.ms-excel|application\/vnd\.ms-powerpoint)$/i;

function extensionOf(filename: string): string {
  const normalized = filename.trim().toLowerCase();
  const dot = normalized.lastIndexOf(".");
  return dot === -1 ? "" : normalized.slice(dot);
}

function validateDeclaredMetadata(options?: ReadDocumentOptions): void {
  if (options?.filename !== undefined) {
    const ext = extensionOf(options.filename);
    if (MACRO_EXTENSIONS.has(ext)) {
      throw new DocumentReadError("unsupported_file", "macro_detected", "Makrolu dosya biçimi kabul edilmez.");
    }
    if (LEGACY_EXTENSIONS.has(ext)) {
      throw new DocumentReadError("unsupported_file", "legacy_format", "Eski Office dosya biçimi (.doc/.xls) kabul edilmez.");
    }
  }
  if (options?.declaredMimeType !== undefined) {
    const mime = options.declaredMimeType.trim();
    if (MACRO_MIME_PATTERN.test(mime)) {
      throw new DocumentReadError("unsupported_file", "macro_detected", "Makrolu MIME türü kabul edilmez.");
    }
    if (LEGACY_MIME_PATTERN.test(mime)) {
      throw new DocumentReadError("unsupported_file", "legacy_format", "Eski Office MIME türü kabul edilmez.");
    }
  }
}

export async function readDocument(
  bytes: Uint8Array,
  document: DocumentReference,
  options?: ReadDocumentOptions,
): Promise<DocumentReadResult> {
  validateDeclaredMetadata(options);
  const limits = resolveLimits(options?.limits);
  if (bytes.byteLength === 0) {
    throw new DocumentReadError("invalid_input", "corrupt_archive", "Dosya içeriği boş.");
  }

  switch (document.type) {
    case "docx":
      return readDocx(bytes, document, limits);
    case "xlsx":
      return readXlsx(bytes, document, limits);
    case "pdf":
      return await readPdf(bytes, document, limits);
    case "jpeg":
    case "png":
      return readImage(bytes, { ...document, type: document.type }, limits);
    default:
      throw new DocumentReadError("unsupported_file", "unsupported_format", "Desteklenmeyen belge türü.");
  }
}

export { readDocx } from "./docx-reader.js";
export { readImage } from "./image-reader.js";
export { readPdf } from "./pdf-reader.js";
export { LocalDocumentStorage, S3DocumentStorage, createDocumentStorage, createMockMalwareScanner, detectDocumentType, mimeTypeFor, safeFileName, type DocumentStoragePort, type MalwareScannerPort, type StoredObject } from "./storage.js";
export { inspectSafeZip, type SafeZipArchive, type SafeZipEntry } from "./safe-zip.js";
export {
  DEFAULT_DOCUMENT_READ_LIMITS,
  DocumentReadError,
  resolveLimits,
  type DocumentReadErrorReason,
  type DocumentReadLimits,
  type DocumentReadResult,
  type DocumentSecurityNote,
  type DocxHeaderBlock,
  type DocxHeaderParagraphBlock,
  type DocxHeaderTableBlock,
  type DocxHeaderTableCell,
  type DocxHeaderTableRow,
  type DocxParagraphPreviewBlock,
  type DocxPreviewBlock,
  type DocxSafePreview,
  type DocxTablePreviewBlock,
  type DocxTablePreviewCell,
  type DocxTablePreviewRow,
  type ImageSafePreview,
  type PdfImageRegion,
  type PdfPreviewPage,
  type PdfPreviewSegment,
  type PdfSafePreview,
  type ReadDocumentOptions,
  type SafePreviewContent,
  type UncertainCellInfo,
  type XlsxCellValueStatus,
  type XlsxPreviewCell,
  type XlsxPreviewRow,
  type XlsxPreviewSheet,
  type XlsxSafePreview,
} from "./types.js";
