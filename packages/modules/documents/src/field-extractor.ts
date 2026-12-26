import type {
  DocxHeaderBlock,
  SafePreviewContent,
  UncertainCellInfo,
} from "@stajz/adapter-documents";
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

interface KeyValueSplit {
  readonly rawLabel: string;
  readonly separator: "=" | ":";
  readonly value: string;
  readonly valueStart: number;
  readonly valueEnd: number;
}

function splitKeyValue(line: string): KeyValueSplit | undefined {
  // Prefer `=` for key=value pairs (avoid splitting URLs or times inside values); fall back to `:`.
  const eqIndex = line.indexOf("=");
  const colonIndex = line.indexOf(":");
  const useEq = eqIndex > 0 && (colonIndex === -1 || eqIndex < colonIndex);
  const sepIndex = useEq ? eqIndex : colonIndex;
  if (sepIndex <= 0) return undefined;

  const afterSep = line.slice(sepIndex + 1);
  const leadingWs = afterSep.length - afterSep.trimStart().length;
  const value = afterSep.trim();
  const valueStart = sepIndex + 1 + leadingWs;
  return {
    rawLabel: line.slice(0, sepIndex),
    separator: useEq ? "=" : ":",
    value,
    valueStart,
    valueEnd: valueStart + value.length,
  };
}

export function parseUntrustedAssignment(line: string): ParsedAssignment | undefined {
  const split = splitKeyValue(line);
  if (split === undefined) return undefined;
  const field = LABEL_TO_FIELD.get(normalizeLabel(split.rawLabel));
  if (field === undefined) return undefined;
  return { field, value: split.value, valueStart: split.valueStart, valueEnd: split.valueEnd };
}

function normalizeReadingValue(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/g, " ");
}

function isBlankValue(value: string | undefined): boolean {
  if (value === undefined) return true;
  return ["", "-", "—", "yok"].includes(value.trim().toLocaleLowerCase("tr-TR"));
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

// ---------------------------------------------------------------------------
// Section-aware EK-1 form label catalog and composite value parsers
// ---------------------------------------------------------------------------

type FormSection =
  | "none"
  | "header"
  | "student"
  | "company"
  | "authority"
  | "student_approval"
  | "commission_approval"
  | "notes";

type ColumnFormSection = "student" | "company" | "authority";

type LabelAction =
  | { readonly kind: "field"; readonly field: ExtractableFieldKey }
  | { readonly kind: "composite_id_nationality" }
  | { readonly kind: "composite_email_phone" }
  | { readonly kind: "ignored" };

const IGNORED_SUBLINE_PATTERNS: readonly RegExp[] = [
  /\(\s*e\s+[iİ]se\s+öğrenc[iİ]\s+kend[iİ]\s+[iİ]mk[aâ]nlarıyla\s+sgk\s+yaptırır\s*\)/giu,
  /\(\s*gün\s*-\s*ay\s*-\s*yıl\s*\)/giu,
];

function stripIgnoredSublines(text: string): string {
  let out = text;
  for (const pattern of IGNORED_SUBLINE_PATTERNS) {
    out = out.replace(pattern, " ");
  }
  return out.replace(/\s+/g, " ").trim();
}

function normalizeFormLabel(raw: string): string {
  const lowered = raw
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("tr-TR");
  return stripIgnoredSublines(lowered)
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, " ")
    .replace(/\s*(?:-\s*)?\(\*\*\)\s*$/u, "")
    .replace(/[:=]+$/u, "")
    .trim();
}

function detectFormSection(raw: string): FormSection | undefined {
  const norm = normalizeFormLabel(raw);
  if (norm.length === 0) return undefined;
  if (norm === "öğrencinin" || norm === "ogrencinin") return "student";
  if (norm === "staj yapılan yerin" || norm === "staj yapilan yerin") return "company";
  if (norm === "işveren veya yetkilinin" || norm === "isveren veya yetkilinin") return "authority";
  if (norm === "öğrencinin onayı" || norm === "ogrencinin onayi") return "student_approval";
  if (
    norm === "bölüm staj komisyon yetkilisi onayı" ||
    norm === "bölüm staj komisyon yetkilisinin onayı" ||
    norm === "bölüm staj komisyonu onayı" ||
    norm === "bolum staj komisyon yetkilisi onayi"
  ) {
    return "commission_approval";
  }
  if (
    norm === "ilgili makama" ||
    norm.startsWith("not:") ||
    norm.startsWith("not ") ||
    norm.startsWith("(**)")
  ) {
    return "notes";
  }
  return undefined;
}

function isColumnFormSection(section: FormSection): section is ColumnFormSection {
  return section === "student" || section === "company" || section === "authority";
}

const SECTION_LABEL_ENTRIES: Readonly<Record<"header" | ColumnFormSection, readonly (readonly [string, LabelAction])[]>> = {
  header: [
    ["doküman no", { kind: "field", field: "formDocNumber" }],
    ["ilk yayın tarihi", { kind: "field", field: "formFirstPublished" }],
    ["revizyon tarihi", { kind: "field", field: "formRevisionDate" }],
    ["revizyon no", { kind: "field", field: "formRevisionNo" }],
    ["sayfa no", { kind: "field", field: "formPageRef" }],
    ["sayfa", { kind: "field", field: "formPageRef" }],
  ],
  student: [
    ["t.c. kimlik no/uyruğu", { kind: "composite_id_nationality" }],
    ["tc kimlik no/uyruğu", { kind: "composite_id_nationality" }],
    ["kimlik no/uyruğu", { kind: "composite_id_nationality" }],
    ["adı soyadı", { kind: "field", field: "studentName" }],
    ["ad soyad", { kind: "field", field: "studentName" }],
    ["doğum tarihi", { kind: "ignored" }],
    ["doğum tarihi (gün-ay-yıl)", { kind: "ignored" }],
    ["daha önce kabul edilen staj gün sayıları ve türleri", { kind: "ignored" }],
    ["öğrenci numarası", { kind: "field", field: "studentNumber" }],
    ["öğrenci no", { kind: "field", field: "studentNumber" }],
    ["e-posta adresi/telefon no", { kind: "composite_email_phone" }],
    ["e-posta adresi/telefon", { kind: "composite_email_phone" }],
    ["e-posta/telefon no", { kind: "composite_email_phone" }],
    ["e-posta/telefon", { kind: "composite_email_phone" }],
    ["e-posta adresi", { kind: "field", field: "studentEmail" }],
    ["e-posta", { kind: "field", field: "studentEmail" }],
    ["telefon no", { kind: "field", field: "studentPhone" }],
    ["telefon", { kind: "field", field: "studentPhone" }],
  ],
  company: [
    ["adı", { kind: "field", field: "companyName" }],
    ["faaliyet alanı", { kind: "field", field: "activityArea" }],
    ["telefon no", { kind: "field", field: "companyPhone" }],
    ["telefon", { kind: "field", field: "companyPhone" }],
    ["faks no", { kind: "ignored" }],
    ["faks", { kind: "ignored" }],
    ["e-posta adresi", { kind: "field", field: "companyEmail" }],
    ["e-posta", { kind: "field", field: "companyEmail" }],
    ["çalışan sayısı", { kind: "field", field: "employeeCount" }],
    ["mühendis sayısı (alan belirtilmesi)", { kind: "field", field: "engineerInfo" }],
    ["mühendis sayısı", { kind: "field", field: "engineerInfo" }],
    ["yurtdışı stajımı? (e/h)", { kind: "field", field: "abroadInternship" }],
    ["yurtdışı stajı mı? (e/h)", { kind: "field", field: "abroadInternship" }],
    ["yurt dışı stajımı? (e/h)", { kind: "field", field: "abroadInternship" }],
    ["yurt dışı stajı mı? (e/h)", { kind: "field", field: "abroadInternship" }],
    ["staj başlama tarihi", { kind: "field", field: "internshipStart" }],
    ["staj bitiş tarihi", { kind: "field", field: "internshipEnd" }],
    ["yapacağı staj türü ve gün sayısı", { kind: "field", field: "declaredInternshipDays" }],
    ["cumartesi günü çalışılıyor mu? (e/h)", { kind: "field", field: "saturdayWork" }],
    ["ücret alıyor mu? (e/h)", { kind: "field", field: "paidInternship" }],
  ],
  authority: [
    ["adı soyadı", { kind: "field", field: "authorityName" }],
    ["ad soyad", { kind: "field", field: "authorityName" }],
    ["görev unvanı", { kind: "field", field: "authorityTitle" }],
    ["e-posta adresi", { kind: "field", field: "authorityEmail" }],
    ["e-posta", { kind: "field", field: "authorityEmail" }],
    ["telefon no", { kind: "field", field: "authorityPhone" }],
    ["telefon", { kind: "field", field: "authorityPhone" }],
    ["imza/kaşe", { kind: "ignored" }],
    ["imza", { kind: "ignored" }],
  ],
};

const GLOBAL_IGNORED_LABELS = new Set<string>([
  "faks no",
  "faks",
  "doğum tarihi",
  "doğum tarihi (gün-ay-yıl)",
  "(gün-ay-yıl)",
  "daha önce kabul edilen staj gün sayıları ve türleri",
  "(e ise öğrenci kendi imkanlarıyla sgk yaptırır)",
  "(e ise öğrenci kendi imkânlarıyla sgk yaptırır)",
  "imza/kaşe",
  "imza",
]);

const RIGHT_COLUMN_FORM_LABELS = new Set<string>([
  "daha önce kabul edilen staj gün sayıları ve türleri",
  "e-posta adresi/telefon no",
  "e-posta adresi/telefon",
  "e-posta/telefon no",
  "e-posta/telefon",
  "yurtdışı stajımı? (e/h)",
  "yurtdışı stajı mı? (e/h)",
  "yurt dışı stajımı? (e/h)",
  "yurt dışı stajı mı? (e/h)",
  "staj başlama tarihi",
  "staj bitiş tarihi",
  "yapacağı staj türü ve gün sayısı",
  "cumartesi günü çalışılıyor mu? (e/h)",
  "ücret alıyor mu? (e/h)",
  "imza/kaşe",
  "doküman no",
  "ilk yayın tarihi",
  "revizyon tarihi",
  "revizyon no",
  "sayfa no",
]);

interface CompiledPrefixEntry {
  readonly labelNorm: string;
  readonly action: LabelAction;
  readonly pattern: RegExp;
}

function buildFlexiblePrefixPattern(normalizedLabel: string): RegExp {
  const escaped = normalizedLabel
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\//g, "\\s*/\\s*")
    .replace(/ /g, "\\s+");
  // Allow optional trailing footnote markers like " - (**)" before the delimiter.
  return new RegExp(`^(${escaped}(?:\\s*(?:-\\s*)?\\(\\*\\*\\))?)(?:\\s*[:=]\\s*|\\s+)(.*)$`, "u");
}

const SECTION_LABEL_MAPS = new Map<FormSection, ReadonlyMap<string, LabelAction>>();
const SECTION_PREFIX_LISTS = new Map<FormSection, readonly CompiledPrefixEntry[]>();

for (const [section, entries] of Object.entries(SECTION_LABEL_ENTRIES) as [keyof typeof SECTION_LABEL_ENTRIES, readonly (readonly [string, LabelAction])[]][]) {
  const map = new Map<string, LabelAction>();
  for (const [label, action] of entries) {
    map.set(normalizeFormLabel(label), action);
  }
  SECTION_LABEL_MAPS.set(section, map);
  // Longest-first order ensures specific labels beat shorter prefixes (e.g. "adı soyadı" before "adı").
  const sorted = [...map.entries()]
    .sort((a, b) => b[0].length - a[0].length)
    .map(([labelNorm, action]) => ({ labelNorm, action, pattern: buildFlexiblePrefixPattern(labelNorm) }));
  SECTION_PREFIX_LISTS.set(section, sorted);
}

const GLOBAL_IGNORED_PREFIX_LIST: readonly CompiledPrefixEntry[] = [...GLOBAL_IGNORED_LABELS]
  .sort((a, b) => b.length - a.length)
  .map((labelNorm) => ({
    labelNorm,
    action: { kind: "ignored" as const },
    pattern: buildFlexiblePrefixPattern(labelNorm),
  }));

function isPureIgnoredSubline(raw: string): boolean {
  const lower = raw.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("tr-TR");
  return lower.length > 0 && stripIgnoredSublines(lower).length === 0;
}

function isPureIgnoredLabel(raw: string): boolean {
  const lower = raw.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("tr-TR");
  return lower.length > 0 && (GLOBAL_IGNORED_LABELS.has(lower) || isPureIgnoredSubline(lower));
}

function resolveFormLabelAction(rawLabel: string, section: FormSection): LabelAction | undefined {
  if (section === "commission_approval") return { kind: "ignored" };
  if (isPureIgnoredLabel(rawLabel)) return { kind: "ignored" };
  const norm = normalizeFormLabel(rawLabel);
  if (norm.length === 0) return undefined;

  const sectionAction = SECTION_LABEL_MAPS.get(section)?.get(norm);
  if (sectionAction !== undefined) return sectionAction;
  if (GLOBAL_IGNORED_LABELS.has(norm)) return { kind: "ignored" };

  const legacyField = LABEL_TO_FIELD.get(normalizeLabel(rawLabel));
  return legacyField !== undefined ? { kind: "field", field: legacyField } : undefined;
}

function isKnownRightColumnLabel(raw: string): boolean {
  const norm = normalizeFormLabel(raw);
  if (RIGHT_COLUMN_FORM_LABELS.has(norm)) return true;
  for (const label of RIGHT_COLUMN_FORM_LABELS) {
    if (norm.startsWith(label + " ") || norm.startsWith(label + ":") || norm.startsWith(label + "=")) {
      return true;
    }
  }
  return false;
}

function matchFormPrefixLabel(
  rawText: string,
  section: FormSection,
): { readonly action: LabelAction; readonly labelText: string; readonly value: string } | undefined {
  if (section === "commission_approval" || section === "student_approval" || section === "notes" || section === "none") {
    return undefined;
  }
  const cleaned = rawText.normalize("NFC").replace(/\s+/g, " ").trim();
  // A trailing slash (e.g. "E-Posta Adresi /" or "T.C. Kimlik No/") means the label wraps onto the next line.
  if (cleaned.length === 0 || cleaned.endsWith("/")) return undefined;
  // Never split an exact known label into a shorter prefix + remainder (e.g. "Telefon No" -> "Telefon" + "No").
  if (resolveFormLabelAction(cleaned, section) !== undefined) return undefined;
  const lowerCleaned = cleaned.toLocaleLowerCase("tr-TR");

  for (const entry of SECTION_PREFIX_LISTS.get(section) ?? []) {
    const match = entry.pattern.exec(lowerCleaned);
    if (match === null) continue;
    const prefixLen = match[1]?.length ?? 0;
    const restStart = match[0].length - (match[2]?.length ?? 0);
    const labelText = cleaned.slice(0, prefixLen).trim();
    const rawValue = cleaned.slice(restStart).trim();
    if (rawValue.length === 0 || rawValue.startsWith("/")) continue;
    // Guard bare "Adı" against accidental prefix match on "Adı Soyadı".
    if (entry.labelNorm === "adı" && rawValue.toLocaleLowerCase("tr-TR").startsWith("soyadı")) {
      continue;
    }
    return { action: entry.action, labelText, value: stripIgnoredSublines(rawValue) };
  }

  for (const entry of GLOBAL_IGNORED_PREFIX_LIST) {
    const match = entry.pattern.exec(lowerCleaned);
    if (match === null) continue;
    const prefixLen = match[1]?.length ?? 0;
    return { action: entry.action, labelText: cleaned.slice(0, prefixLen).trim(), value: "" };
  }

  return undefined;
}

function matchStandaloneDocumentCode(raw: string): string | undefined {
  const trimmed = raw.normalize("NFC").trim().replace(/\s+/g, " ");
  return /^ek-?1a?$/iu.test(trimmed) ? trimmed : undefined;
}

function extractDocumentTitleFromText(raw: string): string | undefined {
  const lines = raw
    .normalize("NFC")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    let lower = line.toLocaleLowerCase("tr-TR");
    if (!lower.includes("zorunlu staj kabul")) continue;
    let title = line;
    const docNoIdx = lower.indexOf("doküman no");
    if (docNoIdx !== -1) {
      title = title.slice(0, docNoIdx).trim();
      lower = title.toLocaleLowerCase("tr-TR");
    }
    if (!lower.includes("yaz staj") && !lower.includes("dönem içi") && !lower.includes("donem ici")) {
      const nextLine = lines[i + 1];
      if (nextLine !== undefined) {
        const nextLower = nextLine.toLocaleLowerCase("tr-TR");
        if (nextLower.includes("yaz staj") || nextLower.includes("dönem içi") || nextLower.includes("donem ici")) {
          const docIdxNext = nextLower.indexOf("doküman no");
          const suffix = docIdxNext !== -1 ? nextLine.slice(0, docIdxNext).trim() : nextLine;
          title = `${title} ${suffix}`.trim();
        }
      }
    }
    return title.replace(/\s+/g, " ").trim();
  }
  return undefined;
}

function extractApprovalDateFromText(raw: string): string | undefined {
  const matches = [...raw.normalize("NFC").matchAll(/(?:^|[\s\r\n])(?:onay\s+)?tar[iİı]h[iİı]?\s*(?::|\|)\s*([^\r\n]*?)(?=\s*[iİı]mza\s*:|$)/giu)];
  const last = matches.at(-1);
  return last === undefined ? undefined : (last[1] ?? "").trim();
}

export function splitNationalIdAndNationality(raw: string): {
  readonly nationalId: string;
  readonly nationality?: string;
} {
  const trimmed = raw.normalize("NFC").trim();
  if (trimmed.length === 0) return { nationalId: "", nationality: "" };
  if (trimmed.includes("/")) {
    const parts = trimmed.split("/");
    if (parts.length === 2) {
      const p0 = (parts[0] ?? "").trim();
      const p1 = (parts[1] ?? "").trim();
      if (/^\d{11}$/.test(p0) && p1.length > 0 && /^[\p{L}. ]+$/u.test(p1) && !isBlankValue(p1)) {
        return { nationalId: p0, nationality: p1 };
      }
      if (/^\d{11}$/.test(p0) && p1.length === 0) {
        // Keep raw value so EK1-03 sees the malformed trailing slash while marking nationality explicitly empty.
        return { nationalId: trimmed, nationality: "" };
      }
    }
    return { nationalId: trimmed, nationality: "" };
  }
  if (/^99\d*$/.test(trimmed)) return { nationalId: trimmed, nationality: "" };
  return { nationalId: trimmed };
}

function looksLikePhoneText(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed.length > 0 && /\d/.test(trimmed) && /^[\d+\s()\-]+$/.test(trimmed);
}

export function splitStudentEmailAndPhone(raw: string): {
  readonly email: string;
  readonly phone: string;
} {
  const trimmed = raw.normalize("NFC").trim();
  if (trimmed.length === 0) return { email: "", phone: "" };

  // Case 1: explicit separator (`/`, newline)
  if (/[\r\n/]/.test(trimmed)) {
    const parts = trimmed
      .split(/[\r\n/]+/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (parts.length === 0) return { email: "", phone: "" };
    if (parts.length === 1) {
      const single = parts[0] ?? "";
      if (single.includes("@")) return { email: single, phone: "" };
      if (looksLikePhoneText(single)) return { email: "", phone: single };
      return { email: single, phone: "" };
    }
    if (parts.length === 2) {
      const first = parts[0] ?? "";
      const second = parts[1] ?? "";
      const firstHasAt = first.includes("@");
      const secondHasAt = second.includes("@");
      if (firstHasAt && !secondHasAt) return { email: first, phone: second };
      if (!firstHasAt && secondHasAt) return { email: second, phone: first };
      if (looksLikePhoneText(first) && !looksLikePhoneText(second)) return { email: second, phone: first };
      return { email: first, phone: second };
    }
    // Never silently drop extra parts; preserve them so validation can see the issue.
    const emailIdx = parts.findIndex((part) => part.includes("@"));
    if (emailIdx !== -1) {
      const email = parts[emailIdx] ?? "";
      const rest = parts.filter((_part, idx) => idx !== emailIdx).join(" / ");
      return { email, phone: rest };
    }
    return { email: parts[0] ?? "", phone: parts.slice(1).join(" / ") };
  }

  // Case 2: space-separated inside a single line
  const tokens = trimmed.split(/\s+/);
  const emailIndices: number[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if ((tokens[i] ?? "").includes("@")) emailIndices.push(i);
  }
  if (emailIndices.length === 1) {
    const idx = emailIndices[0]!;
    const before = tokens.slice(0, idx).join(" ");
    const after = tokens.slice(idx + 1).join(" ");
    if (before.length === 0) return { email: tokens[idx] ?? "", phone: after };
    if (after.length === 0) {
      if (looksLikePhoneText(before)) return { email: tokens[idx] ?? "", phone: before };
      // Likely a space inside the email itself; keep intact so EK1-04 rejects it.
      return { email: trimmed, phone: "" };
    }
    return { email: tokens.slice(0, idx + 1).join(" "), phone: after };
  }
  if (emailIndices.length > 1) return { email: trimmed, phone: "" };
  if (looksLikePhoneText(trimmed)) return { email: "", phone: trimmed };
  const trailingPhone = /^(.*\S)\s+((?:\+?90|0)?\s*[\d(][\d\s()\-]{4,})$/.exec(trimmed);
  if (trailingPhone !== null) {
    return { email: (trailingPhone[1] ?? "").trim(), phone: (trailingPhone[2] ?? "").trim() };
  }
  return { email: trimmed, phone: "" };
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

    const existing = this.values[field];
    if (existing === undefined) {
      this.values[field] = value;
      return;
    }
    if (normalizeReadingValue(existing) !== normalizeReadingValue(value)) {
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

function expandActionPairs(action: LabelAction, rawValue: string): readonly (readonly [ExtractableFieldKey, string])[] {
  if (action.kind === "ignored") return [];
  const trimmed = rawValue.trim();
  if (action.kind === "field") return [[action.field, trimmed]];
  if (action.kind === "composite_id_nationality") {
    const parsed = splitNationalIdAndNationality(trimmed);
    const out: (readonly [ExtractableFieldKey, string])[] = [["nationalId", parsed.nationalId]];
    if (parsed.nationality !== undefined) out.push(["nationality", parsed.nationality]);
    return out;
  }
  const parsed = splitStudentEmailAndPhone(trimmed);
  return [["studentEmail", parsed.email], ["studentPhone", parsed.phone]];
}

function recordActionValue(
  action: LabelAction,
  rawValue: string,
  acc: ExtractionAccumulator,
  source: FieldReadingSource,
  location: FindingLocation,
  hasComputedValue = false,
): void {
  for (const [field, value] of expandActionPairs(action, rawValue)) {
    acc.addReading(field, value, source, location);
    if (hasComputedValue) acc.markUncertain(field, location, source);
  }
}

function markActionUncertain(
  action: LabelAction,
  acc: ExtractionAccumulator,
  source: FieldReadingSource,
  location: FindingLocation,
): void {
  if (action.kind === "ignored") return;
  if (action.kind === "field") {
    acc.markUncertain(action.field, location, source);
    return;
  }
  if (action.kind === "composite_id_nationality") {
    acc.markUncertain("nationalId", location, source);
    acc.markUncertain("nationality", location, source);
    return;
  }
  acc.markUncertain("studentEmail", location, source);
  acc.markUncertain("studentPhone", location, source);
}

interface VisualSegment {
  readonly text: string;
  readonly location: FindingLocation;
}

type RowCellParse =
  | { readonly kind: "inline_value"; readonly assignment: ParsedAssignment }
  | { readonly kind: "empty_label"; readonly action: LabelAction; readonly separator: "=" | ":" }
  | { readonly kind: "bare_label"; readonly action: LabelAction }
  | { readonly kind: "other" };

function parseInlineAssignmentInSection(line: string, section: FormSection): ParsedAssignment | undefined {
  if (section === "commission_approval") return undefined;
  const split = splitKeyValue(line);
  if (split === undefined) return undefined;
  const action = resolveFormLabelAction(split.rawLabel, section);
  if (action === undefined || action.kind !== "field") return undefined;
  return { field: action.field, value: split.value, valueStart: split.valueStart, valueEnd: split.valueEnd };
}

function parseRowCell(text: string, section: FormSection = "none"): RowCellParse {
  if (section === "commission_approval") {
    return { kind: "bare_label", action: { kind: "ignored" } };
  }
  const split = splitKeyValue(text);
  if (split !== undefined) {
    const action = resolveFormLabelAction(split.rawLabel, section);
    if (action !== undefined) {
      if (split.value.length === 0) {
        return { kind: "empty_label", action, separator: split.separator };
      }
      if (action.kind === "field") {
        return {
          kind: "inline_value",
          assignment: {
            field: action.field,
            value: split.value,
            valueStart: split.valueStart,
            valueEnd: split.valueEnd,
          },
        };
      }
      // Composite inline assignment handled by parseCompositeInline.
      return { kind: "other" };
    }
  }
  const bareAction = resolveFormLabelAction(text, section);
  return bareAction !== undefined ? { kind: "bare_label", action: bareAction } : { kind: "other" };
}

function parseCompositeInline(
  text: string,
  section: FormSection,
): { readonly action: Extract<LabelAction, { kind: "composite_id_nationality" | "composite_email_phone" }>; readonly value: string } | undefined {
  if (section === "commission_approval" || section === "none") return undefined;
  const split = splitKeyValue(text);
  if (split === undefined) return undefined;
  const action = resolveFormLabelAction(split.rawLabel, section);
  if (action === undefined || (action.kind !== "composite_id_nationality" && action.kind !== "composite_email_phone")) {
    return undefined;
  }
  return { action, value: split.value };
}

/**
 * Only treats standalone/empty labels (or ignored form labels) as boundaries so an
 * untrusted value cell containing `Etiket: değer` is kept strictly as a value and
 * cannot masquerade as an assignment that overwrites another field.
 */
function isFieldLabelText(text: string, section: FormSection = "none"): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  if (detectFormSection(trimmed) !== undefined) return true;
  if (section === "commission_approval") return true;
  const parsed = parseRowCell(trimmed, section);
  return parsed.kind === "empty_label" || parsed.kind === "bare_label";
}

function formatPairedLabel(rawText: string, separator: "=" | ":" | undefined, value: string): string {
  const trimmedLabel = rawText.trim();
  // Collapse embedded newlines so an untrusted value cell cannot forge a new key=value line.
  const cleanValue = value.replace(/\r?\n/g, " ").trim();
  if (separator === "=") return cleanValue.length > 0 ? `${trimmedLabel}${cleanValue}` : trimmedLabel;
  if (separator === ":") return cleanValue.length > 0 ? `${trimmedLabel} ${cleanValue}` : trimmedLabel;
  return cleanValue.length > 0 ? `${trimmedLabel}: ${cleanValue}` : `${trimmedLabel}:`;
}

function appendPlainTextForSequentialRow(
  cells: readonly string[],
  lines: string[],
  section: FormSection = "none",
  hasComputedFlags?: readonly (boolean | undefined)[],
): void {
  for (let i = 0; i < cells.length; i += 1) {
    const text = cells[i] ?? "";
    if (text.trim().length === 0) continue;
    if (detectFormSection(text) !== undefined) {
      lines.push(text.trim());
      continue;
    }
    const parsed = parseRowCell(text, section);
    if (parsed.kind === "empty_label" || parsed.kind === "bare_label") {
      const next = cells[i + 1];
      if (parsed.action.kind === "ignored") {
        // Consume an adjacent non-label value cell for ignored labels (e.g. Faks No, Doğum Tarihi).
        if (next !== undefined && next.trim().length > 0 && !isFieldLabelText(next, section)) {
          i += 1;
        }
        continue;
      }
      if (hasComputedFlags?.[i + 1] === true) {
        // Do not emit stale cached values from Word computed page fields.
        lines.push(text.replace(/\s+/g, " ").trim());
        i += 1;
        continue;
      }
      const separator = parsed.kind === "empty_label" ? parsed.separator : undefined;
      const singleLineLabel = text.replace(/\r?\n/g, " ").trim();
      if (next !== undefined && next.trim().length > 0 && !isFieldLabelText(next, section)) {
        lines.push(formatPairedLabel(singleLineLabel, separator, next));
        i += 1;
      } else {
        lines.push(formatPairedLabel(singleLineLabel, separator, ""));
      }
      continue;
    }
    const title = section === "header" ? extractDocumentTitleFromText(text) : undefined;
    lines.push(title ?? text);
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
    const parsed = parseRowCell(cell.text, "none");
    if (parsed.kind === "empty_label" || parsed.kind === "bare_label") {
      const separator = parsed.kind === "empty_label" ? parsed.separator : undefined;
      const nextCell = byCol.get(columnNameToIndex(cell.column) + 1);
      if (nextCell?.valueStatus === "formula_missing_value") {
        consumed.add(nextCell.address);
        // Do not emit an empty assignment for an uncached formula cell.
        lines.push(cell.text.trim());
        continue;
      }
      if (nextCell !== undefined && nextCell.text.trim().length > 0 && !isFieldLabelText(nextCell.text, "none")) {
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
    return Math.abs(dy) > 0.004 ? dy : a.x - b.x;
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

function isPageRegion(location: FindingLocation): location is Extract<FindingLocation, { kind: "page_region" }> {
  return location.kind === "page_region";
}

function hasAnyFormSectionHeading(rows: readonly (readonly VisualSegment[])[]): boolean {
  return rows.some((row) => row.some((seg) => detectFormSection(seg.text) !== undefined));
}

// ---------------------------------------------------------------------------
// Column-aware visual section extraction (1/2/3-line labels, wrapped values,
// vertical-offset alignment, and ambiguity -> uncertain fallback)
// ---------------------------------------------------------------------------

interface BoxSegment {
  readonly seg: VisualSegment;
  readonly x0: number;
  readonly x1: number;
  readonly xCenter: number;
  readonly y0: number;
  readonly y1: number;
  readonly yCenter: number;
  readonly h: number;
}

function toBox(seg: VisualSegment): BoxSegment | undefined {
  if (!isPageRegion(seg.location) || seg.text.includes("\n")) return undefined;
  const { x, y, width, height } = seg.location;
  return {
    seg,
    x0: x,
    x1: x + width,
    xCenter: x + width / 2,
    y0: y,
    y1: y + height,
    yCenter: y + height / 2,
    h: height,
  };
}

function horizOverlap(a: BoxSegment, b: BoxSegment): number {
  return Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
}

function vertOverlap(a: { readonly y0: number; readonly y1: number }, b: { readonly y0: number; readonly y1: number }): number {
  return Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
}

function vertGap(a: { readonly y0: number; readonly y1: number }, b: { readonly y0: number; readonly y1: number }): number {
  return vertOverlap(a, b) > 0 ? 0 : Math.max(a.y0 - b.y1, b.y0 - a.y1);
}

function areLabelLinesAligned(anchor: BoxSegment, cand: BoxSegment, strictLeft: boolean): boolean {
  if (Math.abs(cand.x0 - anchor.x0) <= (strictLeft ? 0.04 : 0.08)) return true;
  if (strictLeft) return false;
  return horizOverlap(anchor, cand) > 0 && Math.abs(cand.xCenter - anchor.xCenter) <= 0.06;
}

function canJoinLabelContinuation(prevText: string, candText: string, section: FormSection): boolean {
  if (prevText.trimEnd().endsWith("/")) return true;
  if (isPureIgnoredSubline(candText)) return false;
  if (detectFormSection(candText) !== undefined) return false;
  const split = splitKeyValue(candText);
  if (split !== undefined && split.value.length > 0 && resolveFormLabelAction(split.rawLabel, section) !== undefined) {
    return false;
  }
  // Check only section-specific standalone labels so fragments like "Gün Sayısı" (legacy flat alias)
  // still merge into multi-line EK-1 labels like "Yapacağı Staj Türü ve" / "Gün Sayısı".
  if (SECTION_LABEL_MAPS.get(section)?.has(normalizeFormLabel(candText)) === true) return false;
  if (GLOBAL_IGNORED_LABELS.has(normalizeFormLabel(candText))) return false;
  return matchFormPrefixLabel(candText, section) === undefined;
}

function computeSectionSplitX(boxes: readonly BoxSegment[]): number | undefined {
  let minRightX: number | undefined;
  const used = new Set<number>();
  for (let i = 0; i < boxes.length; i += 1) {
    if (used.has(i)) continue;
    const box = boxes[i]!;
    if (box.x0 < 0.35) continue;

    if (isKnownRightColumnLabel(box.seg.text)) {
      minRightX = minRightX === undefined ? box.x0 : Math.min(minRightX, box.x0);
      continue;
    }
    // Check 2- and 3-line right-column labels (e.g. "Daha Önce kabul edilen" / "Staj Gün Sayıları Ve" / "Türleri").
    let combined = box.seg.text.trim();
    let prev = box;
    let found = false;
    const chain = [i];
    for (let depth = 0; depth < 2 && !found; depth += 1) {
      let nextIdx = -1;
      for (let j = i + 1; j < boxes.length; j += 1) {
        if (used.has(j)) continue;
        const cand = boxes[j]!;
        if (cand.x0 < 0.35) continue;
        const gap = cand.y0 - prev.y1;
        const maxH = Math.max(prev.h, cand.h);
        if (gap < -maxH * 0.5 || gap > maxH * 1.8) continue;
        if (!areLabelLinesAligned(prev, cand, false)) continue;
        nextIdx = j;
        break;
      }
      if (nextIdx === -1) break;
      const cand = boxes[nextIdx]!;
      combined = `${combined} ${cand.seg.text.trim()}`;
      chain.push(nextIdx);
      prev = cand;
      if (isKnownRightColumnLabel(combined)) {
        found = true;
        for (const idx of chain) {
          used.add(idx);
          minRightX = minRightX === undefined ? boxes[idx]!.x0 : Math.min(minRightX, boxes[idx]!.x0);
        }
      }
    }
  }
  return minRightX;
}

interface LabelBlock {
  readonly action: LabelAction;
  readonly labelText: string;
  readonly x0: number;
  labelXEnd: number;
  y0: number;
  y1: number;
  yCenter: number;
  readonly isPrefixMerged: boolean;
  readonly prefixValue?: string;
  readonly location: FindingLocation;
  readonly assigned: BoxSegment[];
  ambiguous: boolean;
}

function collectAlignedContinuationCandidates(
  boxes: readonly BoxSegment[],
  startIdx: number,
  used: ReadonlySet<number>,
  maxDepth: number,
  strictLeft: boolean,
): number[][] {
  const results: number[][] = [];
  const startBox = boxes[startIdx]!;

  const walk = (chain: number[], prev: BoxSegment, depth: number): void => {
    if (depth >= maxDepth) return;
    for (let j = startIdx + 1; j < boxes.length; j += 1) {
      if (used.has(j) || chain.includes(j)) continue;
      const cand = boxes[j]!;
      const gap = cand.y0 - prev.y1;
      const maxH = Math.max(prev.h, cand.h);
      if (gap > maxH * 1.8) break;
      if (gap < -maxH * 0.5) continue;
      if (!areLabelLinesAligned(prev, cand, strictLeft)) continue;
      const nextChain = [...chain, j];
      results.push(nextChain);
      walk(nextChain, cand, depth + 1);
      // Follow the nearest valid line below in this column for each depth.
      break;
    }
  };

  walk([startIdx], startBox, 0);
  return results;
}

function attachIgnoredSublines(
  block: LabelBlock,
  anchor: BoxSegment,
  boxes: readonly BoxSegment[],
  startIdx: number,
  used: Set<number>,
): void {
  // Attach 1- or 2-line ignored parenthetical sublines directly beneath a label (e.g. "(Gün-Ay-Yıl)" or "(E İse ... Yaptırır)").
  let current = anchor;
  for (let pass = 0; pass < 2; pass += 1) {
    const candidates = collectAlignedContinuationCandidates(boxes, startIdx, used, 2, false);
    let attached = false;
    // Prefer longest match (2-line subline before 1-line).
    for (const chain of [...candidates].sort((a, b) => b.length - a.length)) {
      const subIndices = chain.slice(1);
      if (subIndices.length === 0) continue;
      const firstSub = boxes[subIndices[0]!]!;
      if (firstSub.y0 - current.y1 > Math.max(current.h, firstSub.h) * 1.8) continue;
      const subText = subIndices.map((idx) => boxes[idx]!.seg.text.trim()).join(" ");
      if (!isPureIgnoredSubline(subText)) continue;
      for (const idx of subIndices) {
        const subBox = boxes[idx]!;
        used.add(idx);
        // Extend vertical coverage without widening labelXEnd so long parenthetical footnotes do not block the value column.
        block.y1 = Math.max(block.y1, subBox.y1);
        current = subBox;
      }
      block.yCenter = (block.y0 + block.y1) / 2;
      attached = true;
      break;
    }
    if (!attached) break;
  }
}

function buildColumnLabelBlocks(
  boxes: readonly BoxSegment[],
  section: ColumnFormSection,
  document: DocumentReference,
  source: FieldReadingSource,
  pageCount: number | undefined,
  acc: ExtractionAccumulator | undefined,
  plainLines: string[] | undefined,
): { readonly labels: LabelBlock[]; readonly values: BoxSegment[] } {
  const used = new Set<number>();
  const labels: LabelBlock[] = [];
  const values: BoxSegment[] = [];

  for (let i = 0; i < boxes.length; i += 1) {
    if (used.has(i)) continue;
    const box = boxes[i]!;
    const loc = sanitizeLocationForDocument(box.seg.location, document, pageCount);

    // Inline composite or single assignment (`label: value` / `label=value`).
    const compositeInline = parseCompositeInline(box.seg.text, section);
    if (compositeInline !== undefined) {
      used.add(i);
      if (acc !== undefined) recordActionValue(compositeInline.action, compositeInline.value, acc, source, loc);
      if (plainLines !== undefined) plainLines.push(box.seg.text.trim());
      continue;
    }
    const parsedSingle = parseRowCell(box.seg.text, section);
    if (parsedSingle.kind === "inline_value") {
      used.add(i);
      if (acc !== undefined) acc.addReading(parsedSingle.assignment.field, parsedSingle.assignment.value, source, loc);
      if (plainLines !== undefined) plainLines.push(box.seg.text);
      continue;
    }

    // Try 3-line or 2-line merged label first (exact match before prefix match).
    const chains = collectAlignedContinuationCandidates(boxes, i, used, 2, false)
      .sort((a, b) => b.length - a.length);

    let matchedBlock: LabelBlock | undefined;
    for (const chain of chains) {
      // Guard against swallowing an independent non-ignored label below.
      let validChain = true;
      let prevText = boxes[chain[0]!]!.seg.text;
      for (let c = 1; c < chain.length; c += 1) {
        const nextText = boxes[chain[c]!]!.seg.text;
        if (!canJoinLabelContinuation(prevText, nextText, section)) {
          validChain = false;
          break;
        }
        prevText = `${prevText} ${nextText}`;
      }
      if (!validChain) continue;

      const combinedText = chain.map((idx) => boxes[idx]!.seg.text.trim()).join(" ");
      const exact = resolveFormLabelAction(combinedText, section);
      if (exact !== undefined) {
        let labelXEnd = 0;
        let y1 = box.y1;
        for (const idx of chain) {
          used.add(idx);
          labelXEnd = Math.max(labelXEnd, boxes[idx]!.x1);
          y1 = Math.max(y1, boxes[idx]!.y1);
        }
        matchedBlock = {
          action: exact,
          labelText: combinedText,
          x0: box.x0,
          labelXEnd,
          y0: box.y0,
          y1,
          yCenter: (box.y0 + y1) / 2,
          isPrefixMerged: false,
          location: loc,
          assigned: [],
          ambiguous: false,
        };
        attachIgnoredSublines(matchedBlock, boxes[chain.at(-1)!]!, boxes, chain.at(-1)!, used);
        break;
      }

      // Narrow column: merged label + value across 2/3 lines (e.g. "Yapacağı Staj Türü ve" / "Gün Sayısı Yaz stajı, 20 gün").
      if (parsedSingle.kind === "other" && matchFormPrefixLabel(box.seg.text, section) === undefined) {
        const prefix = matchFormPrefixLabel(combinedText, section);
        if (prefix !== undefined) {
          let y1 = box.y1;
          for (const idx of chain) {
            used.add(idx);
            y1 = Math.max(y1, boxes[idx]!.y1);
          }
          matchedBlock = {
            action: prefix.action,
            labelText: prefix.labelText,
            x0: box.x0,
            labelXEnd: box.x0 + 0.02,
            y0: box.y0,
            y1,
            yCenter: (box.y0 + y1) / 2,
            isPrefixMerged: true,
            prefixValue: prefix.value,
            location: loc,
            assigned: [],
            ambiguous: false,
          };
          break;
        }
      }
    }

    if (matchedBlock !== undefined) {
      labels.push(matchedBlock);
      continue;
    }

    // 1-line exact / empty label.
    if (parsedSingle.kind === "empty_label" || parsedSingle.kind === "bare_label") {
      used.add(i);
      const block: LabelBlock = {
        action: parsedSingle.action,
        labelText: box.seg.text.trim(),
        x0: box.x0,
        labelXEnd: box.x1,
        y0: box.y0,
        y1: box.y1,
        yCenter: box.yCenter,
        isPrefixMerged: false,
        location: loc,
        assigned: [],
        ambiguous: false,
      };
      attachIgnoredSublines(block, box, boxes, i, used);
      labels.push(block);
      continue;
    }

    // 1-line merged prefix label (e.g. "E-Posta Adresi /Telefon deneme.ogrenci@example.com").
    // Check if a short left-aligned continuation line below (e.g. "No") completes the label so
    // the label's vertical span covers continuation value lines like "/ 0500 000 00 00".
    const prefix = matchFormPrefixLabel(box.seg.text, section);
    if (prefix !== undefined) {
      used.add(i);
      let labelText = prefix.labelText;
      let labelXEnd = box.x0 + 0.02;
      let y1 = box.y1;
      const strictChains = collectAlignedContinuationCandidates(boxes, i, used, 2, true)
        .sort((a, b) => b.length - a.length);
      for (const chain of strictChains) {
        const subIndices = chain.slice(1);
        if (subIndices.length === 0) continue;
        const tailText = subIndices.map((idx) => boxes[idx]!.seg.text.trim()).join(" ");
        if (!canJoinLabelContinuation(labelText, tailText, section)) continue;
        const expanded = `${labelText} ${tailText}`;
        if (resolveFormLabelAction(expanded, section) !== undefined) {
          labelText = expanded;
          for (const idx of subIndices) {
            const subBox = boxes[idx]!;
            used.add(idx);
            labelXEnd = Math.max(labelXEnd, subBox.x1);
            y1 = Math.max(y1, subBox.y1);
          }
          break;
        }
      }
      labels.push({
        action: prefix.action,
        labelText,
        x0: box.x0,
        labelXEnd,
        y0: box.y0,
        y1,
        yCenter: (box.y0 + y1) / 2,
        isPrefixMerged: true,
        prefixValue: prefix.value,
        location: loc,
        assigned: [],
        ambiguous: false,
      });
      continue;
    }

    // Pure ignored subline orphaned from any label.
    if (isPureIgnoredLabel(box.seg.text)) {
      used.add(i);
      continue;
    }

    values.push(box);
  }

  return { labels, values };
}

function assignColumnValues(labels: LabelBlock[], values: readonly BoxSegment[]): void {
  if (labels.length === 0) return;

  for (const v of values) {
    const eligible = labels.filter((l) =>
      l.isPrefixMerged ? v.x0 >= l.x0 + 0.02 : v.x0 >= l.labelXEnd - 0.01,
    );
    if (eligible.length === 0) {
      // Unresolved non-label text directly beside/under a field marks it uncertain rather than silently blank.
      const nearby = labels.filter((l) => l.action.kind !== "ignored" && vertGap(v, l) <= 0.015);
      for (const l of nearby) l.ambiguous = true;
      continue;
    }

    const scored = eligible.map((label) => ({
      label,
      overlap: vertOverlap(v, label),
      gap: vertGap(v, label),
      cDist: Math.abs(v.yCenter - label.yCenter),
    }));

    const overlapping = scored
      .filter((s) => s.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap || a.cDist - b.cDist);

    if (overlapping.length === 1) {
      const winner = overlapping[0]!;
      const rival = scored.find(
        (s) => s.label !== winner.label &&
          s.gap <= 0.003 &&
          (winner.overlap <= 0.003 || Math.abs(s.cDist - winner.cDist) <= 0.006),
      );
      if (rival !== undefined) {
        winner.label.ambiguous = true;
        rival.label.ambiguous = true;
      } else {
        winner.label.assigned.push(v);
      }
      continue;
    }

    if (overlapping.length >= 2) {
      const best = overlapping[0]!;
      const second = overlapping[1]!;
      if (best.overlap >= v.h * 0.7 && second.overlap <= v.h * 0.15) {
        best.label.assigned.push(v);
      } else {
        for (const s of overlapping) s.label.ambiguous = true;
      }
      continue;
    }

    // No direct overlap: inspect nearest labels within a cell-height gap.
    const near = scored
      .filter((s) => s.gap <= 0.025)
      .sort((a, b) => a.gap - b.gap || a.cDist - b.cDist);
    if (near.length === 0) continue;

    const best = near[0]!;
    const second = near[1];
    const clearlyCloser = best.gap <= 0.018 && (second === undefined || best.gap + 0.006 < second.gap);
    if (clearlyCloser) {
      best.label.assigned.push(v);
    } else {
      for (const s of near) {
        if (s.gap <= best.gap + 0.008) s.label.ambiguous = true;
      }
    }
  }
}

function processFormSectionSegments(
  segments: readonly VisualSegment[],
  section: ColumnFormSection,
  acc: ExtractionAccumulator | undefined,
  plainLines: string[] | undefined,
  document: DocumentReference,
  source: FieldReadingSource,
  pageCount: number | undefined,
): void {
  const boxes: BoxSegment[] = [];
  for (const seg of segments) {
    const box = toBox(seg);
    if (box !== undefined) {
      boxes.push(box);
      continue;
    }
    // Non-positioned / multi-line fallback inside section.
    const loc = sanitizeLocationForDocument(seg.location, document, pageCount);
    for (const line of seg.text.split("\n")) {
      const trimmedLine = line.trim();
      if (trimmedLine.length === 0) continue;
      const assignment = parseInlineAssignmentInSection(trimmedLine, section);
      if (assignment !== undefined) {
        if (acc !== undefined) acc.addReading(assignment.field, assignment.value, source, loc);
        if (plainLines !== undefined) plainLines.push(trimmedLine);
      } else if (plainLines !== undefined) {
        plainLines.push(trimmedLine);
      }
    }
  }

  boxes.sort((a, b) => (Math.abs(a.y0 - b.y0) > 0.003 ? a.y0 - b.y0 : a.x0 - b.x0));
  const splitX = computeSectionSplitX(boxes);
  const columns = splitX === undefined
    ? [boxes]
    : [
        boxes.filter((b) => b.x0 < splitX - 0.02),
        boxes.filter((b) => b.x0 >= splitX - 0.02),
      ];

  for (const colBoxes of columns) {
    if (colBoxes.length === 0) continue;
    const { labels, values } = buildColumnLabelBlocks(
      colBoxes,
      section,
      document,
      source,
      pageCount,
      acc,
      plainLines,
    );
    assignColumnValues(labels, values);

    for (const label of labels) {
      if (label.action.kind === "ignored") continue;
      if (label.ambiguous) {
        if (acc !== undefined) markActionUncertain(label.action, acc, source, label.location);
        if (plainLines !== undefined) plainLines.push(label.labelText);
        continue;
      }
      const sortedAssigned = [...label.assigned].sort(
        (a, b) => (Math.abs(a.y0 - b.y0) > 0.004 ? a.y0 - b.y0 : a.x0 - b.x0),
      );
      const parts: string[] = [];
      if (label.prefixValue !== undefined && label.prefixValue.length > 0) {
        parts.push(label.prefixValue);
      }
      for (const item of sortedAssigned) parts.push(item.seg.text.trim());

      const joiner = label.action.kind === "composite_email_phone" ? "\n" : " ";
      const combinedValue = parts.join(joiner).trim();
      const valLoc = sortedAssigned[0] !== undefined
        ? sanitizeLocationForDocument(sortedAssigned[0].seg.location, document, pageCount)
        : label.location;

      if (acc !== undefined) recordActionValue(label.action, combinedValue, acc, source, valLoc);
      if (plainLines !== undefined) {
        plainLines.push(formatPairedLabel(label.labelText, undefined, combinedValue));
      }
    }
  }
}

function processHeaderOrPlainRow(
  row: readonly VisualSegment[],
  section: FormSection,
  useFormSections: boolean,
  acc: ExtractionAccumulator | undefined,
  plainLines: string[] | undefined,
  document: DocumentReference,
  source: FieldReadingSource,
  pageCount: number | undefined,
): void {
  const consumed = new Set<VisualSegment>();
  for (let i = 0; i < row.length; i += 1) {
    const seg = row[i];
    if (seg === undefined || consumed.has(seg)) continue;
    const loc = sanitizeLocationForDocument(seg.location, document, pageCount);

    if (seg.text.includes("\n")) {
      const title = useFormSections && section === "header" ? extractDocumentTitleFromText(seg.text) : undefined;
      if (title !== undefined) {
        if (acc !== undefined) acc.addReading("documentTitle", title, source, loc);
        if (plainLines !== undefined) plainLines.push(title);
      } else {
        for (const line of seg.text.split("\n")) {
          const trimmedLine = line.trim();
          if (trimmedLine.length === 0) continue;
          if (useFormSections && (section === "header" || section === "notes")) {
            const lineCode = matchStandaloneDocumentCode(trimmedLine);
            if (lineCode !== undefined) {
              if (acc !== undefined) acc.addReading("documentCodeLabel", lineCode, source, loc);
              if (plainLines !== undefined) plainLines.push(lineCode);
              continue;
            }
          }
          const assignment = useFormSections
            ? parseInlineAssignmentInSection(trimmedLine, section)
            : parseUntrustedAssignment(trimmedLine);
          if (assignment !== undefined) {
            if (acc !== undefined) acc.addReading(assignment.field, assignment.value, source, loc);
            if (plainLines !== undefined) plainLines.push(trimmedLine);
          } else if (plainLines !== undefined && section !== "commission_approval") {
            plainLines.push(trimmedLine);
          }
        }
      }
      consumed.add(seg);
      continue;
    }

    if (useFormSections && (section === "header" || section === "notes")) {
      const docCode = matchStandaloneDocumentCode(seg.text);
      if (docCode !== undefined) {
        if (acc !== undefined) acc.addReading("documentCodeLabel", docCode, source, loc);
        if (plainLines !== undefined) plainLines.push(docCode);
        consumed.add(seg);
        continue;
      }
      const title = section === "header" ? extractDocumentTitleFromText(seg.text) : undefined;
      if (title !== undefined) {
        if (acc !== undefined) acc.addReading("documentTitle", title, source, loc);
        if (plainLines !== undefined) plainLines.push(title);
        const docNoPos = seg.text.toLocaleLowerCase("tr-TR").indexOf("doküman no");
        if (docNoPos !== -1) {
          const tailMatch = matchFormPrefixLabel(seg.text.slice(docNoPos).trim(), "header");
          if (tailMatch !== undefined) {
            if (acc !== undefined) recordActionValue(tailMatch.action, tailMatch.value, acc, source, loc);
            if (plainLines !== undefined) {
              plainLines.push(formatPairedLabel(tailMatch.labelText, undefined, tailMatch.value));
            }
          }
        }
        consumed.add(seg);
        continue;
      }
    }

    const parsed = parseRowCell(seg.text, useFormSections ? section : "none");
    if (parsed.kind === "inline_value") {
      if (acc !== undefined) acc.addReading(parsed.assignment.field, parsed.assignment.value, source, loc);
      if (plainLines !== undefined) plainLines.push(seg.text);
      consumed.add(seg);
      continue;
    }
    if (parsed.kind === "empty_label" || parsed.kind === "bare_label") {
      const separator = parsed.kind === "empty_label" ? parsed.separator : undefined;
      const next = row[i + 1];
      const canPairNext =
        next !== undefined &&
        !consumed.has(next) &&
        !next.text.includes("\n") &&
        !isFieldLabelText(next.text, useFormSections ? section : "none");

      if (parsed.action.kind === "ignored") {
        if (canPairNext && next !== undefined) {
          consumed.add(next);
          i += 1;
        }
        consumed.add(seg);
        continue;
      }
      if (canPairNext && next !== undefined) {
        consumed.add(next);
        const nextLoc = sanitizeLocationForDocument(next.location, document, pageCount);
        if (acc !== undefined) recordActionValue(parsed.action, next.text, acc, source, nextLoc);
        if (plainLines !== undefined) plainLines.push(formatPairedLabel(seg.text, separator, next.text));
        i += 1;
      } else {
        if (acc !== undefined) recordActionValue(parsed.action, "", acc, source, loc);
        if (plainLines !== undefined) plainLines.push(formatPairedLabel(seg.text, separator, ""));
      }
      consumed.add(seg);
      continue;
    }

    if (useFormSections && section === "header") {
      const prefixMatch = matchFormPrefixLabel(seg.text, "header");
      if (prefixMatch !== undefined) {
        if (acc !== undefined) recordActionValue(prefixMatch.action, prefixMatch.value, acc, source, loc);
        if (plainLines !== undefined && prefixMatch.action.kind !== "ignored") {
          plainLines.push(formatPairedLabel(prefixMatch.labelText, undefined, prefixMatch.value));
        }
        consumed.add(seg);
        continue;
      }
    }

    if (plainLines !== undefined && section !== "commission_approval" && (!useFormSections || !GLOBAL_IGNORED_LABELS.has(normalizeFormLabel(seg.text)))) {
      plainLines.push(seg.text);
    }
    consumed.add(seg);
  }
}

function processVisualPageRows(
  rows: readonly (readonly VisualSegment[])[],
  acc: ExtractionAccumulator | undefined,
  plainLines: string[] | undefined,
  document: DocumentReference,
  source: FieldReadingSource,
  pageCount: number | undefined,
  useFormSections: boolean,
): void {
  if (!useFormSections) {
    for (const row of rows) {
      processHeaderOrPlainRow(row, "none", false, acc, plainLines, document, source, pageCount);
    }
    return;
  }

  let section: FormSection = "header";
  let approvalSplitX: number | undefined;
  let bufferedSection: ColumnFormSection | undefined;
  let bufferedSegments: VisualSegment[] = [];

  const flushBufferedSection = (): void => {
    if (bufferedSection !== undefined && bufferedSegments.length > 0) {
      processFormSectionSegments(bufferedSegments, bufferedSection, acc, plainLines, document, source, pageCount);
    }
    bufferedSection = undefined;
    bufferedSegments = [];
  };

  for (const row of rows) {
    const hasStudentApp = row.some((s) => detectFormSection(s.text) === "student_approval");
    const commSeg = row.find((s) => detectFormSection(s.text) === "commission_approval");
    if (hasStudentApp || commSeg !== undefined) {
      flushBufferedSection();
      approvalSplitX = commSeg !== undefined && isPageRegion(commSeg.location) ? commSeg.location.x : undefined;
      section = "student_approval";
      if (plainLines !== undefined) plainLines.push("ÖĞRENCİNİN ONAYI");
      continue;
    }

    if (row.length === 1) {
      const detected = detectFormSection(row[0]!.text);
      if (detected !== undefined) {
        flushBufferedSection();
        section = detected;
        approvalSplitX = undefined;
        if (isColumnFormSection(detected)) bufferedSection = detected;
        if (plainLines !== undefined) plainLines.push(row[0]!.text.trim());
        continue;
      }
    }

    if (section === "student_approval") {
      for (let i = 0; i < row.length; i += 1) {
        const seg = row[i]!;
        if (detectFormSection(seg.text) === "notes") {
          section = "notes";
          if (plainLines !== undefined) plainLines.push(seg.text.trim());
          continue;
        }
        if (approvalSplitX !== undefined && isPageRegion(seg.location) && seg.location.x >= approvalSplitX - 0.02) {
          continue;
        }
        const dateFromSeg = extractApprovalDateFromText(seg.text);
        if (dateFromSeg !== undefined) {
          let finalDate = dateFromSeg;
          if (finalDate.length === 0 && !/[iİı]mza\s*:/iu.test(seg.text)) {
            const next = row[i + 1];
            const nextInLeft = next !== undefined &&
              (!isPageRegion(next.location) || approvalSplitX === undefined || next.location.x < approvalSplitX - 0.02);
            if (nextInLeft && !/^[iİı]mza\s*:?$/iu.test(next.text.trim()) && !/^tar[iİı]h\s*:?$/iu.test(next.text.trim())) {
              finalDate = next.text.trim();
              i += 1;
            }
          }
          const loc = sanitizeLocationForDocument(seg.location, document, pageCount);
          if (acc !== undefined) acc.addReading("studentApprovalDate", finalDate, source, loc);
          if (plainLines !== undefined) plainLines.push(`Tarih: ${finalDate} İmza:`);
        }
      }
      continue;
    }

    if (isColumnFormSection(section)) {
      const heading = row.find((seg) => detectFormSection(seg.text) !== undefined);
      if (heading !== undefined) {
        const inlineSec = detectFormSection(heading.text)!;
        const headingY = isPageRegion(heading.location) ? heading.location.y : undefined;
        // Keep segments that start above the heading in the preceding section before flushing it.
        const above = headingY === undefined
          ? []
          : row.filter((seg) => seg !== heading && isPageRegion(seg.location) && seg.location.y < headingY);
        const below = row.filter((seg) => seg !== heading && !above.includes(seg));
        bufferedSegments.push(...above);
        flushBufferedSection();
        section = inlineSec;
        if (isColumnFormSection(inlineSec)) {
          bufferedSection = inlineSec;
          bufferedSegments.push(...below);
        }
        if (plainLines !== undefined) plainLines.push(heading.text.trim());
        continue;
      }
      bufferedSegments.push(...row);
      continue;
    }

    processHeaderOrPlainRow(row, section, true, acc, plainLines, document, source, pageCount);
  }

  flushBufferedSection();
}

function extractFromDocxHeaderBlocks(
  headers: readonly DocxHeaderBlock[],
  acc: ExtractionAccumulator,
  source: FieldReadingSource,
): void {
  const docLoc: FindingLocation = { kind: "document" };
  for (const block of headers) {
    if (block.kind === "paragraph") {
      const code = matchStandaloneDocumentCode(block.text);
      if (code !== undefined) {
        acc.addReading("documentCodeLabel", code, source, docLoc);
        continue;
      }
      const title = extractDocumentTitleFromText(block.text);
      if (title !== undefined) {
        acc.addReading("documentTitle", title, source, docLoc);
        continue;
      }
      const assignment = parseInlineAssignmentInSection(block.text, "header");
      if (assignment !== undefined) {
        acc.addReading(assignment.field, assignment.value, source, docLoc);
        if (block.hasComputedValue === true) acc.markUncertain(assignment.field, docLoc, source);
      }
      continue;
    }
    for (const row of block.rows) {
      for (let i = 0; i < row.cells.length; i += 1) {
        const cell = row.cells[i];
        if (cell === undefined || cell.text.trim().length === 0) continue;

        const parsed = parseRowCell(cell.text, "header");
        if (parsed.kind === "inline_value") {
          acc.addReading(parsed.assignment.field, parsed.assignment.value, source, docLoc);
          if (cell.hasComputedValue === true) acc.markUncertain(parsed.assignment.field, docLoc, source);
          continue;
        }
        if (parsed.kind === "empty_label" || parsed.kind === "bare_label") {
          const nextCell = row.cells[i + 1];
          if (nextCell !== undefined && !isFieldLabelText(nextCell.text, "header")) {
            recordActionValue(parsed.action, nextCell.text, acc, source, docLoc, nextCell.hasComputedValue === true);
            i += 1;
          } else {
            recordActionValue(parsed.action, "", acc, source, docLoc, cell.hasComputedValue === true);
          }
          continue;
        }
        const title = extractDocumentTitleFromText(cell.text);
        if (title !== undefined) {
          acc.addReading("documentTitle", title, source, docLoc);
          continue;
        }
        const code = matchStandaloneDocumentCode(cell.text);
        if (code !== undefined) acc.addReading("documentCodeLabel", code, source, docLoc);
      }
    }
  }
}

function appendPlainTextForDocxHeaders(headers: readonly DocxHeaderBlock[], lines: string[]): void {
  for (const block of headers) {
    if (block.kind === "paragraph") {
      if (block.text.trim().length > 0 && block.hasComputedValue !== true) {
        lines.push(block.text.trim());
      }
    } else {
      for (const row of block.rows) {
        appendPlainTextForSequentialRow(
          row.cells.map((cell) => cell.text),
          lines,
          "header",
          row.cells.map((cell) => cell.hasComputedValue),
        );
      }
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
  const pageCount = preview.kind === "pdf" ? preview.pageCount : preview.kind === "image" ? 1 : undefined;

  if (preview.kind === "docx") {
    const source = sourceOverride ?? "document_text";
    if (preview.headers !== undefined && preview.headers.length > 0) {
      extractFromDocxHeaderBlocks(preview.headers, acc, source);
    }

    let section: FormSection = "none";
    for (const block of preview.blocks) {
      if (block.kind === "paragraph") {
        const detected = detectFormSection(block.text);
        if (detected !== undefined) {
          section = detected;
          continue;
        }
        if (section === "commission_approval") continue;
        if (section === "student_approval") {
          const approvalDate = extractApprovalDateFromText(block.text);
          if (approvalDate !== undefined) {
            acc.addReading("studentApprovalDate", approvalDate, source, sanitizeLocationForDocument(block.location, document));
          }
          continue;
        }
        const standaloneCode = matchStandaloneDocumentCode(block.text);
        if (standaloneCode !== undefined) {
          const trimmed = block.text.trim();
          const start = Math.max(0, block.text.indexOf(trimmed));
          const loc = sanitizeLocationForDocument(withTextRange(block.location, start, start + trimmed.length), document);
          acc.addReading("documentCodeLabel", standaloneCode, source, loc);
          continue;
        }
        const assignment = section === "none"
          ? parseUntrustedAssignment(block.text)
          : parseInlineAssignmentInSection(block.text, section);
        if (assignment !== undefined) {
          const loc = sanitizeLocationForDocument(withTextRange(block.location, assignment.valueStart, assignment.valueEnd), document);
          acc.addReading(assignment.field, assignment.value, source, loc);
          if (block.hasComputedValue === true) acc.markUncertain(assignment.field, loc, source);
        }
        continue;
      }

      let columnSections: (FormSection | undefined)[] | undefined;
      for (const row of block.rows) {
        const rowSections = row.cells.map((cell) => detectFormSection(cell.text));
        if (rowSections.some((sec) => sec !== undefined)) {
          columnSections = rowSections;
          continue;
        }
        for (let i = 0; i < row.cells.length; i += 1) {
          const cell = row.cells[i];
          if (cell === undefined) continue;
          const cellSection: FormSection = columnSections?.[i] ?? section;
          if (cellSection === "commission_approval") continue;
          if (cellSection === "student_approval") {
            const approvalDate = extractApprovalDateFromText(cell.text);
            if (approvalDate !== undefined) {
              const loc = sanitizeLocationForDocument(cell.location, document);
              acc.addReading("studentApprovalDate", approvalDate, source, loc);
              if (cell.hasComputedValue === true) acc.markUncertain("studentApprovalDate", loc, source);
            }
            continue;
          }

          const compositeInline = parseCompositeInline(cell.text, cellSection);
          if (compositeInline !== undefined) {
            recordActionValue(
              compositeInline.action,
              compositeInline.value,
              acc,
              source,
              sanitizeLocationForDocument(cell.location, document),
              cell.hasComputedValue === true,
            );
            continue;
          }

          const parsed = parseRowCell(cell.text, cellSection);
          if (parsed.kind === "inline_value") {
            const loc = sanitizeLocationForDocument(
              withTextRange(cell.location, parsed.assignment.valueStart, parsed.assignment.valueEnd),
              document,
            );
            acc.addReading(parsed.assignment.field, parsed.assignment.value, source, loc);
            if (cell.hasComputedValue === true) acc.markUncertain(parsed.assignment.field, loc, source);
            continue;
          }
          if (parsed.kind !== "empty_label" && parsed.kind !== "bare_label") continue;

          const nextCell = row.cells[i + 1];
          const canConsumeNext = nextCell !== undefined && !isFieldLabelText(nextCell.text, cellSection);
          if (parsed.action.kind === "ignored") {
            if (canConsumeNext) i += 1;
            continue;
          }
          // Never steal an adjacent label as the value of an empty table cell.
          if (canConsumeNext && nextCell !== undefined) {
            recordActionValue(
              parsed.action,
              nextCell.text,
              acc,
              source,
              sanitizeLocationForDocument(nextCell.location, document),
              nextCell.hasComputedValue === true,
            );
            i += 1;
          } else {
            recordActionValue(
              parsed.action,
              "",
              acc,
              source,
              sanitizeLocationForDocument(cell.location, document),
              cell.hasComputedValue === true,
            );
          }
        }
      }
    }
  } else if (preview.kind === "xlsx") {
    const source = sourceOverride ?? "document_text";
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
          const parsed = parseRowCell(cell.text, "none");

          if (parsed.kind === "inline_value") {
            if (cellUncertain) acc.markUncertain(parsed.assignment.field, cellLoc);
            else acc.addReading(parsed.assignment.field, parsed.assignment.value, source, cellLoc);
            continue;
          }
          if ((parsed.kind !== "empty_label" && parsed.kind !== "bare_label") || parsed.action.kind !== "field") continue;
          if (cellUncertain) {
            acc.markUncertain(parsed.action.field, cellLoc);
            continue;
          }

          const nextColIndex = columnNameToIndex(cell.column) + 1;
          const nextCell = byCol.get(nextColIndex);
          if (nextCell !== undefined && isFieldLabelText(nextCell.text, "none")) {
            acc.addReading(parsed.action.field, "", source, cellLoc);
            continue;
          }

          const targetAddress = nextCell?.address ?? `${columnIndexToName(nextColIndex)}${cell.row}`;
          const targetLoc = sanitizeLocationForDocument({ kind: "xlsx_cell", sheetName: sheet.sheetName, range: targetAddress }, document);
          const targetKey = `${sheet.sheetName}!${targetAddress}`;
          if (nextCell !== undefined) consumed.add(nextCell.address);

          if (nextCell?.valueStatus === "formula_missing_value" || uncertainCellKeys.has(targetKey)) {
            acc.markUncertain(parsed.action.field, targetLoc);
          } else {
            acc.addReading(parsed.action.field, nextCell?.text.trim() ?? "", source, targetLoc);
          }
        }
      }
    }
  } else {
    const defaultSource: FieldReadingSource = preview.kind === "image"
      ? "ocr_text"
      : sourceOverride ?? "document_text";
    const pageRowSets = preview.kind === "pdf"
      ? preview.pages.map((page) => groupPageSegmentsIntoRows(page.segments))
      : [groupPageSegmentsIntoRows(preview.segments)];
    const useFormSections = pageRowSets.some((rows) => hasAnyFormSectionHeading(rows));
    for (const rows of pageRowSets) {
      processVisualPageRows(rows, acc, undefined, document, defaultSource, pageCount, useFormSections);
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

export function extractUntrustedTextAssignments(
  text: string,
): readonly { readonly field: ExtractableFieldKey; readonly value: string }[] {
  const results: { field: ExtractableFieldKey; value: string }[] = [];
  const rawLines = text.split(/\r?\n/);
  const hasSections = rawLines.some((line) => detectFormSection(line) !== undefined);
  let section: FormSection = hasSections ? "header" : "none";

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    if (!hasSections) {
      const parsed = parseUntrustedAssignment(line);
      if (parsed !== undefined) results.push({ field: parsed.field, value: parsed.value });
      continue;
    }

    const detected = detectFormSection(trimmed);
    if (detected !== undefined) {
      section = detected;
      continue;
    }
    if (section === "commission_approval") continue;
    if (section === "student_approval") {
      const approvalDate = extractApprovalDateFromText(trimmed);
      if (approvalDate !== undefined) results.push({ field: "studentApprovalDate", value: approvalDate });
      continue;
    }
    if (section === "header" || section === "notes") {
      const code = matchStandaloneDocumentCode(trimmed);
      if (code !== undefined) {
        results.push({ field: "documentCodeLabel", value: code });
        continue;
      }
      if (section === "header") {
        const title = extractDocumentTitleFromText(trimmed);
        if (title !== undefined) {
          results.push({ field: "documentTitle", value: title });
          continue;
        }
      }
    }

    const compositeInline = parseCompositeInline(trimmed, section);
    if (compositeInline !== undefined) {
      for (const [field, value] of expandActionPairs(compositeInline.action, compositeInline.value)) {
        results.push({ field, value });
      }
      continue;
    }
    const sectionParsed = parseInlineAssignmentInSection(trimmed, section);
    if (sectionParsed !== undefined) {
      results.push({ field: sectionParsed.field, value: sectionParsed.value });
    }
  }

  return results;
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
      const firstSource = base.uncertainSources.get(field)?.values().next().value;
      acc.markUncertain(field, sanitizeLocationForDocument(existingLoc, document, pageCount), firstSource);
      continue;
    }
    for (const reading of existingReadings) {
      acc.addReading(
        field,
        reading.value,
        reading.source,
        sanitizeLocationForDocument(reading.location, document, pageCount),
      );
    }
  }
  for (const field of base.uncertainFields) {
    const loc = sanitizeLocationForDocument(base.fieldLocations[field], document, pageCount);
    const existingSources = base.uncertainSources.get(field);
    if (existingSources !== undefined && existingSources.size > 0) {
      for (const source of existingSources) acc.markUncertain(field, loc, source);
    } else {
      acc.markUncertain(field, loc);
    }
  }

  for (const item of extraction.fields) {
    // Allowlist prevents prompt-injected keys or `uploadedAt` from entering rule inputs.
    if (!isExtractableFieldKey(item.name)) continue;
    const loc = sanitizeLocationForDocument(item.source, document, pageCount);
    if (item.confidence === "uncertain" || item.value === null) {
      acc.markUncertain(item.name, loc, "structured_extraction");
    } else {
      acc.addReading(item.name, item.value, "structured_extraction", loc);
    }
  }

  return acc.build();
}

export function buildUntrustedPlainText(
  preview: SafePreviewContent,
  unplacedDocumentSegments: readonly VisualSegment[] = [],
): string {
  const lines: string[] = [];
  if (preview.kind === "docx") {
    if (preview.headers !== undefined && preview.headers.length > 0) {
      appendPlainTextForDocxHeaders(preview.headers, lines);
    }
    let section: FormSection = "none";
    for (const block of preview.blocks) {
      if (block.kind === "paragraph") {
        const detected = detectFormSection(block.text);
        if (detected !== undefined) section = detected;
        if (block.text.trim().length > 0 && block.hasComputedValue !== true) {
          lines.push(block.text);
        }
        continue;
      }
      let columnSections: (FormSection | undefined)[] | undefined;
      for (const row of block.rows) {
        const rowSections = row.cells.map((cell) => detectFormSection(cell.text));
        if (rowSections.some((sec) => sec !== undefined)) {
          columnSections = rowSections;
          continue;
        }
        if (columnSections !== undefined) {
          for (let i = 0; i < row.cells.length; i += 1) {
            const cell = row.cells[i];
            const colSec = columnSections[i];
            if (cell === undefined || cell.text.trim().length === 0) continue;
            if (colSec === "student_approval") lines.push("ÖĞRENCİNİN ONAYI", cell.text);
            else if (colSec === "commission_approval") lines.push("BÖLÜM STAJ KOMİSYON YETKİLİSİ ONAYI", cell.text);
            else lines.push(cell.text);
          }
          continue;
        }
        appendPlainTextForSequentialRow(
          row.cells.map((cell) => cell.text),
          lines,
          section,
          row.cells.map((cell) => cell.hasComputedValue),
        );
      }
    }
    return lines.join("\n");
  }
  if (preview.kind === "xlsx") {
    for (const sheet of preview.sheets) {
      for (const row of sheet.rows) appendPlainTextForXlsxRow(row.cells, lines);
    }
    return lines.join("\n");
  }

  const isPdf = preview.kind === "pdf";
  const dummyDoc: DocumentReference = { id: "plain-text", type: isPdf ? "pdf" : "png", version: 1 };
  const pageCount = isPdf ? preview.pageCount : 1;
  const source: FieldReadingSource = isPdf ? "document_text" : "ocr_text";
  const pageRowSets = isPdf
    ? preview.pages.map((page) => groupPageSegmentsIntoRows(page.segments))
    : [groupPageSegmentsIntoRows(preview.segments)];
  const useFormSections = pageRowSets.some((rows) => hasAnyFormSectionHeading(rows));

  for (const rows of pageRowSets) {
    if (!useFormSections) {
      for (const row of rows) appendPlainTextForSequentialRow(row.map((segment) => segment.text), lines);
    } else {
      processVisualPageRows(rows, undefined, lines, dummyDoc, source, pageCount, true);
    }
  }
  if (isPdf) {
    for (const segment of unplacedDocumentSegments) {
      if (segment.text.trim().length > 0) lines.push(segment.text);
    }
  }
  return lines.join("\n");
}
