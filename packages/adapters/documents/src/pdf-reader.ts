import type { DocumentReference, FindingLocation, TextExtractionResult } from "@stajz/contracts";
import { getDocument, OPS, Util, VerbosityLevel } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextItem } from "pdfjs-dist/types/src/display/api.js";
import { sanitizePlainText } from "./sanitize-text.js";
import {
  DocumentReadError,
  resolveLimits,
  type DocumentReadLimits,
  type DocumentReadResult,
  type PdfPreviewPage,
  type PdfPreviewSegment,
  type PdfImageRegion,
} from "./types.js";

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
export const PDF_SCAN_COVERAGE_THRESHOLD = 0.88;

function multiply(a: number[], b: number[]): number[] { return Util.transform(a, b); }

function pdfImageRegions(operatorList: { fnArray: number[]; argsArray: unknown[][] }, viewport: { transform: number[]; width: number; height: number }, page: number): PdfImageRegion[] {
  const output: PdfImageRegion[] = [];
  const stack: number[][] = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  for (let i = 0; i < operatorList.fnArray.length; i += 1) {
    const op = operatorList.fnArray[i];
    if (op === undefined) continue;
    const args = operatorList.argsArray[i] ?? [];
    if (op === OPS.save) { stack.push(ctm); continue; }
    if (op === OPS.restore) { ctm = stack.pop() ?? ctm; continue; }
    if (op === OPS.transform && args.length >= 6) { ctm = multiply(ctm, args.slice(0, 6).map(Number)); continue; }
    if (op === OPS.paintFormXObjectBegin && Array.isArray(args[0]) && args[0].length >= 6) { stack.push(ctm); ctm = multiply(ctm, args[0].map(Number)); continue; }
    if (op === OPS.paintFormXObjectEnd) { ctm = stack.pop() ?? ctm; continue; }
    const imageOps = new Set<number>([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObjectGroup]);
    if (!imageOps.has(op)) continue;
    const matrix = multiply(viewport.transform, ctm);
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map((point) => { const x = point[0]!; const y = point[1]!; return [matrix[0]! * x + matrix[2]! * y + matrix[4]!, matrix[1]! * x + matrix[3]! * y + matrix[5]!]; });
    const x0 = Math.max(0, Math.min(...corners.map((p) => p[0]!)));
    const y0 = Math.max(0, Math.min(...corners.map((p) => p[1]!)));
    const x1 = Math.min(viewport.width, Math.max(...corners.map((p) => p[0]!)));
    const y1 = Math.min(viewport.height, Math.max(...corners.map((p) => p[1]!)));
    if (x1 > x0 && y1 > y0) output.push({ location: toPageRegion(page, x0, y0, x1, y1, viewport.width, viewport.height), pageAreaRatio: ((x1 - x0) * (y1 - y0)) / (viewport.width * viewport.height) });
  }
  return output;
}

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
    const pdfImages: PdfImageRegion[] = [];
    let pdfImageInspectionComplete = true;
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
        try {
          const operatorList = await page.getOperatorList();
          pdfImages.push(...pdfImageRegions(operatorList, viewport, pageNumber));
          const annotations = await page.getAnnotations({ intent: "display" });
          for (const annotation of annotations) {
            if (annotation.subtype === "Stamp") {
              // Appearance streams vary by PDF producer; unsupported stamp appearances are reported as an unlocated region.
              const rect = annotation.rect;
              if (Array.isArray(rect) && rect.length === 4) {
                const [x0, y0, x1, y1] = rect;
                const a = viewport.convertToViewportPoint(x0, y0);
                const b = viewport.convertToViewportPoint(x1, y1);
                pdfImages.push({ location: toPageRegion(pageNumber, Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]), viewport.width, viewport.height), pageAreaRatio: Math.abs((b[0] - a[0]) * (b[1] - a[1])) / (viewport.width * viewport.height) });
              }
            }
          }
        } catch {
          pdfImageInspectionComplete = false;
        }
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
      pdfImages,
      pdfImageInspectionComplete,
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
