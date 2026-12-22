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
  type DocxPreviewBlock,
  type DocxTablePreviewRow,
} from "./types.js";

const MACRO_CONTENT_TYPE_PATTERN = /(?:macroenabled|vba|activex|macrosheet)/i;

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

function scanRelsForExternal(
  archive: SafeZipArchive,
  relsPath: string,
  limits: DocumentReadLimits,
  securityNotes: Set<DocumentSecurityNote>,
): void {
  const relsXml = archive.readEntryText(relsPath);
  if (relsXml === undefined) return;
  const nodes = parseSafeXml(relsXml, limits);
  const relsNode = findChildByLocal(nodes, "Relationships");
  const relsTag = relsNode ? tagNameOf(relsNode) : undefined;
  if (!relsNode || !relsTag) return;
  for (const rel of findChildrenByLocal(childrenOf(relsNode, relsTag), "Relationship")) {
    const attrs = attrsOf(rel);
    if (attrLocal(attrs, "TargetMode")?.toLowerCase() === "external") {
      securityNotes.add("external_relationships_ignored");
    }
  }
}

function extractInlineText(nodes: readonly OrderedXmlNode[]): string {
  let text = "";
  for (const node of nodes) {
    const tag = tagNameOf(node);
    if (tag === undefined) continue;
    const local = localNameOf(tag);
    // Skip deleted content and hidden field instruction codes.
    if (local === "del" || local === "instrText" || local === "delText") continue;
    const children = childrenOf(node, tag);
    if (local === "t") {
      text += directTextOf(children);
    } else if (local === "tab") {
      text += "\t";
    } else if (local === "br" || local === "cr") {
      text += "\n";
    } else if (children.length > 0) {
      text += extractInlineText(children);
    }
  }
  return text;
}

function extractCellText(tcNode: OrderedXmlNode, tcTag: string): string {
  const parts: string[] = [];
  for (const child of childrenOf(tcNode, tcTag)) {
    const tag = tagNameOf(child);
    if (tag === undefined) continue;
    const local = localNameOf(tag);
    if (local === "p") {
      parts.push(sanitizePlainText(extractInlineText(childrenOf(child, tag))));
    } else if (local === "tbl") {
      for (const row of findChildrenByLocal(childrenOf(child, tag), "tr")) {
        const rowTag = tagNameOf(row);
        if (!rowTag) continue;
        const rowTexts: string[] = [];
        for (const cell of findChildrenByLocal(childrenOf(row, rowTag), "tc")) {
          const cellTag = tagNameOf(cell);
          if (!cellTag) continue;
          rowTexts.push(extractCellText(cell, cellTag));
        }
        parts.push(rowTexts.join(" | "));
      }
    }
  }
  return parts.join("\n");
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
  const slashIdx = mainPath.lastIndexOf("/");
  const baseDir = slashIdx === -1 ? "" : mainPath.slice(0, slashIdx);
  const fileName = slashIdx === -1 ? mainPath : mainPath.slice(slashIdx + 1);
  scanRelsForExternal(archive, `${baseDir ? `${baseDir}/` : ""}_rels/${fileName}.rels`, limits, securityNotes);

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

  let paragraphIndex = 0;
  let tableIndex = 0;
  let totalTableCells = 0;

  for (const child of childrenOf(bodyNode, bodyTag)) {
    const tag = tagNameOf(child);
    if (tag === undefined) continue;
    const local = localNameOf(tag);

    if (local === "p") {
      if (paragraphIndex >= limits.maxParagraphs) {
        throw new DocumentReadError("file_too_large", "limit_exceeded", "DOCX paragraf sayısı izin verilen sınırı aşıyor.");
      }
      const text = sanitizePlainText(extractInlineText(childrenOf(child, tag)));
      const location = { kind: "docx_paragraph" as const, paragraphIndex };
      blocks.push({ kind: "paragraph", paragraphIndex, text, location });
      segments.push({ text, location });
      if (text.trim().length > 0) textParts.push(text);
      paragraphIndex += 1;
    } else if (local === "tbl") {
      if (tableIndex >= limits.maxTables) {
        throw new DocumentReadError("file_too_large", "limit_exceeded", "DOCX tablo sayısı izin verilen sınırı aşıyor.");
      }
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
          totalTableCells += 1;
          if (totalTableCells > limits.maxTableCells) {
            throw new DocumentReadError("file_too_large", "limit_exceeded", "DOCX tablo hücre sayısı izin verilen sınırı aşıyor.");
          }
          const text = extractCellText(cellNode, cellTag);
          const location = { kind: "docx_table_cell" as const, tableIndex, rowIndex, cellIndex };
          cells.push({ cellIndex, text, location });
          segments.push({ text, location });
          if (text.trim().length > 0) textParts.push(text);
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
    },
    needsOcr: false,
    uncertainCells: [],
    securityNotes: [...securityNotes],
  };
}
