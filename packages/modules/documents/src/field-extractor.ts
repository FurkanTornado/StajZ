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
  readonly conflicts: readonly FieldConflict[];
  readonly readingsByField: ReadonlyMap<ExtractableFieldKey, readonly FieldReading[]>;
}

export function sanitizeLocationForDocument(
  location: FindingLocation | undefined,
  document: DocumentReference,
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
      location.page < 1 || location.x < 0 || location.y < 0 ||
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

  markUncertain(field: ExtractableFieldKey, location: FindingLocation): void {
    this.explicitFields.add(field);
    this.uncertainFields.add(field);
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
      conflicts,
      readingsByField: this.readingsByField,
    };
  }
}

export function extractFieldsFromPreview(
  preview: SafePreviewContent,
  document: DocumentReference,
  uncertainCells: readonly UncertainCellInfo[] = [],
  sourceOverride?: FieldReadingSource,
): FieldExtractionResult {
  const acc = new ExtractionAccumulator();
  const uncertainCellKeys = new Set(
    uncertainCells.map((cell) => `${cell.location.sheetName}!${cell.location.range}`),
  );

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
            const inline = parseUntrustedAssignment(cell.text);
            if (inline !== undefined) {
              const loc = sanitizeLocationForDocument(
                withTextRange(cell.location, inline.valueStart, inline.valueEnd),
                document,
              );
              acc.addReading(inline.field, inline.value, sourceOverride ?? "document_text", loc);
              continue;
            }
            const labelField = LABEL_TO_FIELD.get(normalizeLabel(cell.text));
            const nextCell = row.cells[i + 1];
            if (labelField !== undefined && nextCell !== undefined) {
              const loc = sanitizeLocationForDocument(nextCell.location, document);
              acc.addReading(labelField, nextCell.text.trim(), sourceOverride ?? "document_text", loc);
              i += 1;
            }
          }
        }
      }
    }
  } else if (preview.kind === "xlsx") {
    for (const sheet of preview.sheets) {
      for (const row of sheet.rows) {
        const byCol = new Map(row.cells.map((cell) => [columnNameToIndex(cell.column), cell]));
        for (const cell of row.cells) {
          const inline = parseUntrustedAssignment(cell.text);
          if (inline !== undefined) {
            const cellKey = `${sheet.sheetName}!${cell.address}`;
            const loc = sanitizeLocationForDocument(cell.location, document);
            if (cell.valueStatus === "formula_missing_value" || uncertainCellKeys.has(cellKey)) {
              acc.markUncertain(inline.field, loc);
            } else {
              acc.addReading(inline.field, inline.value, sourceOverride ?? "document_text", loc);
            }
            continue;
          }

          const labelField = LABEL_TO_FIELD.get(normalizeLabel(cell.text));
          if (labelField === undefined) continue;
          const nextColIndex = columnNameToIndex(cell.column) + 1;
          const nextCell = byCol.get(nextColIndex);
          const targetAddress = nextCell?.address ?? `${columnIndexToName(nextColIndex)}${cell.row}`;
          const targetLoc = sanitizeLocationForDocument(
            { kind: "xlsx_cell", sheetName: sheet.sheetName, range: targetAddress },
            document,
          );
          const targetKey = `${sheet.sheetName}!${targetAddress}`;

          if (
            nextCell?.valueStatus === "formula_missing_value" ||
            uncertainCellKeys.has(targetKey)
          ) {
            acc.markUncertain(labelField, targetLoc);
          } else {
            acc.addReading(labelField, nextCell?.text.trim() ?? "", sourceOverride ?? "document_text", targetLoc);
          }
        }
      }
    }
  } else {
    const segments = preview.kind === "pdf"
      ? preview.pages.flatMap((page) => page.segments)
      : preview.segments;
    const defaultSource: FieldReadingSource = preview.kind === "image"
      ? "ocr_text"
      : sourceOverride ?? "document_text";

    for (const segment of segments) {
      for (const line of segment.text.split("\n")) {
        const assignment = parseUntrustedAssignment(line);
        if (assignment !== undefined) {
          const loc = sanitizeLocationForDocument(segment.location, document);
          acc.addReading(assignment.field, assignment.value, defaultSource, loc);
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
): FieldExtractionResult {
  const acc = new ExtractionAccumulator();

  for (const field of base.explicitFields) {
    const existingLoc = base.fieldLocations[field];
    const existingReadings = base.readingsByField.get(field) ?? [];
    if (existingReadings.length === 0) {
      acc.markUncertain(field, sanitizeLocationForDocument(existingLoc, document));
    } else {
      for (const reading of existingReadings) {
        acc.addReading(field, reading.value, reading.source, sanitizeLocationForDocument(reading.location, document));
      }
    }
  }
  for (const field of base.uncertainFields) {
    acc.markUncertain(field, sanitizeLocationForDocument(base.fieldLocations[field], document));
  }

  for (const item of extraction.fields) {
    // Allowlist prevents prompt-injected keys or `uploadedAt` from entering rule inputs.
    if (!isExtractableFieldKey(item.name)) continue;
    const loc = sanitizeLocationForDocument(item.source, document);
    if (item.confidence === "uncertain" || item.value === null) {
      acc.markUncertain(item.name, loc);
      continue;
    }
    const existingReadings = acc.readingsByField.get(item.name);
    if (existingReadings !== undefined && existingReadings.length > 0) {
      // Preserve existing more specific location while recording the second reading for conflict detection.
      acc.addReading(item.name, item.value, "structured_extraction", loc);
    } else {
      acc.addReading(item.name, item.value, "structured_extraction", loc);
    }
  }

  return acc.build();
}

export function buildUntrustedPlainText(preview: SafePreviewContent): string {
  if (preview.kind === "docx") {
    const lines: string[] = [];
    for (const block of preview.blocks) {
      if (block.kind === "paragraph") {
        if (block.text.trim().length > 0) lines.push(block.text);
      } else {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            if (cell.text.trim().length > 0) lines.push(cell.text);
          }
        }
      }
    }
    return lines.join("\n");
  }
  if (preview.kind === "xlsx") {
    const lines: string[] = [];
    for (const sheet of preview.sheets) {
      for (const row of sheet.rows) {
        for (const cell of row.cells) {
          if (cell.text.trim().length > 0) lines.push(cell.text);
        }
      }
    }
    return lines.join("\n");
  }
  if (preview.kind === "pdf") {
    return preview.pages.flatMap((page) => page.segments.map((segment) => segment.text)).join("\n");
  }
  return preview.segments.map((segment) => segment.text).join("\n");
}
