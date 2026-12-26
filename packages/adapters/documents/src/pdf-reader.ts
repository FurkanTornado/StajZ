import type { DocumentReference, FindingLocation, TextExtractionResult } from "@stajz/contracts";
import { getDocument, Util, VerbosityLevel } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextItem } from "pdfjs-dist/types/src/display/api.js";
import { sanitizePlainText } from "./sanitize-text.js";
import {
  DocumentReadError,
  resolveLimits,
  type DocumentReadLimits,
  type DocumentReadResult,
  type PdfPreviewPage,
  type PdfPreviewSegment,
} from "./types.js";

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

interface PositionedSpan {
  readonly text: string;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly height: number;
  readonly baseline: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function toPageRegion(
  page: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  pageWidth: number,
  pageHeight: number,
): Extract<FindingLocation, { kind: "page_region" }> {
  const safeW = pageWidth > 0 ? pageWidth : 1;
  const safeH = pageHeight > 0 ? pageHeight : 1;
  const nx = clamp(x0 / safeW, 0, 0.9999);
  const ny = clamp(y0 / safeH, 0, 0.9999);
  const maxWidth = 1 - nx;
  const maxHeight = 1 - ny;
  const width = clamp((x1 - x0) / safeW, Math.min(0.0001, maxWidth), maxWidth);
  const height = clamp((y1 - y0) / safeH, Math.min(0.0001, maxHeight), maxHeight);
  return {
    kind: "page_region",
    page,
    x: Number(nx.toFixed(6)),
    y: Number(ny.toFixed(6)),
    width: Number(Math.min(width, 1 - Number(nx.toFixed(6))).toFixed(6)),
    height: Number(Math.min(height, 1 - Number(ny.toFixed(6))).toFixed(6)),
  };
}

function groupSpansIntoLines(spans: readonly PositionedSpan[], page: number, pageWidth: number, pageHeight: number): PdfPreviewSegment[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => {
    const dy = a.baseline - b.baseline;
    if (Math.abs(dy) > 3) return dy;
    return a.x0 - b.x0;
  });

  const groups: PositionedSpan[][] = [];
  for (const span of sorted) {
    const current = groups.at(-1);
    const prev = current?.at(-1);
    if (current && prev && Math.abs(span.baseline - prev.baseline) <= 3) {
      current.push(span);
    } else {
      groups.push([span]);
    }
  }

  const segments: PdfPreviewSegment[] = [];
  for (const line of groups) {
    line.sort((a, b) => a.x0 - b.x0);
    let combined = "";
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let prevX1: number | undefined;
    let prevHeight = 12;

    const flushSegment = (): void => {
      const text = sanitizePlainText(combined).trim();
      if (text.length > 0) {
        segments.push({
          text,
          location: toPageRegion(page, minX, minY, maxX, maxY, pageWidth, pageHeight),
        });
      }
      combined = "";
      minX = Number.POSITIVE_INFINITY;
      minY = Number.POSITIVE_INFINITY;
      maxX = Number.NEGATIVE_INFINITY;
      maxY = Number.NEGATIVE_INFINITY;
      prevX1 = undefined;
    };

    for (const span of line) {
      // Split distinct table columns into separate segments so adjacent labels and values keep their own regions.
      // When font height changes (e.g. label vs value cell), table cell padding can be slightly tighter than 1.2em.
      const maxH = Math.max(prevHeight, span.height);
      const minH = Math.min(prevHeight, span.height);
      const heightChanged = prevX1 !== undefined && minH > 0 && (maxH - minH) / minH >= 0.08;
      const columnGapThreshold = heightChanged
        ? Math.max(minH * 0.9, 9)
        : Math.max(maxH * 1.2, 12);
      if (prevX1 !== undefined && span.x0 - prevX1 > columnGapThreshold) {
        flushSegment();
      } else if (prevX1 !== undefined && span.x0 - prevX1 > 2 && !combined.endsWith(" ") && !span.text.startsWith(" ")) {
        combined += " ";
      }
      combined += span.text;
      minX = Math.min(minX, span.x0);
      minY = Math.min(minY, span.y0);
      maxX = Math.max(maxX, span.x1);
      maxY = Math.max(maxY, span.y1);
      prevX1 = Math.max(prevX1 ?? span.x1, span.x1);
      prevHeight = span.height;
    }

    flushSegment();
  }
  return segments;
}

function isTextItem(item: unknown): item is TextItem {
  return item !== null && typeof item === "object" && "str" in item && typeof (item as TextItem).str === "string";
}

export async function readPdf(
  bytes: Uint8Array,
  document: DocumentReference,
  limitOverrides?: Partial<DocumentReadLimits>,
): Promise<DocumentReadResult> {
  const limits = resolveLimits(limitOverrides);
  if (bytes.byteLength > limits.maxFileBytes) {
    throw new DocumentReadError("file_too_large", "file_size_limit", "PDF dosya boyutu izin verilen sınırı aşıyor.");
  }
  if (bytes.byteLength < PDF_MAGIC.length || PDF_MAGIC.some((expected, idx) => bytes[idx] !== expected)) {
    throw new DocumentReadError("invalid_input", "invalid_magic_bytes", "Dosya geçerli bir PDF başlığı taşımıyor.");
  }

  // Copy into a plain Uint8Array (not a Node Buffer) because pdf.js rejects Buffer and detaches the buffer.
  const pdfData = new Uint8Array(bytes.byteLength);
  pdfData.set(bytes);
  const loadingTask = getDocument({
    data: pdfData,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: true,
    verbosity: VerbosityLevel.ERRORS,
  });

  let pdfDoc: Awaited<typeof loadingTask.promise> | undefined;
  try {
    pdfDoc = await loadingTask.promise;

    const jsActions = await pdfDoc.getJSActions();
    if (jsActions !== null && jsActions.size > 0) {
      throw new DocumentReadError("unsupported_file", "pdf_javascript_detected", "JavaScript içeren PDF kabul edilmez.");
    }

    if (pdfDoc.numPages === 0) {
      throw new DocumentReadError("invalid_input", "corrupt_pdf", "PDF belgesi sayfa içermiyor.");
    }
    if (pdfDoc.numPages > limits.maxPages) {
      throw new DocumentReadError("file_too_large", "limit_exceeded", "PDF sayfa sayısı izin verilen sınırı aşıyor.");
    }

    const pages: PdfPreviewPage[] = [];
    const segments: Extract<TextExtractionResult, { status: "success" }>["segments"] = [];
    const textParts: string[] = [];

    for (let pageNumber = 1; pageNumber <= pdfDoc.numPages; pageNumber += 1) {
      const page = await pdfDoc.getPage(pageNumber);
      try {
        const pageJsActions = await page.getJSActions();
        if (pageJsActions !== null && pageJsActions.size > 0) {
          throw new DocumentReadError("unsupported_file", "pdf_javascript_detected", "JavaScript içeren PDF sayfası kabul edilmez.");
        }
        const viewport = page.getViewport({ scale: 1.0 });
        const content = await page.getTextContent();
        const spans: PositionedSpan[] = [];

        for (const rawItem of content.items) {
          if (!isTextItem(rawItem)) continue;
          const cleaned = sanitizePlainText(rawItem.str);
          if (cleaned.trim().length === 0) continue;
          const tx = Util.transform(viewport.transform, rawItem.transform);
          const x0 = tx[4] ?? 0;
          const baseline = tx[5] ?? 0;
          const itemHeight = Math.max(rawItem.height || Math.abs(tx[3] ?? 0) || Math.abs(tx[0] ?? 0), 1);
          const itemWidth = Math.max(rawItem.width || 1, 1);
          spans.push({
            text: cleaned,
            x0,
            y0: baseline - itemHeight,
            x1: x0 + itemWidth,
            y1: baseline,
            height: itemHeight,
            baseline,
          });
        }

        const pageSegments = groupSpansIntoLines(spans, pageNumber, viewport.width, viewport.height);
        pages.push({ page: pageNumber, segments: pageSegments });
        for (const segment of pageSegments) {
          segments.push(segment);
          textParts.push(segment.text);
        }
      } finally {
        page.cleanup();
      }
    }

    const hasEmbeddedText = textParts.length > 0;
    return {
      document,
      extraction: {
        status: "success",
        document,
        method: "embedded_text",
        text: textParts.join("\n"),
        segments,
      },
      preview: {
        kind: "pdf",
        pageCount: pdfDoc.numPages,
        hasEmbeddedText,
        pages,
      },
      needsOcr: !hasEmbeddedText,
      uncertainCells: [],
      securityNotes: [],
    };
  } catch (error) {
    if (error instanceof DocumentReadError) throw error;
    const name = error instanceof Error ? error.name : "";
    if (name === "PasswordException") {
      throw new DocumentReadError("unsupported_file", "encrypted_file", "Şifreli PDF dosyaları desteklenmez.");
    }
    throw new DocumentReadError("invalid_input", "corrupt_pdf", "PDF dosyası bozuk veya okunamadı.");
  } finally {
    if (pdfDoc !== undefined) pdfDoc.cleanup();
    await loadingTask.destroy();
  }
}
