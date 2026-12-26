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
type Matrix = number[];

export interface PdfOperatorList {
  readonly fnArray: readonly number[];
  readonly argsArray: readonly unknown[];
}

interface PdfViewport {
  readonly transform: number[];
  readonly width: number;
  readonly height: number;
}

function toMatrix(value: unknown): Matrix {
  return Array.from(value as ArrayLike<number>, Number);
}

/** Placement of every image painted by one operator, each relative to the current transform. */
function imagePlacements(op: number, args: unknown[]): Matrix[] {
  switch (op) {
    case OPS.paintImageXObject:
    case OPS.paintInlineImageXObject:
    case OPS.paintImageMaskXObject:
    case OPS.paintSolidColorImageMask:
      return [[1, 0, 0, 1, 0, 0]];
    case OPS.paintImageXObjectRepeat: {
      const [, scaleX, scaleY, positions] = args as [unknown, number, number, ArrayLike<number>];
      return pairs(positions).map(([x, y]) => [scaleX, 0, 0, scaleY, x, y]);
    }
    case OPS.paintImageMaskXObjectRepeat: {
      const [, scaleX, skewX, skewY, scaleY, positions] = args as [unknown, number, number, number, number, ArrayLike<number>];
      return pairs(positions).map(([x, y]) => [scaleX, skewX, skewY, scaleY, x, y]);
    }
    case OPS.paintInlineImageXObjectGroup:
      return (args[1] as { transform: unknown }[]).map((entry) => toMatrix(entry.transform));
    case OPS.paintImageMaskXObjectGroup:
      return (args[0] as { transform: unknown }[]).map((entry) => toMatrix(entry.transform));
    default:
      return [];
  }
}

function pairs(values: ArrayLike<number>): [number, number][] {
  return Array.from({ length: values.length / 2 }, (_, index) => [values[index * 2]!, values[index * 2 + 1]!]);
}

export function pdfImageRegions(operatorList: PdfOperatorList, viewport: PdfViewport, page: number): PdfImageRegion[] {
  const output: PdfImageRegion[] = [];
  const stack: Matrix[] = [];
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];

  operatorList.fnArray.forEach((op, index) => {
    const args = (operatorList.argsArray[index] ?? []) as unknown[];
    switch (op) {
      case OPS.save:
        stack.push(ctm);
        return;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
      case OPS.endAnnotation:
        ctm = stack.pop() ?? ctm;
        return;
      case OPS.transform:
        ctm = Util.transform(ctm, toMatrix(args));
        return;
      case OPS.paintFormXObjectBegin:
        stack.push(ctm);
        if (args[0]) ctm = Util.transform(ctm, toMatrix(args[0]));
        return;
      case OPS.beginAnnotation:
        // Annotation appearances are placed relative to the page, not to the preceding content.
        stack.push(ctm);
        ctm = Util.transform(toMatrix(args[2]), toMatrix(args[3]));
        return;
      default:
        for (const placement of imagePlacements(op, args)) {
          const [a, b, c, d, e, f] = Util.transform(viewport.transform, Util.transform(ctm, placement)) as [number, number, number, number, number, number];
          const xs = [e, e + a, e + c, e + a + c];
          const ys = [f, f + b, f + d, f + b + d];
          const x0 = Math.max(0, Math.min(...xs));
          const y0 = Math.max(0, Math.min(...ys));
          const x1 = Math.min(viewport.width, Math.max(...xs));
          const y1 = Math.min(viewport.height, Math.max(...ys));
          if (x1 > x0 && y1 > y0) {
            output.push({ location: toPageRegion(page, x0, y0, x1, y1, viewport.width, viewport.height) });
          }
        }
    }
  });
  return output;
}

type PdfPage = Awaited<ReturnType<Awaited<ReturnType<typeof getDocument>["promise"]>["getPage"]>>;

/**
 * pdf.js resolves getOperatorList even when its worker fails part-way (e.g. an image over maxImageSize),
 * leaving a silently truncated list. Only a successful stream delivers a last chunk, so watch for it.
 */
async function readOperatorList(page: PdfPage): Promise<{ operatorList: PdfOperatorList; complete: boolean }> {
  const internal = page as unknown as { _renderPageChunk(chunk: { lastChunk: boolean }, state: unknown): void };
  const renderChunk = internal._renderPageChunk;
  let complete = false;
  internal._renderPageChunk = function (this: unknown, chunk, state) {
    complete ||= chunk.lastChunk;
    renderChunk.call(this, chunk, state);
  };
  const operatorList = await page.getOperatorList();
  return { operatorList, complete };
}

/** pdf.js reports an image it could not decode as null image data while keeping its paint operator. */
async function allImagesDecoded(page: PdfPage, operatorList: PdfOperatorList): Promise<boolean> {
  const objectIds = operatorList.fnArray.flatMap((op, index) =>
    op === OPS.paintImageXObject || op === OPS.paintImageXObjectRepeat
      ? [(operatorList.argsArray[index] as [string])[0]]
      : [],
  );
  const decoded = await Promise.all(
    objectIds.map(
      (id) =>
        new Promise<boolean>((resolve) => {
          const store = id.startsWith("g_") ? page.commonObjs : page.objs;
          store.get(id, (data: unknown) => resolve(data !== null));
        }),
    ),
  );
  return decoded.every(Boolean);
}

async function inspectPageImages(page: PdfPage, pageNumber: number): Promise<{ images: PdfImageRegion[]; complete: boolean }> {
  const viewport = page.getViewport({ scale: 1.0 });
  const images: PdfImageRegion[] = [];
  try {
    const { operatorList, complete } = await readOperatorList(page);
    images.push(...pdfImageRegions(operatorList, viewport, pageNumber));
    for (const annotation of await page.getAnnotations({ intent: "display" })) {
      if (annotation.subtype !== "Stamp" || !Array.isArray(annotation.rect)) continue;
      const [x0, y0, x1, y1] = annotation.rect as [number, number, number, number];
      const [ax, ay] = viewport.convertToViewportPoint(x0, y0) as [number, number];
      const [bx, by] = viewport.convertToViewportPoint(x1, y1) as [number, number];
      images.push({
        location: toPageRegion(pageNumber, Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by), viewport.width, viewport.height),
      });
    }
    return { images, complete: complete && (await allImagesDecoded(page, operatorList)) };
  } catch {
    return { images, complete: false };
  }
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
    maxImageSize: limits.maxImagePixels,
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
        const inspection = await inspectPageImages(page, pageNumber);
        pdfImages.push(...inspection.images);
        pdfImageInspectionComplete &&= inspection.complete;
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
