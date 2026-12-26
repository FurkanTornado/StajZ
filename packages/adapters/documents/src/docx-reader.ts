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
  type DocxHeaderBlock,
  type DocxHeaderTableRow,
  type DocxPreviewBlock,
  type DocxTablePreviewRow,
} from "./types.js";

const MACRO_CONTENT_TYPE_PATTERN = /(?:macroenabled|vba|activex|macrosheet)/i;
const COMPUTED_PAGE_FIELD_PATTERN = /\b(?:PAGE|NUMPAGES|SECTIONPAGES)\b/i;

interface ZipRelationship {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
}

interface InlineFieldFrame {
  instr: string;
  inResult: boolean;
}

interface InlineExtractionState {
  readonly fieldStack: InlineFieldFrame[];
  hasComputedValue: boolean;
}

interface ExtractedTextResult {
  readonly text: string;
  readonly hasComputedValue: boolean;
}

interface DocxCounters {
  paragraphCount: number;
  tableCount: number;
  totalTableCells: number;
}

function checkDocxContentTypes(archive: SafeZipArchive, limits: DocumentReadLimits): void {
  const xml = archive.readEntryText("[Content_Types].xml");
  if (xml === undefined) {
    throw new DocumentReadError("invalid_input", "corrupt_archive", "DOCX [Content_Types].xml eksik.");
  }
  const nodes = parseSafeXml(xml, limits);
  const typesNode = findChildByLocal(nodes, "Types");
  if (typesNode === undefined) {
    throw new DocumentReadError("invalid_input", "corrupt_xml", "DOCX içerik türü tanımı geçersiz.");
  }
  const typesTag = tagNameOf(typesNode);
  if (typesTag === undefined) {
    throw new DocumentReadError("invalid_input", "corrupt_xml", "DOCX içerik türü kökü geçersiz.");
  }
  let hasWordMain = false;
  for (const child of childrenOf(typesNode, typesTag)) {
    const childTag = tagNameOf(child);
    if (childTag === undefined) continue;
    const local = localNameOf(childTag);
    if (local !== "Override" && local !== "Default") continue;
    const contentType = attrLocal(attrsOf(child), "ContentType") ?? "";
    if (MACRO_CONTENT_TYPE_PATTERN.test(contentType)) {
      throw new DocumentReadError("unsupported_file", "macro_detected", "Makrolu DOCX kabul edilmez.");
    }
    if (contentType.toLowerCase().includes("wordprocessingml.document.main+xml")) {
      hasWordMain = true;
    }
  }
  if (!hasWordMain) {
    throw new DocumentReadError("unsupported_file", "invalid_magic_bytes", "Dosya geçerli bir DOCX belgesi değil.");
  }
}

function resolveMainDocumentPath(
  archive: SafeZipArchive,
  limits: DocumentReadLimits,
  securityNotes: Set<DocumentSecurityNote>,
): string {
  const relsXml = archive.readEntryText("_rels/.rels");
  if (relsXml !== undefined) {
    const nodes = parseSafeXml(relsXml, limits);
    const relsNode = findChildByLocal(nodes, "Relationships");
    const relsTag = relsNode ? tagNameOf(relsNode) : undefined;
    if (relsNode && relsTag) {
      for (const rel of findChildrenByLocal(childrenOf(relsNode, relsTag), "Relationship")) {
        const attrs = attrsOf(rel);
        const targetMode = attrLocal(attrs, "TargetMode");
        if (targetMode?.toLowerCase() === "external") {
          securityNotes.add("external_relationships_ignored");
          continue;
        }
        const relType = attrLocal(attrs, "Type") ?? "";
        const target = attrLocal(attrs, "Target");
        if (target && relType.endsWith("/officeDocument")) {
          const resolved = resolveZipTargetPath("", target);
          if (archive.hasEntry(resolved)) return resolved;
        }
      }
    }
  }
  if (archive.hasEntry("word/document.xml")) return "word/document.xml";
  throw new DocumentReadError("invalid_input", "corrupt_archive", "DOCX ana belge içeriği bulunamadı.");
}

function parseRelationships(
  archive: SafeZipArchive,
  relsPath: string,
  limits: DocumentReadLimits,
  securityNotes: Set<DocumentSecurityNote>,
): Map<string, ZipRelationship> {
  const map = new Map<string, ZipRelationship>();
  const relsXml = archive.readEntryText(relsPath);
  if (relsXml === undefined) return map;
  const nodes = parseSafeXml(relsXml, limits);
  const relsNode = findChildByLocal(nodes, "Relationships");
  const relsTag = relsNode ? tagNameOf(relsNode) : undefined;
  if (!relsNode || !relsTag) return map;
  for (const rel of findChildrenByLocal(childrenOf(relsNode, relsTag), "Relationship")) {
    const attrs = attrsOf(rel);
    const external = attrLocal(attrs, "TargetMode")?.toLowerCase() === "external";
    if (external) {
      securityNotes.add("external_relationships_ignored");
    }
    const id = attrLocal(attrs, "Id");
    const type = attrLocal(attrs, "Type") ?? "";
    const target = attrLocal(attrs, "Target") ?? "";
    if (id !== undefined && target.length > 0) {
      map.set(id, { id, type, target, external });
    }
  }
  return map;
}

function splitZipPath(path: string): { readonly baseDir: string; readonly fileName: string } {
  const slashIdx = path.lastIndexOf("/");
  return {
    baseDir: slashIdx === -1 ? "" : path.slice(0, slashIdx),
    fileName: slashIdx === -1 ? path : path.slice(slashIdx + 1),
  };
}

function collectHeaderReferenceIds(bodyNode: OrderedXmlNode, bodyTag: string): string[] {
  const ids: string[] = [];
  const pushFromSectPr = (sectPrNode: OrderedXmlNode, sectPrTag: string): void => {
    for (const refNode of findChildrenByLocal(childrenOf(sectPrNode, sectPrTag), "headerReference")) {
      const id = attrLocal(attrsOf(refNode), "id");
      if (id !== undefined && id.length > 0 && !ids.includes(id)) {
        ids.push(id);
      }
    }
  };

  for (const child of childrenOf(bodyNode, bodyTag)) {
    const tag = tagNameOf(child);
    if (tag === undefined) continue;
    const local = localNameOf(tag);
    if (local === "sectPr") {
      pushFromSectPr(child, tag);
    } else if (local === "p") {
      const pPr = findChildByLocal(childrenOf(child, tag), "pPr");
      const pPrTag = pPr ? tagNameOf(pPr) : undefined;
      if (!pPr || !pPrTag) continue;
      const sectPr = findChildByLocal(childrenOf(pPr, pPrTag), "sectPr");
      const sectPrTag = sectPr ? tagNameOf(sectPr) : undefined;
      if (sectPr && sectPrTag) pushFromSectPr(sectPr, sectPrTag);
    }
  }
  return ids;
}

function extractInlineTextWithMeta(
  nodes: readonly OrderedXmlNode[],
  state: InlineExtractionState,
): string {
  let text = "";
  for (const node of nodes) {
    const tag = tagNameOf(node);
    if (tag === undefined) continue;
    const local = localNameOf(tag);
    // Skip deleted content.
    if (local === "del" || local === "delText") continue;
    const children = childrenOf(node, tag);
    if (local === "fldChar") {
      const fldCharType = attrLocal(attrsOf(node), "fldCharType");
      if (fldCharType === "begin") {
        state.fieldStack.push({ instr: "", inResult: false });
      } else if (fldCharType === "separate") {
        const current = state.fieldStack.at(-1);
        if (current !== undefined) current.inResult = true;
      } else if (fldCharType === "end") {
        state.fieldStack.pop();
      }
      continue;
    }
    if (local === "instrText") {
      const current = state.fieldStack.at(-1);
      if (current !== undefined && !current.inResult) {
        current.instr += directTextOf(children);
      }
      continue;
    }
    if (local === "fldSimple") {
      const instr = attrLocal(attrsOf(node), "instr") ?? "";
      const isComputed = COMPUTED_PAGE_FIELD_PATTERN.test(instr);
      state.fieldStack.push({ instr, inResult: true });
      const inner = extractInlineTextWithMeta(children, state);
      state.fieldStack.pop();
      if (isComputed && inner.trim().length > 0) {
        state.hasComputedValue = true;
      }
      text += inner;
      continue;
    }
    if (local === "t") {
      const chunk = directTextOf(children);
      if (
        chunk.trim().length > 0 &&
        state.fieldStack.some((frame) => frame.inResult && COMPUTED_PAGE_FIELD_PATTERN.test(frame.instr))
      ) {
        state.hasComputedValue = true;
      }
      text += chunk;
    } else if (local === "tab") {
      text += "\t";
    } else if (local === "br" || local === "cr") {
      text += "\n";
    } else if (children.length > 0) {
      text += extractInlineTextWithMeta(children, state);
    }
  }
  return text;
}

function extractParagraphText(nodes: readonly OrderedXmlNode[]): ExtractedTextResult {
  const state: InlineExtractionState = { fieldStack: [], hasComputedValue: false };
  const text = sanitizePlainText(extractInlineTextWithMeta(nodes, state));
  return { text, hasComputedValue: state.hasComputedValue };
}

function extractCellText(tcNode: OrderedXmlNode, tcTag: string): ExtractedTextResult {
  const parts: string[] = [];
  let hasComputedValue = false;
  for (const child of childrenOf(tcNode, tcTag)) {
    const tag = tagNameOf(child);
    if (tag === undefined) continue;
    const local = localNameOf(tag);
    if (local === "p") {
      const extracted = extractParagraphText(childrenOf(child, tag));
      parts.push(extracted.text);
      if (extracted.hasComputedValue) hasComputedValue = true;
    } else if (local === "tbl") {
      for (const row of findChildrenByLocal(childrenOf(child, tag), "tr")) {
        const rowTag = tagNameOf(row);
        if (!rowTag) continue;
        const rowTexts: string[] = [];
        for (const cell of findChildrenByLocal(childrenOf(row, rowTag), "tc")) {
          const cellTag = tagNameOf(cell);
          if (!cellTag) continue;
          const extracted = extractCellText(cell, cellTag);
          rowTexts.push(extracted.text);
          if (extracted.hasComputedValue) hasComputedValue = true;
        }
        parts.push(rowTexts.join(" | "));
      }
    }
  }
  return { text: parts.join("\n"), hasComputedValue };
}

function readDocxHeaders(
  archive: SafeZipArchive,
  baseDir: string,
  rels: ReadonlyMap<string, ZipRelationship>,
  headerRefIds: readonly string[],
  limits: DocumentReadLimits,
  securityNotes: Set<DocumentSecurityNote>,
  counters: DocxCounters,
  segments: Extract<TextExtractionResult, { status: "success" }>["segments"],
  textParts: string[],
): DocxHeaderBlock[] {
  const seenPaths = new Set<string>();
  const headerBlocks: DocxHeaderBlock[] = [];
  const docLocation = { kind: "document" as const };

  for (const refId of headerRefIds) {
    const rel = rels.get(refId);
    if (rel === undefined || rel.external || !rel.type.endsWith("/header")) continue;
    const headerPath = resolveZipTargetPath(baseDir, rel.target);
    if (seenPaths.has(headerPath) || !archive.hasEntry(headerPath)) continue;
    seenPaths.add(headerPath);

    const { baseDir: headerDir, fileName: headerFile } = splitZipPath(headerPath);
    parseRelationships(archive, `${headerDir ? `${headerDir}/` : ""}_rels/${headerFile}.rels`, limits, securityNotes);

    const headerXml = archive.readEntryText(headerPath);
    if (headerXml === undefined) continue;
    const nodes = parseSafeXml(headerXml, limits);
    const hdrNode = findChildByLocal(nodes, "hdr");
    const hdrTag = hdrNode ? tagNameOf(hdrNode) : undefined;
    if (!hdrNode || !hdrTag) {
      throw new DocumentReadError("invalid_input", "corrupt_xml", "DOCX üst bilgi (hdr) kökü geçersiz.");
    }

    for (const child of childrenOf(hdrNode, hdrTag)) {
      const tag = tagNameOf(child);
      if (tag === undefined) continue;
      const local = localNameOf(tag);
      if (local === "p") {
        if (counters.paragraphCount >= limits.maxParagraphs) {
          throw new DocumentReadError("file_too_large", "limit_exceeded", "DOCX paragraf sayısı izin verilen sınırı aşıyor.");
        }
        counters.paragraphCount += 1;
        const extracted = extractParagraphText(childrenOf(child, tag));
        if (extracted.text.trim().length === 0) continue;
        headerBlocks.push({
          kind: "paragraph",
          text: extracted.text,
          location: docLocation,
          ...(extracted.hasComputedValue ? { hasComputedValue: true } : {}),
        });
        segments.push({ text: extracted.text, location: docLocation });
        textParts.push(extracted.text);
      } else if (local === "tbl") {
        if (counters.tableCount >= limits.maxTables) {
          throw new DocumentReadError("file_too_large", "limit_exceeded", "DOCX tablo sayısı izin verilen sınırı aşıyor.");
        }
        counters.tableCount += 1;
        const rows: DocxHeaderTableRow[] = [];
        let rowIndex = 0;
        let hasAnyText = false;
        for (const rowNode of findChildrenByLocal(childrenOf(child, tag), "tr")) {
          const rowTag = tagNameOf(rowNode);
          if (!rowTag) continue;
          const cells: DocxHeaderTableRow["cells"][number][] = [];
          let cellIndex = 0;
          for (const cellNode of findChildrenByLocal(childrenOf(rowNode, rowTag), "tc")) {
            const cellTag = tagNameOf(cellNode);
            if (!cellTag) continue;
            counters.totalTableCells += 1;
            if (counters.totalTableCells > limits.maxTableCells) {
              throw new DocumentReadError("file_too_large", "limit_exceeded", "DOCX tablo hücre sayısı izin verilen sınırı aşıyor.");
            }
            const extracted = extractCellText(cellNode, cellTag);
            cells.push({
              cellIndex,
              text: extracted.text,
              location: docLocation,
              ...(extracted.hasComputedValue ? { hasComputedValue: true } : {}),
            });
            if (extracted.text.trim().length > 0) {
              hasAnyText = true;
              segments.push({ text: extracted.text, location: docLocation });
              textParts.push(extracted.text);
            }
            cellIndex += 1;
          }
          rows.push({ rowIndex, cells });
          rowIndex += 1;
        }
        if (hasAnyText) {
          headerBlocks.push({ kind: "table", rows });
        }
      }
    }
  }

  return headerBlocks;
}

export function readDocx(
  bytes: Uint8Array,
  document: DocumentReference,
  limitOverrides?: Partial<DocumentReadLimits>,
): DocumentReadResult {
  const limits = resolveLimits(limitOverrides);
  const archive = inspectSafeZip(bytes, limits);
  const securityNotes = new Set<DocumentSecurityNote>(archive.securityNotes);

  checkDocxContentTypes(archive, limits);
  const mainPath = resolveMainDocumentPath(archive, limits, securityNotes);
  const { baseDir, fileName } = splitZipPath(mainPath);
  const docRels = parseRelationships(archive, `${baseDir ? `${baseDir}/` : ""}_rels/${fileName}.rels`, limits, securityNotes);

  const mainXml = archive.readEntryText(mainPath);
  if (mainXml === undefined) {
    throw new DocumentReadError("invalid_input", "corrupt_archive", "DOCX ana XML dosyası okunamadı.");
  }
  const nodes = parseSafeXml(mainXml, limits);
  const docNode = findChildByLocal(nodes, "document");
  const docTag = docNode ? tagNameOf(docNode) : undefined;
  const bodyNode = docNode && docTag ? findChildByLocal(childrenOf(docNode, docTag), "body") : undefined;
  const bodyTag = bodyNode ? tagNameOf(bodyNode) : undefined;
  if (!bodyNode || !bodyTag) {
    throw new DocumentReadError("invalid_input", "corrupt_xml", "DOCX gövde (body) öğesi bulunamadı.");
  }

  const blocks: DocxPreviewBlock[] = [];
  const segments: Extract<TextExtractionResult, { status: "success" }>["segments"] = [];
  const textParts: string[] = [];
  const counters: DocxCounters = {
    paragraphCount: 0,
    tableCount: 0,
    totalTableCells: 0,
  };

  const headerRefIds = collectHeaderReferenceIds(bodyNode, bodyTag);
  const headers = readDocxHeaders(
    archive,
    baseDir,
    docRels,
    headerRefIds,
    limits,
    securityNotes,
    counters,
    segments,
    textParts,
  );

  let paragraphIndex = 0;
  let tableIndex = 0;

  for (const child of childrenOf(bodyNode, bodyTag)) {
    const tag = tagNameOf(child);
    if (tag === undefined) continue;
    const local = localNameOf(tag);

    if (local === "p") {
      if (counters.paragraphCount >= limits.maxParagraphs) {
        throw new DocumentReadError("file_too_large", "limit_exceeded", "DOCX paragraf sayısı izin verilen sınırı aşıyor.");
      }
      counters.paragraphCount += 1;
      const extracted = extractParagraphText(childrenOf(child, tag));
      const location = { kind: "docx_paragraph" as const, paragraphIndex };
      blocks.push({
        kind: "paragraph",
        paragraphIndex,
        text: extracted.text,
        location,
        ...(extracted.hasComputedValue ? { hasComputedValue: true } : {}),
      });
      segments.push({ text: extracted.text, location });
      if (extracted.text.trim().length > 0) textParts.push(extracted.text);
      paragraphIndex += 1;
    } else if (local === "tbl") {
      if (counters.tableCount >= limits.maxTables) {
        throw new DocumentReadError("file_too_large", "limit_exceeded", "DOCX tablo sayısı izin verilen sınırı aşıyor.");
      }
      counters.tableCount += 1;
      const rows: DocxTablePreviewRow[] = [];
      let rowIndex = 0;
      for (const rowNode of findChildrenByLocal(childrenOf(child, tag), "tr")) {
        const rowTag = tagNameOf(rowNode);
        if (!rowTag) continue;
        const cells: DocxTablePreviewRow["cells"][number][] = [];
        let cellIndex = 0;
        for (const cellNode of findChildrenByLocal(childrenOf(rowNode, rowTag), "tc")) {
          const cellTag = tagNameOf(cellNode);
          if (!cellTag) continue;
          counters.totalTableCells += 1;
          if (counters.totalTableCells > limits.maxTableCells) {
            throw new DocumentReadError("file_too_large", "limit_exceeded", "DOCX tablo hücre sayısı izin verilen sınırı aşıyor.");
          }
          const extracted = extractCellText(cellNode, cellTag);
          const location = { kind: "docx_table_cell" as const, tableIndex, rowIndex, cellIndex };
          cells.push({
            cellIndex,
            text: extracted.text,
            location,
            ...(extracted.hasComputedValue ? { hasComputedValue: true } : {}),
          });
          segments.push({ text: extracted.text, location });
          if (extracted.text.trim().length > 0) textParts.push(extracted.text);
          cellIndex += 1;
        }
        rows.push({ rowIndex, cells });
        rowIndex += 1;
      }
      blocks.push({ kind: "table", tableIndex, rows });
      tableIndex += 1;
    }
  }

  return {
    document,
    extraction: {
      status: "success",
      document,
      method: "docx_text",
      text: textParts.join("\n"),
      segments,
    },
    preview: {
      kind: "docx",
      blocks,
      ...(headers.length > 0 ? { headers } : {}),
    },
    needsOcr: false,
    uncertainCells: [],
    securityNotes: [...securityNotes],
  };
}
