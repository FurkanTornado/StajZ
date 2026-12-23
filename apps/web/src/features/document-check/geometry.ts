import type { FindingLocation } from "@stajz/contracts";

export type PageRegionLocation = Extract<FindingLocation, { kind: "page_region" }>;

export interface PercentBox {
  readonly leftPercent: number;
  readonly topPercent: number;
  readonly widthPercent: number;
  readonly heightPercent: number;
}

export interface PixelBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface ParsedXlsxAddress {
  readonly column: string;
  readonly columnIndex: number;
  readonly row: number;
}

export interface ParsedXlsxRange {
  readonly start: ParsedXlsxAddress;
  readonly end: ParsedXlsxAddress;
}

export interface TextRangeSlice {
  readonly before: string;
  readonly highlight: string;
  readonly after: string;
  readonly applied: boolean;
}

const MIN_SPAN = 0.0001;
const CELL_REF_PATTERN = /^([A-Z]{1,3})([1-9][0-9]*)$/;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Sayfa boyutuna oranlı [0, 1] dikdörtgeni güvenli sınırlar içine çeker.
 * Yüzdelik yerleşim kullandığı için yakınlaştırma ve döndürmede kayma olmaz.
 */
export function normalizePageRegion(region: PageRegionLocation): PageRegionLocation | null {
  if (!Number.isInteger(region.page) || region.page < 1) return null;
  if (
    !Number.isFinite(region.x) ||
    !Number.isFinite(region.y) ||
    !Number.isFinite(region.width) ||
    !Number.isFinite(region.height) ||
    region.width <= 0 ||
    region.height <= 0
  ) {
    return null;
  }

  const x = clamp(region.x, 0, 1 - MIN_SPAN);
  const y = clamp(region.y, 0, 1 - MIN_SPAN);
  const width = clamp(region.width, MIN_SPAN, 1 - x);
  const height = clamp(region.height, MIN_SPAN, 1 - y);

  return {
    kind: "page_region",
    page: region.page,
    x,
    y,
    width,
    height,
  };
}

export function pageRegionToPercentBox(region: PageRegionLocation): PercentBox | null {
  const safe = normalizePageRegion(region);
  if (safe === null) return null;
  return {
    leftPercent: Number((safe.x * 100).toFixed(4)),
    topPercent: Number((safe.y * 100).toFixed(4)),
    widthPercent: Number((safe.width * 100).toFixed(4)),
    heightPercent: Number((safe.height * 100).toFixed(4)),
  };
}

export function pageRegionToPixelBox(
  region: PageRegionLocation,
  surfaceWidth: number,
  surfaceHeight: number,
): PixelBox | null {
  if (!Number.isFinite(surfaceWidth) || !Number.isFinite(surfaceHeight) || surfaceWidth <= 0 || surfaceHeight <= 0) {
    return null;
  }
  const safe = normalizePageRegion(region);
  if (safe === null) return null;
  return {
    left: safe.x * surfaceWidth,
    top: safe.y * surfaceHeight,
    width: safe.width * surfaceWidth,
    height: safe.height * surfaceHeight,
  };
}

export function columnLettersToIndex(letters: string): number {
  const normalized = letters.toUpperCase();
  let index = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    index = index * 26 + (code - 64);
  }
  return index;
}

export function indexToColumnLetters(index: number): string {
  if (!Number.isInteger(index) || index < 1) return "";
  let current = index;
  let result = "";
  while (current > 0) {
    const rem = (current - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    current = Math.floor((current - 1) / 26);
  }
  return result;
}

export function parseXlsxAddress(address: string): ParsedXlsxAddress | null {
  const match = CELL_REF_PATTERN.exec(address.trim().toUpperCase());
  if (match === null) return null;
  const column = match[1];
  const rowText = match[2];
  if (column === undefined || rowText === undefined) return null;
  const columnIndex = columnLettersToIndex(column);
  const row = Number.parseInt(rowText, 10);
  if (columnIndex < 1 || !Number.isInteger(row) || row < 1) return null;
  return { column, columnIndex, row };
}

export function parseXlsxRange(range: string): ParsedXlsxRange | null {
  const parts = range.trim().toUpperCase().split(":");
  if (parts.length !== 1 && parts.length !== 2) return null;
  const first = parseXlsxAddress(parts[0] ?? "");
  if (first === null) return null;
  if (parts.length === 1) {
    return { start: first, end: first };
  }
  const second = parseXlsxAddress(parts[1] ?? "");
  if (second === null) return null;
  const minCol = Math.min(first.columnIndex, second.columnIndex);
  const maxCol = Math.max(first.columnIndex, second.columnIndex);
  const minRow = Math.min(first.row, second.row);
  const maxRow = Math.max(first.row, second.row);
  return {
    start: { column: indexToColumnLetters(minCol), columnIndex: minCol, row: minRow },
    end: { column: indexToColumnLetters(maxCol), columnIndex: maxCol, row: maxRow },
  };
}

export function isXlsxCellInRange(column: string, row: number, range: string): boolean {
  const parsed = parseXlsxRange(range);
  if (parsed === null) return false;
  const colIndex = columnLettersToIndex(column);
  if (colIndex < 1 || !Number.isInteger(row) || row < 1) return false;
  return (
    colIndex >= parsed.start.columnIndex &&
    colIndex <= parsed.end.columnIndex &&
    row >= parsed.start.row &&
    row <= parsed.end.row
  );
}

/**
 * DOCX metin aralığını düz metin olarak üçe böler; HTML üretmez.
 */
export function splitTextByRange(
  text: string,
  textRange?: { readonly start: number; readonly end: number },
): TextRangeSlice {
  if (
    textRange === undefined ||
    text.length === 0 ||
    !Number.isInteger(textRange.start) ||
    !Number.isInteger(textRange.end) ||
    textRange.start < 0 ||
    textRange.end <= textRange.start ||
    textRange.start >= text.length
  ) {
    return { before: "", highlight: text, after: "", applied: false };
  }

  const end = Math.min(text.length, textRange.end);
  return {
    before: text.slice(0, textRange.start),
    highlight: text.slice(textRange.start, end),
    after: text.slice(end),
    applied: true,
  };
}
