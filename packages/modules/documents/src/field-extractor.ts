import type { SafePreviewContent, UncertainCellInfo } from "@stajz/adapter-documents";
import type { StructuredExtractionResult } from "@stajz/ai-core";
import type { DocumentReference, FindingLocation } from "@stajz/contracts";
import {
  isExtractableFieldKey,
  LABEL_TO_FIELD,
  normalizeLabel,
  type ExtractableFieldKey,
  type ExtractedFieldValues,
  type FieldConflict,
  type FieldLocationMap,
  type FieldReading,
  type FieldReadingSource,
} from "./field-catalog.js";

export interface FieldExtractionResult {
  readonly values: ExtractedFieldValues;
  readonly fieldLocations: FieldLocationMap;
  readonly explicitFields: ReadonlySet<ExtractableFieldKey>;
  readonly uncertainFields: ReadonlySet<ExtractableFieldKey>;
  readonly uncertainSources: ReadonlyMap<ExtractableFieldKey, ReadonlySet<FieldReadingSource>>;
  readonly conflicts: readonly FieldConflict[];
  readonly readingsByField: ReadonlyMap<ExtractableFieldKey, readonly FieldReading[]>;
}

export function sanitizeLocationForDocument(
  location: FindingLocation | undefined,
  document: DocumentReference,
  pageCount?: number,
): FindingLocation {
  if (location === undefined || location.kind === "document") return { kind: "document" };
  if (location.kind === "page_region") {
    const allowsPage = document.type === "pdf" || document.type === "jpeg" || document.type === "png";
    if (!allowsPage) return { kind: "document" };
    if (
      !Number.isFinite(location.x) || !Number.isFinite(location.y) ||
      !Number.isFinite(location.width) || !Number.isFinite(location.height)
    ) return { kind: "document" };
    if (
      !Number.isInteger(location.page) ||
      location.page < 1 ||
      (pageCount !== undefined && location.page > pageCount) ||
      location.x < 0 || location.y < 0 ||
      location.width <= 0 || location.height <= 0 ||
      location.x + location.width > 1 || location.y + location.height > 1
    ) return { kind: "document" };
    return location;
  }
  if ("textRange" in location && location.textRange !== undefined) {
    if (
      !Number.isInteger(location.textRange.start) ||
      !Number.isInteger(location.textRange.end) ||
      location.textRange.start < 0 ||
      location.textRange.end <= location.textRange.start
    ) {
      return { kind: "document" };
    }
  }
  if (location.kind === "xlsx_cell") return document.type === "xlsx" ? location : { kind: "document" };
  if (location.kind === "docx_paragraph" || location.kind === "docx_table_cell") {
    return document.type === "docx" ? location : { kind: "document" };
  }
  return { kind: "document" };
}

interface ParsedAssignment {
  readonly field: ExtractableFieldKey;
  readonly value: string;
  readonly valueStart: number;
  readonly valueEnd: number;
}

export function parseUntrustedAssignment(line: string): ParsedAssignment | undefined {
  // Prefer `=` for key=value pairs (avoid splitting URLs or times inside values); fall back to `:`.
  const eqIndex = line.indexOf("=");
  const colonIndex = line.indexOf(":");
  const sepIndex = eqIndex > 0 && (colonIndex === -1 || eqIndex < colonIndex)
    ? eqIndex
    : colonIndex;
  if (sepIndex <= 0) return undefined;

  const rawLabel = line.slice(0, sepIndex);
  const field = LABEL_TO_FIELD.get(normalizeLabel(rawLabel));
  if (field === undefined) return undefined;

  const afterSep = line.slice(sepIndex + 1);
  const leadingWs = afterSep.length - afterSep.trimStart().length;
  const trimmedValue = afterSep.trim();
  const valueStart = sepIndex + 1 + leadingWs;
  const valueEnd = valueStart + trimmedValue.length;
  return { field, value: trimmedValue, valueStart, valueEnd };
}

function normalizeReadingValue(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/g, " ");
}

function withTextRange(
  base: FindingLocation,
  start: number,
  end: number,
): FindingLocation {
  // Contract requires end > start; omit textRange for empty expected slots.
  if (end <= start) return base;
  if (base.kind === "docx_paragraph") {
    return { kind: "docx_paragraph", paragraphIndex: base.paragraphIndex, textRange: { start, end } };
  }
  if (base.kind === "docx_table_cell") {
    return {
      kind: "docx_table_cell",
      tableIndex: base.tableIndex,
      rowIndex: base.rowIndex,
      cellIndex: base.cellIndex,
      textRange: { start, end },
    };
  }
  return base;
}

function columnNameToIndex(column: string): number {
  let index = 0;
  for (let i = 0; i < column.length; i += 1) {
    index = index * 26 + (column.charCodeAt(i) - 64);
  }
  return index;
}

function columnIndexToName(index1Based: number): string {
  let n = index1Based;
  let result = "";
  while (n > 0) {
    const remainder = (n - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

class ExtractionAccumulator {
  readonly values: Record<string, string> = {};
  readonly fieldLocations: Record<string, FindingLocation> = {};
  readonly explicitFields = new Set<ExtractableFieldKey>();
  readonly uncertainFields = new Set<ExtractableFieldKey>();
  readonly uncertainSources = new Map<ExtractableFieldKey, Set<FieldReadingSource>>();
  readonly readingsByField = new Map<ExtractableFieldKey, FieldReading[]>();

  addReading(
    field: ExtractableFieldKey,
    value: string,
    source: FieldReadingSource,
    location: FindingLocation,
  ): void {
    this.explicitFields.add(field);
    const list = this.readingsByField.get(field) ?? [];
    list.push({ value, source, location });
    this.readingsByField.set(field, list);

    if (this.fieldLocations[field] === undefined) {
      this.fieldLocations[field] = location;
    }

    const normalizedNew = normalizeReadingValue(value);
    const existing = this.values[field];
    if (existing === undefined) {
      this.values[field] = value;
      return;
    }

    if (normalizeReadingValue(existing) !== normalizedNew) {
      // Never resolve conflicting readings by guessing.
      this.uncertainFields.add(field);
    }
  }

  markUncertain(
    field: ExtractableFieldKey,
    location: FindingLocation,
    source?: FieldReadingSource,
  ): void {
    this.explicitFields.add(field);
    this.uncertainFields.add(field);
    if (source !== undefined) {
      const sources = this.uncertainSources.get(field) ?? new Set<FieldReadingSource>();
      sources.add(source);
      this.uncertainSources.set(field, sources);
    }
    if (this.fieldLocations[field] === undefined) {
      this.fieldLocations[field] = location;
    }
  }

  build(): FieldExtractionResult {
    const conflicts: FieldConflict[] = [];
    for (const [field, readings] of this.readingsByField.entries()) {
      const uniqueByValue = new Map<string, FieldReading>();
      for (const reading of readings) {
        const key = normalizeReadingValue(reading.value);
        if (!uniqueByValue.has(key)) uniqueByValue.set(key, reading);
      }
      if (uniqueByValue.size > 1) {
        conflicts.push({
          field,
          readings: [...uniqueByValue.values()],
          reason: "Aynı alan için çelişkili okumalar bulundu; tahminle çözülmedi.",
        });
        this.uncertainFields.add(field);
      }
    }
    return {
      values: this.values as ExtractedFieldValues,
      fieldLocations: this.fieldLocations as FieldLocationMap,
      explicitFields: this.explicitFields,
      uncertainFields: this.uncertainFields,
      uncertainSources: this.uncertainSources,
      conflicts,
      readingsByField: this.readingsByField,
    };
  }
}

interface VisualSegment {
  readonly text: string;
  readonly location: FindingLocation;
}

type RowCellParse =
  | { readonly kind: "inline_value"; readonly assignment: ParsedAssignment }
  | { readonly kind: "empty_label"; readonly field: ExtractableFieldKey; readonly separator: "=" | ":" }
  | { readonly kind: "bare_label"; readonly field: ExtractableFieldKey }
  | { readonly kind: "other" };

function parseRowCell(text: string): RowCellParse {
  const inline = parseUntrustedAssignment(text);
  if (inline !== undefined) {
    if (inline.value.length > 0) return { kind: "inline_value", assignment: inline };
    const eqIndex = text.indexOf("=");
    const colonIndex = text.indexOf(":");
    const separator = eqIndex > 0 && (colonIndex === -1 || eqIndex < colonIndex) ? "=" : ":";
    return { kind: "empty_label", field: inline.field, separator };
  }
  const bareField = LABEL_TO_FIELD.get(normalizeLabel(text));
  if (bareField !== undefined) return { kind: "bare_label", field: bareField };
  return { kind: "other" };
}

function isFieldLabelText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  return parseRowCell(trimmed).kind !== "other";
}

function formatPairedLabel(rawText: string, separator: "=" | ":" | undefined, value: string): string {
  const trimmedLabel = rawText.trim();
  // Collapse embedded newlines so an untrusted value cell cannot forge a new key=value line.
  const cleanValue = value.replace(/\r?\n/g, " ").trim();
  if (separator === "=") return cleanValue.length > 0 ? `${trimmedLabel}${cleanValue}` : trimmedLabel;
  if (separator === ":") return cleanValue.length > 0 ? `${trimmedLabel} ${cleanValue}` : trimmedLabel;
  return cleanValue.length > 0 ? `${trimmedLabel}: ${cleanValue}` : `${trimmedLabel}:`;
}

function appendPlainTextForSequentialRow(cells: readonly string[], lines: string[]): void {
  for (let i = 0; i < cells.length; i += 1) {
    const text = cells[i] ?? "";
    if (text.trim().length === 0) continue;
    if (text.includes("\n")) {
      lines.push(text);
      continue;
    }
    const parsed = parseRowCell(text);
    if (parsed.kind === "empty_label" || parsed.kind === "bare_label") {
      const separator = parsed.kind === "empty_label" ? parsed.separator : undefined;
      const next = cells[i + 1];
      if (next !== undefined && next.trim().length > 0 && !next.includes("\n") && !isFieldLabelText(next)) {
        lines.push(formatPairedLabel(text, separator, next));
        i += 1;
      } else {
        lines.push(formatPairedLabel(text, separator, ""));
      }
      continue;
    }
    lines.push(text);
  }
}

function appendPlainTextForXlsxRow(
  cells: readonly Extract<SafePreviewContent, { kind: "xlsx" }>["sheets"][number]["rows"][number]["cells"][number][],
  lines: string[],
): void {
  const sorted = [...cells].sort((a, b) => columnNameToIndex(a.column) - columnNameToIndex(b.column));
  const byCol = new Map(sorted.map((cell) => [columnNameToIndex(cell.column), cell]));
  const consumed = new Set<string>();

  for (const cell of sorted) {
    if (consumed.has(cell.address) || cell.text.trim().length === 0) continue;
    if (cell.text.includes("\n")) {
      lines.push(cell.text);
      continue;
    }
    const parsed = parseRowCell(cell.text);
    if (parsed.kind === "empty_label" || parsed.kind === "bare_label") {
      const separator = parsed.kind === "empty_label" ? parsed.separator : undefined;
      const nextCell = byCol.get(columnNameToIndex(cell.column) + 1);
      if (nextCell?.valueStatus === "formula_missing_value") {
        consumed.add(nextCell.address);
        // Do not emit an empty assignment for an uncached formula cell.
        lines.push(cell.text.trim());
        continue;
      }
      if (nextCell !== undefined && nextCell.text.trim().length > 0 && !isFieldLabelText(nextCell.text)) {
        consumed.add(nextCell.address);
        lines.push(formatPairedLabel(cell.text, separator, nextCell.text));
      } else {
        lines.push(formatPairedLabel(cell.text, separator, ""));
      }
      continue;
    }
    lines.push(cell.text);
  }
}

function groupPageSegmentsIntoRows(segments: readonly VisualSegment[]): VisualSegment[][] {
  const positioned: { readonly segment: VisualSegment; readonly x: number; readonly yCenter: number; readonly height: number }[] = [];
  const standalone: VisualSegment[][] = [];

  for (const segment of segments) {
    if (segment.location.kind === "page_region" && !segment.text.includes("\n")) {
      positioned.push({
        segment,
        x: segment.location.x,
        yCenter: segment.location.y + segment.location.height / 2,
        height: segment.location.height,
      });
    } else {
      standalone.push([segment]);
    }
  }

  positioned.sort((a, b) => {
    const dy = a.yCenter - b.yCenter;
    if (Math.abs(dy) > 0.004) return dy;
    return a.x - b.x;
  });

  const rows: { anchorY: number; maxHeight: number; items: typeof positioned }[] = [];
  for (const item of positioned) {
    const current = rows.at(-1);
    if (
      current !== undefined &&
      Math.abs(item.yCenter - current.anchorY) <= Math.max(current.maxHeight, item.height) * 0.6
    ) {
      current.items.push(item);
      current.maxHeight = Math.max(current.maxHeight, item.height);
    } else {
      rows.push({ anchorY: item.yCenter, maxHeight: item.height, items: [item] });
    }
  }

  return [
    ...rows.map((row) => row.items.sort((a, b) => a.x - b.x).map((item) => item.segment)),
    ...standalone,
  ];
}

function extractFromVisualRow(
  row: readonly VisualSegment[],
  acc: ExtractionAccumulator,
  document: DocumentReference,
  source: FieldReadingSource,
  pageCount?: number,
): void {
  for (let i = 0; i < row.length; i += 1) {
    const segment = row[i];
    if (segment === undefined) continue;
    const loc = sanitizeLocationForDocument(segment.location, document, pageCount);

    if (segment.text.includes("\n")) {
      for (const line of segment.text.split("\n")) {
        const assignment = parseUntrustedAssignment(line);
        if (assignment !== undefined) {
          acc.addReading(assignment.field, assignment.value, source, loc);
        }
      }
      continue;
    }

    const parsed = parseRowCell(segment.text);
    if (parsed.kind === "inline_value") {
      acc.addReading(parsed.assignment.field, parsed.assignment.value, source, loc);
      continue;
    }
    if (parsed.kind !== "empty_label" && parsed.kind !== "bare_label") continue;
    const next = row[i + 1];
    // Never steal an adjacent label as the value of an empty table cell.
    if (next !== undefined && !next.text.includes("\n") && !isFieldLabelText(next.text)) {
      const nextLoc = sanitizeLocationForDocument(next.location, document, pageCount);
      acc.addReading(parsed.field, next.text.trim(), source, nextLoc);
      i += 1;
    } else {
      acc.addReading(parsed.field, "", source, loc);
    }
  }
}

export function extractFieldsFromPreview(
  preview: SafePreviewContent,
  document: DocumentReference,
  uncertainCells: readonly UncertainCellInfo[] = [],
  sourceOverride?: FieldReadingSource,
  unplacedDocumentSegments: readonly VisualSegment[] = [],
): FieldExtractionResult {
  const acc = new ExtractionAccumulator();
  const uncertainCellKeys = new Set(
    uncertainCells.map((cell) => `${cell.location.sheetName}!${cell.location.range}`),
  );
  const pageCount = preview.kind === "pdf"
    ? preview.pageCount
    : preview.kind === "image"
      ? 1
      : undefined;

  if (preview.kind === "docx") {
    for (const block of preview.blocks) {
      if (block.kind === "paragraph") {
        const assignment = parseUntrustedAssignment(block.text);
        if (assignment !== undefined) {
          const loc = sanitizeLocationForDocument(
            withTextRange(block.location, assignment.valueStart, assignment.valueEnd),
            document,
          );
          acc.addReading(assignment.field, assignment.value, sourceOverride ?? "document_text", loc);
        }
      } else {
        for (const row of block.rows) {
          for (let i = 0; i < row.cells.length; i += 1) {
            const cell = row.cells[i];
            if (cell === undefined) continue;
            const parsed = parseRowCell(cell.text);
            if (parsed.kind === "inline_value") {
              const loc = sanitizeLocationForDocument(
                withTextRange(cell.location, parsed.assignment.valueStart, parsed.assignment.valueEnd),
                document,
              );
              acc.addReading(parsed.assignment.field, parsed.assignment.value, sourceOverride ?? "document_text", loc);
              continue;
            }
            if (parsed.kind !== "empty_label" && parsed.kind !== "bare_label") continue;
            const nextCell = row.cells[i + 1];
            // Never steal an adjacent label as the value of an empty table cell.
            if (nextCell !== undefined && !isFieldLabelText(nextCell.text)) {
              const loc = sanitizeLocationForDocument(nextCell.location, document);
              acc.addReading(parsed.field, nextCell.text.trim(), sourceOverride ?? "document_text", loc);
              i += 1;
            } else {
              const loc = sanitizeLocationForDocument(cell.location, document);
              acc.addReading(parsed.field, "", sourceOverride ?? "document_text", loc);
            }
          }
        }
      }
    }
  } else if (preview.kind === "xlsx") {
    for (const sheet of preview.sheets) {
      for (const row of sheet.rows) {
        const sortedCells = [...row.cells].sort((a, b) => columnNameToIndex(a.column) - columnNameToIndex(b.column));
        const byCol = new Map(sortedCells.map((cell) => [columnNameToIndex(cell.column), cell]));
        const consumed = new Set<string>();
        for (const cell of sortedCells) {
          if (consumed.has(cell.address)) continue;
          const cellKey = `${sheet.sheetName}!${cell.address}`;
          const cellLoc = sanitizeLocationForDocument(cell.location, document);
          const cellUncertain = cell.valueStatus === "formula_missing_value" || uncertainCellKeys.has(cellKey);
          const parsed = parseRowCell(cell.text);

          if (parsed.kind === "inline_value") {
            if (cellUncertain) {
              acc.markUncertain(parsed.assignment.field, cellLoc);
            } else {
              acc.addReading(parsed.assignment.field, parsed.assignment.value, sourceOverride ?? "document_text", cellLoc);
            }
            continue;
          }
          if (parsed.kind !== "empty_label" && parsed.kind !== "bare_label") continue;
          if (cellUncertain) {
            acc.markUncertain(parsed.field, cellLoc);
            continue;
          }

          const nextColIndex = columnNameToIndex(cell.column) + 1;
          const nextCell = byCol.get(nextColIndex);
          // Never steal an adjacent label as the value of an empty spreadsheet cell.
          if (nextCell !== undefined && isFieldLabelText(nextCell.text)) {
            acc.addReading(parsed.field, "", sourceOverride ?? "document_text", cellLoc);
            continue;
          }

          const targetAddress = nextCell?.address ?? `${columnIndexToName(nextColIndex)}${cell.row}`;
          const targetLoc = sanitizeLocationForDocument(
            { kind: "xlsx_cell", sheetName: sheet.sheetName, range: targetAddress },
            document,
          );
          const targetKey = `${sheet.sheetName}!${targetAddress}`;
          if (nextCell !== undefined) consumed.add(nextCell.address);

          if (
            nextCell?.valueStatus === "formula_missing_value" ||
            uncertainCellKeys.has(targetKey)
          ) {
            acc.markUncertain(parsed.field, targetLoc);
          } else {
            acc.addReading(parsed.field, nextCell?.text.trim() ?? "", sourceOverride ?? "document_text", targetLoc);
          }
        }
      }
    }
  } else {
    const defaultSource: FieldReadingSource = preview.kind === "image"
      ? "ocr_text"
      : sourceOverride ?? "document_text";

    if (preview.kind === "pdf") {
      for (const page of preview.pages) {
        for (const row of groupPageSegmentsIntoRows(page.segments)) {
          extractFromVisualRow(row, acc, document, defaultSource, pageCount);
        }
      }
    } else {
      for (const row of groupPageSegmentsIntoRows(preview.segments)) {
        extractFromVisualRow(row, acc, document, defaultSource, pageCount);
      }
    }

    for (const segment of unplacedDocumentSegments) {
      for (const line of segment.text.split("\n")) {
        const assignment = parseUntrustedAssignment(line);
        if (assignment !== undefined) {
          acc.addReading(assignment.field, assignment.value, defaultSource, { kind: "document" });
        }
      }
    }
  }

  return acc.build();
}

export function mergeStructuredExtraction(
  base: FieldExtractionResult,
  extraction: StructuredExtractionResult,
  document: DocumentReference,
  pageCount?: number,
): FieldExtractionResult {
  const acc = new ExtractionAccumulator();

  for (const field of base.explicitFields) {
    const existingLoc = base.fieldLocations[field];
    const existingReadings = base.readingsByField.get(field) ?? [];
    if (existingReadings.length === 0) {
      const existingSources = base.uncertainSources.get(field);
      const firstSource = existingSources === undefined ? undefined : [...existingSources][0];
      acc.markUncertain(field, sanitizeLocationForDocument(existingLoc, document, pageCount), firstSource);
    } else {
      for (const reading of existingReadings) {
        acc.addReading(
          field,
          reading.value,
          reading.source,
          sanitizeLocationForDocument(reading.location, document, pageCount),
        );
      }
    }
  }
  for (const field of base.uncertainFields) {
    const existingSources = base.uncertainSources.get(field);
    if (existingSources !== undefined && existingSources.size > 0) {
      for (const source of existingSources) {
        acc.markUncertain(field, sanitizeLocationForDocument(base.fieldLocations[field], document, pageCount), source);
      }
    } else {
      acc.markUncertain(field, sanitizeLocationForDocument(base.fieldLocations[field], document, pageCount));
    }
  }

  for (const item of extraction.fields) {
    // Allowlist prevents prompt-injected keys or `uploadedAt` from entering rule inputs.
    if (!isExtractableFieldKey(item.name)) continue;
    const loc = sanitizeLocationForDocument(item.source, document, pageCount);
    if (item.confidence === "uncertain" || item.value === null) {
      acc.markUncertain(item.name, loc, "structured_extraction");
      continue;
    }
    acc.addReading(item.name, item.value, "structured_extraction", loc);
  }

  return acc.build();
}

export function buildUntrustedPlainText(
  preview: SafePreviewContent,
  unplacedDocumentSegments: readonly VisualSegment[] = [],
): string {
  const lines: string[] = [];
  if (preview.kind === "docx") {
    for (const block of preview.blocks) {
      if (block.kind === "paragraph") {
        if (block.text.trim().length > 0) lines.push(block.text);
      } else {
        for (const row of block.rows) {
          appendPlainTextForSequentialRow(row.cells.map((cell) => cell.text), lines);
        }
      }
    }
    return lines.join("\n");
  }
  if (preview.kind === "xlsx") {
    for (const sheet of preview.sheets) {
      for (const row of sheet.rows) {
        appendPlainTextForXlsxRow(row.cells, lines);
      }
    }
    return lines.join("\n");
  }
  if (preview.kind === "pdf") {
    for (const page of preview.pages) {
      for (const row of groupPageSegmentsIntoRows(page.segments)) {
        appendPlainTextForSequentialRow(row.map((segment) => segment.text), lines);
      }
    }
    for (const segment of unplacedDocumentSegments) {
      if (segment.text.trim().length > 0) lines.push(segment.text);
    }
    return lines.join("\n");
  }
  for (const row of groupPageSegmentsIntoRows(preview.segments)) {
    appendPlainTextForSequentialRow(row.map((segment) => segment.text), lines);
  }
  return lines.join("\n");
}
