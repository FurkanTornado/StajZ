import { XMLParser, XMLValidator } from "fast-xml-parser";
import { decodeBasicXmlEntities } from "./sanitize-text.js";
import { DocumentReadError, type DocumentReadLimits } from "./types.js";

export type OrderedXmlNode = Record<string, unknown>;

const DTD_OR_ENTITY_REGEX = /<!\s*(?:DOCTYPE|ENTITY)\b/i;

const xmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: false,
});

function assertXmlDepth(nodes: readonly OrderedXmlNode[], depth: number, maxDepth: number): void {
  if (depth > maxDepth) {
    throw new DocumentReadError("file_too_large", "limit_exceeded", "XML iç içe derinliği izin verilen sınırı aşıyor.");
  }
  for (const node of nodes) {
    for (const key of Object.keys(node)) {
      if (key === ":@" || key === "#text") continue;
      const value = node[key];
      if (Array.isArray(value)) {
        assertXmlDepth(value as OrderedXmlNode[], depth + 1, maxDepth);
      }
    }
  }
}

export function parseSafeXml(xml: string, limits: DocumentReadLimits): OrderedXmlNode[] {
  if (xml.includes("\0")) {
    throw new DocumentReadError("invalid_input", "corrupt_xml", "XML içinde geçersiz karakter var.");
  }
  if (DTD_OR_ENTITY_REGEX.test(xml)) {
    throw new DocumentReadError("unsupported_file", "xxe_detected", "DTD/ENTITY tanımlı XML kabul edilmez.");
  }
  const validation = XMLValidator.validate(xml, { allowBooleanAttributes: false });
  if (validation !== true) {
    throw new DocumentReadError("invalid_input", "corrupt_xml", "XML yapısı bozuk.");
  }
  let parsed: unknown;
  try {
    parsed = xmlParser.parse(xml);
  } catch {
    throw new DocumentReadError("invalid_input", "corrupt_xml", "XML ayrıştırılamadı.");
  }
  if (!Array.isArray(parsed)) {
    throw new DocumentReadError("invalid_input", "corrupt_xml", "XML kök yapısı geçersiz.");
  }
  const nodes = parsed as OrderedXmlNode[];
  assertXmlDepth(nodes, 0, limits.maxXmlDepth);
  return nodes;
}

export function tagNameOf(node: OrderedXmlNode): string | undefined {
  for (const key of Object.keys(node)) {
    if (key !== ":@") return key;
  }
  return undefined;
}

export function localNameOf(tagName: string): string {
  const colon = tagName.indexOf(":");
  return colon === -1 ? tagName : tagName.slice(colon + 1);
}

export function childrenOf(node: OrderedXmlNode, tagName: string): OrderedXmlNode[] {
  const value = node[tagName];
  return Array.isArray(value) ? (value as OrderedXmlNode[]) : [];
}

export function attrsOf(node: OrderedXmlNode): Record<string, string> {
  const raw = node[":@"];
  if (raw === null || typeof raw !== "object") return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = key.startsWith("@_") ? key.slice(2) : key;
    if (typeof value === "string") {
      result[cleanKey] = decodeBasicXmlEntities(value);
    }
  }
  return result;
}

export function attrLocal(attrs: Record<string, string>, localName: string): string | undefined {
  if (Object.hasOwn(attrs, localName)) return attrs[localName];
  for (const [key, value] of Object.entries(attrs)) {
    if (localNameOf(key) === localName) return value;
  }
  return undefined;
}

export function findChildByLocal(nodes: readonly OrderedXmlNode[], targetLocal: string): OrderedXmlNode | undefined {
  for (const node of nodes) {
    const tag = tagNameOf(node);
    if (tag !== undefined && localNameOf(tag) === targetLocal) return node;
  }
  return undefined;
}

export function findChildrenByLocal(nodes: readonly OrderedXmlNode[], targetLocal: string): OrderedXmlNode[] {
  const matches: OrderedXmlNode[] = [];
  for (const node of nodes) {
    const tag = tagNameOf(node);
    if (tag !== undefined && localNameOf(tag) === targetLocal) matches.push(node);
  }
  return matches;
}

export function directTextOf(nodes: readonly OrderedXmlNode[]): string {
  let text = "";
  for (const node of nodes) {
    const raw = node["#text"];
    if (typeof raw === "string") {
      text += decodeBasicXmlEntities(raw);
    }
  }
  return text;
}

export function resolveZipTargetPath(baseDir: string, target: string): string {
  const normalizedTarget = target.replace(/\\/g, "/");
  const combined = normalizedTarget.startsWith("/")
    ? normalizedTarget.slice(1)
    : baseDir === ""
      ? normalizedTarget
      : `${baseDir}/${normalizedTarget}`;
  const out: string[] = [];
  for (const segment of combined.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) {
        throw new DocumentReadError("invalid_input", "invalid_path", "İlişki hedefi arşiv dışına çıkıyor.");
      }
      out.pop();
    } else {
      out.push(segment);
    }
  }
  return out.join("/");
}
