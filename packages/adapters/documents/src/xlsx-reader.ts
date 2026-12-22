import type { DocumentReference, TextExtractionResult } from "@stajz/contracts";
import {
  attrLocal,
  attrsOf,
  childrenOf,
  directTextOf,
  findChildByLocal,
  findChildrenByLocal,
  localNameOf,
  parseSafeXml,
  resolveZipTargetPath,
  tagNameOf,
  type OrderedXmlNode,
} from "./safe-xml.js";
import { inspectSafeZip, type SafeZipArchive } from "./safe-zip.js";
import { sanitizePlainText } from "./sanitize-text.js";
import {
  DocumentReadError,
  resolveLimits,
  type DocumentReadLimits,
  type DocumentReadResult,
  type DocumentSecurityNote,
  type UncertainCellInfo,
  type XlsxCellValueStatus,
  type XlsxPreviewCell,
  type XlsxPreviewRow,
  type XlsxPreviewSheet,
} from "./types.js";

const MACRO_CONTENT_TYPE_PATTERN = /(?:macroenabled|excel\.sheet\.binary|vba|activex|macrosheet)/i;
const CELL_REF_REGEX = /^([A-Z]{1,3})([1-9][0-9]*)$/;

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

function checkXlsxContentTypes(archive: SafeZipArchive, limits: DocumentReadLimits): void {
  const xml = archive.readEntryText("[Content_Types].xml");
  if (xml === undefined) {
    throw new DocumentReadError("invalid_input", "corrupt_archive", "XLSX [Content_Types].xml eksik.");
  }
  const nodes = parseSafeXml(xml, limits);
  const typesNode = findChildByLocal(nodes, "Types");
  const typesTag = typesNode ? tagNameOf(typesNode) : undefined;
  if (!typesNode || !typesTag) {
    throw new DocumentReadError("invalid_input", "corrupt_xml", "XLSX içerik türü tanımı geçersiz.");
  }
  let hasWorkbookMain = false;
  for (const child of childrenOf(typesNode, typesTag)) {
    const childTag = tagNameOf(child);
    if (!childTag) continue;
    const local = localNameOf(childTag);
    if (local !== "Override" && local !== "Default") continue;
    const contentType = attrLocal(attrsOf(child), "ContentType") ?? "";
    if (MACRO_CONTENT_TYPE_PATTERN.test(contentType)) {
      throw new DocumentReadError("unsupported_file", "macro_detected", "Makrolu XLSX kabul edilmez.");
    }
    if (contentType.toLowerCase().includes("spreadsheetml.sheet.main+xml")) {
      hasWorkbookMain = true;
    }
  }
  if (!hasWorkbookMain) {
    throw new DocumentReadError("unsupported_file", "invalid_magic_bytes", "Dosya geçerli bir XLSX belgesi değil.");
  }
}

function collectSharedStrings(archive: SafeZipArchive, limits: DocumentReadLimits): string[] {
  const xml = archive.readEntryText("xl/sharedStrings.xml");
  if (xml === undefined) return [];
  const nodes = parseSafeXml(xml, limits);
  const sstNode = findChildByLocal(nodes, "sst");
  const sstTag = sstNode ? tagNameOf(sstNode) : undefined;
  if (!sstNode || !sstTag) return [];

  const strings: string[] = [];
  for (const si of findChildrenByLocal(childrenOf(sstNode, sstTag), "si")) {
    const siTag = tagNameOf(si);
    if (!siTag) continue;
    strings.push(sanitizePlainText(collectRichText(childrenOf(si, siTag))));
  }
  return strings;
}

function collectRichText(nodes: readonly OrderedXmlNode[]): string {
  let text = "";
  for (const node of nodes) {
    const tag = tagNameOf(node);
    if (!tag) continue;
    const local = localNameOf(tag);
    // Skip phonetic reading annotations.
    if (local === "rPh" || local === "phoneticPr") continue;
    const children = childrenOf(node, tag);
    if (local === "t") {
      text += directTextOf(children);
    } else if (children.length > 0) {
      text += collectRichText(children);
    }
  }
  return text;
}

interface SheetDescriptor {
  readonly sheetName: string;
  readonly path: string;
}

function readRelationshipMap(
  archive: SafeZipArchive,
  relsPath: string,
  baseDir: string,
  limits: DocumentReadLimits,
  securityNotes: Set<DocumentSecurityNote>,
): Map<string, string> {
  const map = new Map<string, string>();
  const xml = archive.readEntryText(relsPath);
  if (xml === undefined) return map;
  const nodes = parseSafeXml(xml, limits);
  const relsNode = findChildByLocal(nodes, "Relationships");
  const relsTag = relsNode ? tagNameOf(relsNode) : undefined;
  if (!relsNode || !relsTag) return map;
  for (const rel of findChildrenByLocal(childrenOf(relsNode, relsTag), "Relationship")) {
    const attrs = attrsOf(rel);
    if (attrLocal(attrs, "TargetMode")?.toLowerCase() === "external") {
      securityNotes.add("external_relationships_ignored");
      continue;
    }
    const id = attrLocal(attrs, "Id");
    const target = attrLocal(attrs, "Target");
    if (id && target) {
      map.set(id, resolveZipTargetPath(baseDir, target));
    }
  }
  return map;
}

function resolveSheets(
  archive: SafeZipArchive,
  limits: DocumentReadLimits,
  securityNotes: Set<DocumentSecurityNote>,
): SheetDescriptor[] {
  const wbXml = archive.readEntryText("xl/workbook.xml");
  if (wbXml === undefined) {
    throw new DocumentReadError("invalid_input", "corrupt_archive", "XLSX workbook.xml eksik.");
  }
  const nodes = parseSafeXml(wbXml, limits);
  const wbNode = findChildByLocal(nodes, "workbook");
  const wbTag = wbNode ? tagNameOf(wbNode) : undefined;
  if (!wbNode || !wbTag) {
    throw new DocumentReadError("invalid_input", "corrupt_xml", "XLSX workbook yapısı geçersiz.");
  }
  const sheetsNode = findChildByLocal(childrenOf(wbNode, wbTag), "sheets");
  const sheetsTag = sheetsNode ? tagNameOf(sheetsNode) : undefined;
  if (!sheetsNode || !sheetsTag) {
    throw new DocumentReadError("invalid_input", "corrupt_xml", "XLSX çalışma sayfası listesi bulunamadı.");
  }

  const rels = readRelationshipMap(archive, "xl/_rels/workbook.xml.rels", "xl", limits, securityNotes);
  const descriptors: SheetDescriptor[] = [];

  for (const sheetNode of findChildrenByLocal(childrenOf(sheetsNode, sheetsTag), "sheet")) {
    const attrs = attrsOf(sheetNode);
    const sheetName = sanitizePlainText(attrLocal(attrs, "name") ?? "").trim();
    const relId = attrLocal(attrs, "id");
    if (sheetName.length === 0 || !relId) continue;
    const sheetPath = rels.get(relId);
    if (sheetPath === undefined || !archive.hasEntry(sheetPath)) continue;
    descriptors.push({ sheetName, path: sheetPath });
    if (descriptors.length > limits.maxSheets) {
      throw new DocumentReadError("file_too_large", "limit_exceeded", "XLSX çalışma sayfası sayısı izin verilen sınırı aşıyor.");
    }
  }

  if (descriptors.length === 0) {
    throw new DocumentReadError("invalid_input", "corrupt_archive", "XLSX içinde okunabilir çalışma sayfası yok.");
  }
  return descriptors;
}

function decodeCellValue(
  cellType: string | undefined,
  cellChildren: readonly OrderedXmlNode[],
  sharedStrings: readonly string[],
): string | undefined {
  if (cellType === "inlineStr") {
    const isNode = findChildByLocal(cellChildren, "is");
    const isTag = isNode ? tagNameOf(isNode) : undefined;
    if (!isNode || !isTag) return undefined;
    return sanitizePlainText(collectRichText(childrenOf(isNode, isTag)));
  }

  const vNode = findChildByLocal(cellChildren, "v");
  const vTag = vNode ? tagNameOf(vNode) : undefined;
  if (!vNode || !vTag) return undefined;
  const raw = directTextOf(childrenOf(vNode, vTag));
  if (raw.length === 0) return undefined;

  if (cellType === "s") {
    const idx = Number(raw);
    if (!Number.isInteger(idx) || idx < 0 || idx >= sharedStrings.length) {
      throw new DocumentReadError("invalid_input", "corrupt_xml", "XLSX paylaşılan metin dizini geçersiz.");
    }
    return sharedStrings[idx];
  }
  if (cellType === "b") return raw === "1" ? "TRUE" : "FALSE";
  return sanitizePlainText(raw);
}

export function readXlsx(
  bytes: Uint8Array,
  document: DocumentReference,
  limitOverrides?: Partial<DocumentReadLimits>,
): DocumentReadResult {
  const limits = resolveLimits(limitOverrides);
  const archive = inspectSafeZip(bytes, limits);
  const securityNotes = new Set<DocumentSecurityNote>(archive.securityNotes);

  // Check root relationships for external references without following them.
  readRelationshipMap(archive, "_rels/.rels", "", limits, securityNotes);
  checkXlsxContentTypes(archive, limits);
  const sharedStrings = collectSharedStrings(archive, limits);
  const sheetDescriptors = resolveSheets(archive, limits, securityNotes);

  const sheets: XlsxPreviewSheet[] = [];
  const segments: Extract<TextExtractionResult, { status: "success" }>["segments"] = [];
  const textParts: string[] = [];
  const uncertainCells: UncertainCellInfo[] = [];
  let totalCells = 0;

  for (const descriptor of sheetDescriptors) {
    const slashIdx = descriptor.path.lastIndexOf("/");
    const baseDir = slashIdx === -1 ? "" : descriptor.path.slice(0, slashIdx);
    const fileName = slashIdx === -1 ? descriptor.path : descriptor.path.slice(slashIdx + 1);
    readRelationshipMap(archive, `${baseDir ? `${baseDir}/` : ""}_rels/${fileName}.rels`, baseDir, limits, securityNotes);

    const sheetXml = archive.readEntryText(descriptor.path);
    if (sheetXml === undefined) {
      throw new DocumentReadError("invalid_input", "corrupt_archive", "XLSX sayfa XML dosyası okunamadı.");
    }
    const nodes = parseSafeXml(sheetXml, limits);
    const wsNode = findChildByLocal(nodes, "worksheet");
    const wsTag = wsNode ? tagNameOf(wsNode) : undefined;
    const sheetDataNode = wsNode && wsTag ? findChildByLocal(childrenOf(wsNode, wsTag), "sheetData") : undefined;
    const sheetDataTag = sheetDataNode ? tagNameOf(sheetDataNode) : undefined;
    if (!sheetDataNode || !sheetDataTag) {
      throw new DocumentReadError("invalid_input", "corrupt_xml", "XLSX sheetData öğesi bulunamadı.");
    }

    const rows: XlsxPreviewRow[] = [];
    let sheetCellCount = 0;
    let fallbackRow = 0;

    for (const rowNode of findChildrenByLocal(childrenOf(sheetDataNode, sheetDataTag), "row")) {
      const rowTag = tagNameOf(rowNode);
      if (!rowTag) continue;
      fallbackRow += 1;
      const rowAttr = Number(attrLocal(attrsOf(rowNode), "r"));
      const rowNumber = Number.isInteger(rowAttr) && rowAttr > 0 ? rowAttr : fallbackRow;
      fallbackRow = rowNumber;

      const cells: XlsxPreviewCell[] = [];
      let fallbackCol = 0;

      for (const cellNode of findChildrenByLocal(childrenOf(rowNode, rowTag), "c")) {
        const cellTag = tagNameOf(cellNode);
        if (!cellTag) continue;
        fallbackCol += 1;
        sheetCellCount += 1;
        totalCells += 1;
        if (sheetCellCount > limits.maxCellsPerSheet || totalCells > limits.maxTotalCells) {
          throw new DocumentReadError("file_too_large", "limit_exceeded", "XLSX hücre sayısı izin verilen sınırı aşıyor.");
        }

        const cellAttrs = attrsOf(cellNode);
        const rawRef = attrLocal(cellAttrs, "r");
        const refMatch = rawRef ? CELL_REF_REGEX.exec(rawRef.toUpperCase()) : null;
        const column = refMatch?.[1] ?? columnIndexToName(fallbackCol);
        const cellRow = refMatch?.[2] ? Number(refMatch[2]) : rowNumber;
        const address = `${column}${cellRow}`;
        const cellType = attrLocal(cellAttrs, "t");
        const cellChildren = childrenOf(cellNode, cellTag);
        const hasFormula = findChildByLocal(cellChildren, "f") !== undefined;
        const location = { kind: "xlsx_cell" as const, sheetName: descriptor.sheetName, range: address };

        let text = "";
        let valueStatus: XlsxCellValueStatus;
        if (hasFormula) {
          securityNotes.add("formula_not_executed");
          const cached = cellType === "e" ? undefined : decodeCellValue(cellType, cellChildren, sharedStrings);
          if (cached === undefined) {
            valueStatus = "formula_missing_value";
            uncertainCells.push({
              location,
              reason: "Formül hücresinde kayıtlı son değer yok; formül çalıştırılmadı.",
            });
          } else {
            valueStatus = "formula_cached";
            text = cached;
          }
        } else {
          const decoded = decodeCellValue(cellType, cellChildren, sharedStrings);
          if (decoded === undefined || decoded.length === 0) {
            valueStatus = "empty";
          } else {
            valueStatus = "present";
            text = decoded;
          }
        }

        cells.push({
          address,
          column,
          row: cellRow,
          text,
          valueStatus,
          formulaIgnored: hasFormula,
          location,
        });
        segments.push({ text, location });
        if (text.trim().length > 0) textParts.push(text);
      }

      rows.push({ rowIndex: rowNumber, cells });
    }

    sheets.push({ sheetName: descriptor.sheetName, rows });
  }

  const extraction: TextExtractionResult = uncertainCells.length > 0
    ? {
        status: "uncertain",
        document,
        method: "xlsx_values",
        explanation: `${uncertainCells.length} formül hücresinde kayıtlı son değer bulunamadı; formüller çalıştırılmadı.`,
        alternatives: [],
      }
    : {
        status: "success",
        document,
        method: "xlsx_values",
        text: textParts.join("\n"),
        segments,
      };

  return {
    document,
    extraction,
    preview: {
      kind: "xlsx",
      sheets,
    },
    needsOcr: false,
    uncertainCells,
    securityNotes: [...securityNotes],
  };
}
