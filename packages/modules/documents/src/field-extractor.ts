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

type LabelAction =
  | { readonly kind: "field"; readonly field: ExtractableFieldKey }
  | { readonly kind: "composite_id_nationality" }
  | { readonly kind: "composite_email_phone" }
  | { readonly kind: "ignored" };

const IGNORED_SUBLINE_PATTERNS: readonly RegExp[] = [
  /\(\s*e\s+[iİ]se\s+öğrenc[iİ]\s+kend[iİ]\s+[iİ]mk[aâ]nlarıyla\s+sgk\s+yaptırır\s*\)/giu,
  /\(\s*gün\s*-\s*ay\s*-\s*yıl\s*\)/giu,
];

function normalizeFormLabel(raw: string): string {
  let normalized = raw
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("tr-TR");
  for (const pattern of IGNORED_SUBLINE_PATTERNS) {
    normalized = normalized.replace(pattern, " ");
  }
  return normalized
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

const SECTION_LABEL_ENTRIES: Readonly<Record<Exclude<FormSection, "none" | "student_approval" | "commission_approval" | "notes">, readonly (readonly [string, LabelAction])[]>> = {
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

const SECTION_LABEL_MAPS = new Map<FormSection, ReadonlyMap<string, LabelAction>>();
const SECTION_PREFIX_LISTS = new Map<FormSection, readonly (readonly [string, LabelAction])[]>();

for (const [section, entries] of Object.entries(SECTION_LABEL_ENTRIES) as [keyof typeof SECTION_LABEL_ENTRIES, readonly (readonly [string, LabelAction])[]][]) {
  const map = new Map<string, LabelAction>();
  for (const [label, action] of entries) {
    map.set(normalizeFormLabel(label), action);
  }
  SECTION_LABEL_MAPS.set(section, map);
  // Longest-first order ensures specific labels beat shorter prefixes (e.g. "adı soyadı" before "adı").
  const sorted = [...map.entries()].sort((a, b) => b[0].length - a[0].length);
  SECTION_PREFIX_LISTS.set(section, sorted);
}

const GLOBAL_IGNORED_PREFIX_LIST = [...GLOBAL_IGNORED_LABELS].sort((a, b) => b.length - a.length);

function isPureIgnoredSubline(raw: string): boolean {
  const lower = raw.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("tr-TR");
  if (lower.length === 0) return false;
  if (GLOBAL_IGNORED_LABELS.has(lower)) return true;
  let stripped = lower;
  for (const pattern of IGNORED_SUBLINE_PATTERNS) {
    stripped = stripped.replace(pattern, " ");
  }
  return stripped.replace(/\s+/g, " ").trim().length === 0;
}

function resolveFormLabelAction(rawLabel: string, section: FormSection): LabelAction | undefined {
  if (section === "commission_approval") return { kind: "ignored" };
  if (isPureIgnoredSubline(rawLabel)) return { kind: "ignored" };
  const norm = normalizeFormLabel(rawLabel);
  if (norm.length === 0) return undefined;

  if (section !== "none" && section !== "student_approval" && section !== "notes") {
    const sectionAction = SECTION_LABEL_MAPS.get(section)?.get(norm);
    if (sectionAction !== undefined) return sectionAction;
  }

  // Raw explanatory/non-EK-1 labels always match as ignored so empty cells never steal them.
  if (GLOBAL_IGNORED_LABELS.has(norm)) return { kind: "ignored" };

  // Check if the label itself is a known form label belonging to the same raw string (with slash/note stripped).
  const rawOnly = rawLabel.normalize("NFC").trim().replace(/\s+/g, " ");
  if (rawOnly.length === 0) return undefined;
  const legacyField = LABEL_TO_FIELD.get(normalizeLabel(rawLabel));
  if (legacyField !== undefined) return { kind: "field", field: legacyField };

  // Also check bare form footnote line if nothing left after stripping parenthetical note.
  const trimmedRaw = rawLabel.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("tr-TR");
  if (GLOBAL_IGNORED_LABELS.has(trimmedRaw)) return { kind: "ignored" };

  return undefined;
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

function stripTrailingNoteFromValue(value: string): string {
  let out = value.normalize("NFC").trim();
  for (const pattern of IGNORED_SUBLINE_PATTERNS) {
    out = out.replace(pattern, " ");
  }
  return out.replace(/\s+/g, " ").trim();
}

function matchFormPrefixLabel(
  rawText: string,
  section: FormSection,
): { readonly action: LabelAction; readonly labelText: string; readonly value: string } | undefined {
  if (section === "commission_approval" || section === "student_approval" || section === "notes" || section === "none") {
    return undefined;
  }
  // Prepare text by normalizing spaces & slash spacing while tracking a parallel match target.
  const cleaned = rawText
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim();
  // A trailing slash (e.g. "E-Posta Adresi /" or "T.C. Kimlik No/") means the label wraps onto the next line.
  if (cleaned.length === 0 || cleaned.endsWith("/")) return undefined;
  // Never split an exact known label into a shorter prefix + remainder (e.g. "Telefon No" -> "Telefon" + "No").
  if (resolveFormLabelAction(cleaned, section) !== undefined) return undefined;
  const lowerCleaned = cleaned.toLocaleLowerCase("tr-TR");

  const buildFlexiblePattern = (normalizedLabel: string): RegExp => {
    const escaped = normalizedLabel
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\//g, "\\s*/\\s*")
      .replace(/ /g, "\\s+");
    // Allow optional trailing footnote markers like " - (**)" before the delimiter.
    return new RegExp(`^(${escaped}(?:\\s*(?:-\\s*)?\\(\\*\\*\\))?)(?:\\s*[:=]\\s*|\\s+)(.*)$`, "u");
  };

  const candidates = SECTION_PREFIX_LISTS.get(section) ?? [];
  for (const [labelNorm, action] of candidates) {
    const match = buildFlexiblePattern(labelNorm).exec(lowerCleaned);
    if (match === null) continue;
    const prefixLen = match[1]?.length ?? 0;
    const restStart = match[0].length - (match[2]?.length ?? 0);
    const labelText = cleaned.slice(0, prefixLen).trim();
    const rawValue = cleaned.slice(restStart).trim();
    // A trailing slash (e.g. "E-Posta Adresi /") means the label wraps onto the next line.
    if (rawValue.length === 0 || rawValue.startsWith("/")) continue;
    // Guard bare "Adı" against accidental prefix match on "Adı Soyadı".
    if (labelNorm === "adı" && rawValue.toLocaleLowerCase("tr-TR").startsWith("soyadı")) {
      continue;
    }
    const value = stripTrailingNoteFromValue(rawValue);
    return { action, labelText, value };
  }

  for (const ignoredNorm of GLOBAL_IGNORED_PREFIX_LIST) {
    const match = buildFlexiblePattern(ignoredNorm).exec(lowerCleaned);
    if (match === null) continue;
    const prefixLen = match[1]?.length ?? 0;
    return {
      action: { kind: "ignored" },
      labelText: cleaned.slice(0, prefixLen).trim(),
      value: "",
    };
  }

  return undefined;
}

function matchStandaloneDocumentCode(raw: string): string | undefined {
  const trimmed = raw.normalize("NFC").trim().replace(/\s+/g, " ");
  if (/^ek-?1a?$/iu.test(trimmed)) return trimmed;
  return undefined;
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
  const normalized = raw.normalize("NFC");
  const matches = [...normalized.matchAll(/(?:^|[\s\r\n])tar[iİı]h\s*:\s*([^\r\n]*?)(?=\s*[iİı]mza\s*:|$)/giu)];
  const last = matches.at(-1);
  if (last === undefined) return undefined;
  return (last[1] ?? "").trim();
}

export function splitNationalIdAndNationality(raw: string): {
  readonly nationalId: string;
  readonly nationality?: string;
} {
  const trimmed = raw.normalize("NFC").trim();
  if (trimmed.length === 0) {
    return { nationalId: "", nationality: "" };
  }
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
  if (/^99\d*$/.test(trimmed)) {
    return { nationalId: trimmed, nationality: "" };
  }
  return { nationalId: trimmed };
}

function looksLikePhoneText(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  return /\d/.test(trimmed) && /^[\d+\s()\-]+$/.test(trimmed);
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
    if (before.length === 0) {
      return { email: tokens[idx] ?? "", phone: after };
    }
    if (after.length === 0) {
      if (looksLikePhoneText(before)) {
        return { email: tokens[idx] ?? "", phone: before };
      }
      // Likely a space inside the email itself; keep intact so EK1-04 rejects it.
      return { email: trimmed, phone: "" };
    }
    return { email: tokens.slice(0, idx + 1).join(" "), phone: after };
  }
  if (emailIndices.length > 1) {
    return { email: trimmed, phone: "" };
  }
  if (looksLikePhoneText(trimmed)) {
    return { email: "", phone: trimmed };
  }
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

function recordActionValue(
  action: LabelAction,
  rawValue: string,
  acc: ExtractionAccumulator,
  source: FieldReadingSource,
  location: FindingLocation,
  hasComputedValue = false,
): void {
  if (action.kind === "ignored") return;
  const trimmed = rawValue.trim();
  if (action.kind === "field") {
    acc.addReading(action.field, trimmed, source, location);
    if (hasComputedValue) {
      acc.markUncertain(action.field, location, source);
    }
    return;
  }
  if (action.kind === "composite_id_nationality") {
    const parsed = splitNationalIdAndNationality(trimmed);
    acc.addReading("nationalId", parsed.nationalId, source, location);
    if (parsed.nationality !== undefined) {
      acc.addReading("nationality", parsed.nationality, source, location);
    }
    if (hasComputedValue) {
      acc.markUncertain("nationalId", location, source);
      if (parsed.nationality !== undefined) acc.markUncertain("nationality", location, source);
    }
    return;
  }
  const parsed = splitStudentEmailAndPhone(trimmed);
  acc.addReading("studentEmail", parsed.email, source, location);
  acc.addReading("studentPhone", parsed.phone, source, location);
  if (hasComputedValue) {
    acc.markUncertain("studentEmail", location, source);
    acc.markUncertain("studentPhone", location, source);
  }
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
  const eqIndex = line.indexOf("=");
  const colonIndex = line.indexOf(":");
  const sepIndex = eqIndex > 0 && (colonIndex === -1 || eqIndex < colonIndex)
    ? eqIndex
    : colonIndex;
  if (sepIndex <= 0) return undefined;

  const rawLabel = line.slice(0, sepIndex);
  const action = resolveFormLabelAction(rawLabel, section);
  if (action === undefined || action.kind !== "field") return undefined;

  const afterSep = line.slice(sepIndex + 1);
  const leadingWs = afterSep.length - afterSep.trimStart().length;
  const trimmedValue = afterSep.trim();
  const valueStart = sepIndex + 1 + leadingWs;
  const valueEnd = valueStart + trimmedValue.length;
  return { field: action.field, value: trimmedValue, valueStart, valueEnd };
}

function parseRowCell(text: string, section: FormSection = "none"): RowCellParse {
  if (section === "commission_approval") {
    return { kind: "bare_label", action: { kind: "ignored" } };
  }

  // Check explicit `label=value` or `label: value` first, supporting section-specific labels.
  const eqIndex = text.indexOf("=");
  const colonIndex = text.indexOf(":");
  const sepIndex = eqIndex > 0 && (colonIndex === -1 || eqIndex < colonIndex)
    ? eqIndex
    : colonIndex;

  if (sepIndex > 0) {
    const rawLabel = text.slice(0, sepIndex);
    const separator: "=" | ":" = eqIndex > 0 && (colonIndex === -1 || eqIndex < colonIndex) ? "=" : ":";
    const action = resolveFormLabelAction(rawLabel, section);
    if (action !== undefined) {
      const afterSep = text.slice(sepIndex + 1);
      const leadingWs = afterSep.length - afterSep.trimStart().length;
      const trimmedValue = afterSep.trim();
      if (trimmedValue.length === 0) {
        return { kind: "empty_label", action, separator };
      }
      if (action.kind === "field") {
        const valueStart = sepIndex + 1 + leadingWs;
        return {
          kind: "inline_value",
          assignment: { field: action.field, value: trimmedValue, valueStart, valueEnd: valueStart + trimmedValue.length },
        };
      }
      // Composite inline assignment (e.g. "T.C. Kimlik No/ Uyruğu: 10000000146")
      return { kind: "other" };
    }
  }

  const bareAction = resolveFormLabelAction(text, section);
  if (bareAction !== undefined) return { kind: "bare_label", action: bareAction };
  return { kind: "other" };
}

function parseCompositeInline(
  text: string,
  section: FormSection,
): { readonly action: Extract<LabelAction, { kind: "composite_id_nationality" | "composite_email_phone" }>; readonly value: string } | undefined {
  if (section === "commission_approval" || section === "none") return undefined;
  const eqIndex = text.indexOf("=");
  const colonIndex = text.indexOf(":");
  const sepIndex = eqIndex > 0 && (colonIndex === -1 || eqIndex < colonIndex)
    ? eqIndex
    : colonIndex;
  if (sepIndex <= 0) return undefined;
  const rawLabel = text.slice(0, sepIndex);
  const action = resolveFormLabelAction(rawLabel, section);
  if (action === undefined || (action.kind !== "composite_id_nationality" && action.kind !== "composite_email_phone")) {
    return undefined;
  }
  return { action, value: text.slice(sepIndex + 1).trim() };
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
    const cellSection = detectFormSection(text);
    if (cellSection !== undefined) {
      lines.push(text.trim());
      continue;
    }
    const parsed = parseRowCell(text, section);
    if (parsed.kind === "empty_label" || parsed.kind === "bare_label") {
      if (parsed.action.kind === "ignored") {
        // Consume an adjacent non-label value cell for ignored labels (e.g. Faks No, Doğum Tarihi).
        const next = cells[i + 1];
        if (next !== undefined && next.trim().length > 0 && !isFieldLabelText(next, section)) {
          i += 1;
        }
        continue;
      }
      const separator = parsed.kind === "empty_label" ? parsed.separator : undefined;
      const next = cells[i + 1];
      if (hasComputedFlags?.[i + 1] === true) {
        // Do not emit stale cached values from Word computed page fields.
        lines.push(text.replace(/\s+/g, " ").trim());
        i += 1;
        continue;
      }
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
    if (title !== undefined) {
      lines.push(title);
      continue;
    }
    if (text.includes("\n")) {
      lines.push(text);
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

function isPageRegion(location: FindingLocation): location is Extract<FindingLocation, { kind: "page_region" }> {
  return location.kind === "page_region";
}

function computeSectionSplitX(rows: readonly (readonly VisualSegment[])[], startRow: number, section: FormSection): number | undefined {
  let minRightX: number | undefined;
  for (let r = startRow; r < rows.length; r += 1) {
    const row = rows[r] ?? [];
    if (r > startRow && row.length === 1) {
      const maybeNew = detectFormSection(row[0]?.text ?? "");
      if (maybeNew !== undefined && maybeNew !== section) break;
    }
    if (row.some((seg) => detectFormSection(seg.text) === "commission_approval")) break;
    for (let i = 0; i < row.length; i += 1) {
      const seg = row[i];
      if (seg === undefined || !isPageRegion(seg.location)) continue;
      if (seg.location.x < 0.35) continue;

      let candidateRight = isKnownRightColumnLabel(seg.text);
      if (!candidateRight && r + 1 < rows.length) {
        const nextRow = rows[r + 1] ?? [];
        for (const below of nextRow) {
          if (!isPageRegion(below.location)) continue;
          if (Math.abs(below.location.x - seg.location.x) <= 0.08) {
            if (isKnownRightColumnLabel(`${seg.text} ${below.text}`)) {
              candidateRight = true;
              break;
            }
          }
        }
      }
      if (candidateRight) {
        minRightX = minRightX === undefined ? seg.location.x : Math.min(minRightX, seg.location.x);
      }
    }
  }
  return minRightX;
}

function isLabelSegmentInSection(seg: VisualSegment, section: FormSection, nextRow: readonly VisualSegment[] | undefined): boolean {
  if (isFieldLabelText(seg.text, section)) return true;
  if (isKnownRightColumnLabel(seg.text)) return true;
  if (nextRow !== undefined && isPageRegion(seg.location)) {
    for (const below of nextRow) {
      if (!isPageRegion(below.location)) continue;
      if (Math.abs(below.location.x - seg.location.x) <= 0.08) {
        if (resolveFormLabelAction(`${seg.text} ${below.text}`, section) !== undefined) return true;
        if (matchFormPrefixLabel(`${seg.text} ${below.text}`, section) !== undefined) return true;
      }
    }
  }
  return false;
}

function hasAnyFormSectionHeading(rows: readonly (readonly VisualSegment[])[]): boolean {
  for (const row of rows) {
    for (const seg of row) {
      if (detectFormSection(seg.text) !== undefined) return true;
    }
  }
  return false;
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
  let section: FormSection = useFormSections ? "header" : "none";
  let sectionSplitX: number | undefined = useFormSections ? computeSectionSplitX(rows, 0, "header") : undefined;
  let approvalSplitX: number | undefined;
  const consumed = new Set<VisualSegment>();

  const findNextRowValue = (
    rowIndex: number,
    labelSeg: VisualSegment,
    labelXEnd: number,
    yMin: number,
    yMax: number,
    activeSection: FormSection,
    activeSplitX: number | undefined,
  ): VisualSegment | undefined => {
    const labelX = isPageRegion(labelSeg.location) ? labelSeg.location.x : 0;
    const isLeftCol = activeSplitX !== undefined && labelX < activeSplitX - 0.03;

    const candidateValid = (cand: VisualSegment, nextRowForCheck: readonly VisualSegment[] | undefined): boolean => {
      if (consumed.has(cand)) return false;
      if (cand.text.includes("\n")) return false;
      if (isPageRegion(cand.location)) {
        if (cand.location.x < labelXEnd - 0.01) return false;
        if (isLeftCol && activeSplitX !== undefined && cand.location.x >= activeSplitX - 0.03) return false;
      }
      if (isLabelSegmentInSection(cand, activeSection, nextRowForCheck)) return false;
      return true;
    };

    const row = rows[rowIndex] ?? [];
    const nextRow = rows[rowIndex + 1];
    const segIdx = row.indexOf(labelSeg);
    if (segIdx !== -1) {
      const next = row[segIdx + 1];
      if (next !== undefined && candidateValid(next, nextRow)) {
        return next;
      }
    }

    // Check vertically aligned value in rows overlapping [yMin, yMax] (e.g. centered beside a 2-line label).
    const margin = 0.006;
    for (let r = rowIndex; r < Math.min(rows.length, rowIndex + 3); r += 1) {
      const candidateRow = rows[r] ?? [];
      const rowAfter = rows[r + 1];
      for (const cand of candidateRow) {
        if (!isPageRegion(cand.location)) continue;
        const candYCenter = cand.location.y + cand.location.height / 2;
        if (candYCenter < yMin - margin || candYCenter > yMax + margin) continue;
        if (candidateValid(cand, rowAfter)) {
          return cand;
        }
      }
    }
    return undefined;
  };

  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r] ?? [];
    const nextRow = rows[r + 1];

    // Detect approval table header row where both columns appear side by side.
    if (useFormSections) {
      const hasStudentApp = row.some((s) => detectFormSection(s.text) === "student_approval");
      const commSeg = row.find((s) => detectFormSection(s.text) === "commission_approval");
      if (hasStudentApp || commSeg !== undefined) {
        if (commSeg !== undefined && isPageRegion(commSeg.location)) {
          approvalSplitX = commSeg.location.x;
        }
        section = "student_approval";
        sectionSplitX = undefined;
        if (plainLines !== undefined) {
          plainLines.push("ÖĞRENCİNİN ONAYI");
        }
        for (const s of row) consumed.add(s);
        continue;
      }
    }

    // Detect single-segment section transition headings.
    if (useFormSections && row.length === 1) {
      const only = row[0]!;
      const detected = detectFormSection(only.text);
      if (detected !== undefined) {
        section = detected;
        approvalSplitX = undefined;
        sectionSplitX = detected === "student" || detected === "company" || detected === "authority" || detected === "header"
          ? computeSectionSplitX(rows, r + 1, detected)
          : undefined;
        if (plainLines !== undefined) plainLines.push(only.text.trim());
        consumed.add(only);
        continue;
      }
    }

    // Handle student_approval vs commission_approval side-by-side rows.
    if (useFormSections && section === "student_approval") {
      for (let i = 0; i < row.length; i += 1) {
        const seg = row[i]!;
        if (consumed.has(seg)) continue;
        const detected = detectFormSection(seg.text);
        if (detected === "notes") {
          section = "notes";
          if (plainLines !== undefined) plainLines.push(seg.text.trim());
          consumed.add(seg);
          continue;
        }
        if (approvalSplitX !== undefined && isPageRegion(seg.location) && seg.location.x >= approvalSplitX - 0.02) {
          consumed.add(seg);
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
              consumed.add(next);
              i += 1;
            }
          }
          const loc = sanitizeLocationForDocument(seg.location, document, pageCount);
          if (acc !== undefined) {
            acc.addReading("studentApprovalDate", finalDate, source, loc);
          }
          if (plainLines !== undefined) {
            plainLines.push(`Tarih: ${finalDate} İmza:`);
          }
          consumed.add(seg);
        }
      }
      continue;
    }

    for (let i = 0; i < row.length; i += 1) {
      const seg = row[i];
      if (seg === undefined || consumed.has(seg)) continue;

      const loc = sanitizeLocationForDocument(seg.location, document, pageCount);

      if (useFormSections) {
        const inlineSec = detectFormSection(seg.text);
        if (inlineSec !== undefined) {
          section = inlineSec;
          if (inlineSec !== "student_approval") {
            sectionSplitX = inlineSec === "student" || inlineSec === "company" || inlineSec === "authority" || inlineSec === "header"
              ? computeSectionSplitX(rows, r + 1, inlineSec)
              : undefined;
          }
          if (plainLines !== undefined) plainLines.push(seg.text.trim());
          consumed.add(seg);
          continue;
        }
      }

      if (seg.text.includes("\n")) {
        const title = useFormSections && section === "header" ? extractDocumentTitleFromText(seg.text) : undefined;
        if (title !== undefined) {
          if (acc !== undefined) acc.addReading("documentTitle", title, source, loc);
          if (plainLines !== undefined) plainLines.push(title);
        } else {
          for (const line of seg.text.split("\n")) {
            const trimmedLine = line.trim();
            if (trimmedLine.length === 0) continue;
            if (useFormSections) {
              const lineCode = matchStandaloneDocumentCode(trimmedLine);
              if (lineCode !== undefined && (section === "header" || section === "notes")) {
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

      // Header standalone EK-1 / EK-1A code and form title.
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
          // Handle header row where "Doküman No ..." merged into the same segment as the title.
          const docNoPos = seg.text.toLocaleLowerCase("tr-TR").indexOf("doküman no");
          if (docNoPos !== -1) {
            const tail = seg.text.slice(docNoPos).trim();
            const tailMatch = matchFormPrefixLabel(tail, "header");
            if (tailMatch !== undefined && acc !== undefined) {
              recordActionValue(tailMatch.action, tailMatch.value, acc, source, loc);
            }
            if (tailMatch !== undefined && plainLines !== undefined) {
              plainLines.push(formatPairedLabel(tailMatch.labelText, undefined, tailMatch.value));
            }
          }
          consumed.add(seg);
          continue;
        }
      }

      // Attempt two-line split-label merge in PDF tables (e.g. "Yapacağı Staj Türü ve" / "Gün Sayısı").
      // Check r+1 and r+2 (still bounded by vertical gap) so a vertically-centered value row doesn't split the label.
      if (
        useFormSections &&
        isPageRegion(seg.location) &&
        parseRowCell(seg.text, section).kind === "other" &&
        matchFormPrefixLabel(seg.text, section) === undefined
      ) {
        let merged = false;
        for (let nr = r + 1; nr < Math.min(rows.length, r + 3) && !merged; nr += 1) {
          const candidateRow = rows[nr] ?? [];
          for (const below of candidateRow) {
            if (consumed.has(below) || !isPageRegion(below.location)) continue;
            const xClose = Math.abs(below.location.x - seg.location.x) <= 0.08;
            const yGap = below.location.y - (seg.location.y + seg.location.height);
            const maxH = Math.max(seg.location.height, below.location.height);
            if (!xClose || yGap < -maxH * 0.5 || yGap > maxH * 3) continue;

            // Never swallow a separate complete label+value row below.
            const belowParse = parseRowCell(below.text, section);
            if (belowParse.kind === "inline_value") continue;
            if (detectFormSection(below.text) !== undefined) continue;
            if (belowParse.kind === "other" && matchFormPrefixLabel(below.text, section) !== undefined) continue;

            const combinedText = `${seg.text.trim()} ${below.text.trim()}`;
            const combinedExact = resolveFormLabelAction(combinedText, section);
            const combinedPrefix = combinedExact === undefined ? matchFormPrefixLabel(combinedText, section) : undefined;
            if (combinedExact === undefined && combinedPrefix === undefined) continue;

            consumed.add(seg);
            consumed.add(below);
            merged = true;

            if (combinedPrefix !== undefined) {
              if (acc !== undefined) recordActionValue(combinedPrefix.action, combinedPrefix.value, acc, source, loc);
              if (plainLines !== undefined && combinedPrefix.action.kind !== "ignored") {
                plainLines.push(formatPairedLabel(combinedPrefix.labelText, undefined, combinedPrefix.value));
              }
              break;
            }

            if (combinedExact !== undefined && combinedExact.kind !== "ignored") {
              const labelXEnd = Math.max(
                seg.location.x + seg.location.width,
                below.location.x + below.location.width,
              );
              const valueSeg = findNextRowValue(
                r,
                seg,
                labelXEnd,
                seg.location.y,
                below.location.y + below.location.height,
                section,
                sectionSplitX,
              );
              if (valueSeg !== undefined) {
                consumed.add(valueSeg);
                const valLoc = sanitizeLocationForDocument(valueSeg.location, document, pageCount);
                if (acc !== undefined) recordActionValue(combinedExact, valueSeg.text, acc, source, valLoc);
                if (plainLines !== undefined) {
                  plainLines.push(formatPairedLabel(combinedText, undefined, valueSeg.text));
                }
              } else {
                if (acc !== undefined) recordActionValue(combinedExact, "", acc, source, loc);
                if (plainLines !== undefined) {
                  plainLines.push(formatPairedLabel(combinedText, undefined, ""));
                }
              }
            }
            break;
          }
        }
        if (merged) continue;
      }

      // Check composite inline assignment (e.g. "T.C. Kimlik No/ Uyruğu: 10000000146").
      const compositeInline = useFormSections ? parseCompositeInline(seg.text, section) : undefined;
      if (compositeInline !== undefined) {
        if (acc !== undefined) recordActionValue(compositeInline.action, compositeInline.value, acc, source, loc);
        if (plainLines !== undefined) plainLines.push(seg.text.trim());
        consumed.add(seg);
        continue;
      }

      // Check standard inline assignment or bare/empty label cell.
      const parsed = parseRowCell(seg.text, useFormSections ? section : "none");
      if (parsed.kind === "inline_value") {
        if (acc !== undefined) acc.addReading(parsed.assignment.field, parsed.assignment.value, source, loc);
        if (plainLines !== undefined) plainLines.push(seg.text);
        consumed.add(seg);
        continue;
      }
      if (parsed.kind === "empty_label" || parsed.kind === "bare_label") {
        const separator = parsed.kind === "empty_label" ? parsed.separator : undefined;
        const labelXEnd = isPageRegion(seg.location) ? seg.location.x + seg.location.width : 0;
        const labelYMin = isPageRegion(seg.location) ? seg.location.y : 0;
        const labelYMax = isPageRegion(seg.location) ? seg.location.y + seg.location.height : 0;
        const next = row[i + 1];
        const nextIsLeftOk = !useFormSections || sectionSplitX === undefined || !isPageRegion(seg.location) ||
          !isPageRegion(next?.location ?? seg.location) ||
          seg.location.x >= sectionSplitX - 0.03 ||
          (next !== undefined && isPageRegion(next.location) && next.location.x < sectionSplitX - 0.03);

        const canPairNext =
          next !== undefined &&
          !consumed.has(next) &&
          !next.text.includes("\n") &&
          nextIsLeftOk &&
          !isLabelSegmentInSection(next, useFormSections ? section : "none", nextRow);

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
          // Only try vertical overlap fallback when in section-aware form mode and no right neighbor existed on this row.
          const overlapVal = useFormSections && isPageRegion(seg.location)
            ? findNextRowValue(r, seg, labelXEnd, labelYMin, labelYMax, section, sectionSplitX)
            : undefined;
          if (overlapVal !== undefined) {
            consumed.add(overlapVal);
            const valLoc = sanitizeLocationForDocument(overlapVal.location, document, pageCount);
            if (acc !== undefined) recordActionValue(parsed.action, overlapVal.text, acc, source, valLoc);
            if (plainLines !== undefined) plainLines.push(formatPairedLabel(seg.text, separator, overlapVal.text));
          } else {
            if (acc !== undefined) recordActionValue(parsed.action, "", acc, source, loc);
            if (plainLines !== undefined) plainLines.push(formatPairedLabel(seg.text, separator, ""));
          }
        }
        consumed.add(seg);
        continue;
      }

      // Narrow column: label and value merged into a single segment (e.g. "Staj Bitiş Tarihi 28.08.2026").
      if (useFormSections) {
        const prefixMatch = matchFormPrefixLabel(seg.text, section);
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
}

function extractFromDocxHeaderBlocks(
  headers: readonly DocxHeaderBlock[],
  acc: ExtractionAccumulator,
  document: DocumentReference,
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
    } else {
      for (const row of block.rows) {
        for (let i = 0; i < row.cells.length; i += 1) {
          const cell = row.cells[i];
          if (cell === undefined) continue;
          const trimmed = cell.text.trim();
          if (trimmed.length === 0) continue;

          const parsed = parseRowCell(cell.text, "header");
          if (parsed.kind === "inline_value") {
            acc.addReading(parsed.assignment.field, parsed.assignment.value, source, docLoc);
            if (cell.hasComputedValue === true) acc.markUncertain(parsed.assignment.field, docLoc, source);
            continue;
          }
          if (parsed.kind === "empty_label" || parsed.kind === "bare_label") {
            const nextCell = row.cells[i + 1];
            if (nextCell !== undefined && !isFieldLabelText(nextCell.text, "header")) {
              recordActionValue(
                parsed.action,
                nextCell.text,
                acc,
                source,
                docLoc,
                nextCell.hasComputedValue === true,
              );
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
          if (code !== undefined) {
            acc.addReading("documentCodeLabel", code, source, docLoc);
          }
        }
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
  const pageCount = preview.kind === "pdf"
    ? preview.pageCount
    : preview.kind === "image"
      ? 1
      : undefined;

  if (preview.kind === "docx") {
    const source = sourceOverride ?? "document_text";
    if (preview.headers !== undefined && preview.headers.length > 0) {
      extractFromDocxHeaderBlocks(preview.headers, acc, document, source);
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
            const loc = sanitizeLocationForDocument(block.location, document);
            acc.addReading("studentApprovalDate", approvalDate, source, loc);
          }
          continue;
        }
        const standaloneCode = matchStandaloneDocumentCode(block.text);
        if (standaloneCode !== undefined) {
          const trimmed = block.text.trim();
          const start = block.text.indexOf(trimmed);
          const loc = sanitizeLocationForDocument(
            withTextRange(block.location, Math.max(0, start), Math.max(0, start) + trimmed.length),
            document,
          );
          acc.addReading("documentCodeLabel", standaloneCode, source, loc);
          continue;
        }
        const assignment = section === "none"
          ? parseUntrustedAssignment(block.text)
          : parseInlineAssignmentInSection(block.text, section);
        if (assignment !== undefined) {
          const loc = sanitizeLocationForDocument(
            withTextRange(block.location, assignment.valueStart, assignment.valueEnd),
            document,
          );
          acc.addReading(assignment.field, assignment.value, source, loc);
          if (block.hasComputedValue === true) acc.markUncertain(assignment.field, loc, source);
        }
      } else {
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
              const loc = sanitizeLocationForDocument(cell.location, document);
              recordActionValue(compositeInline.action, compositeInline.value, acc, source, loc, cell.hasComputedValue === true);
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
              const loc = sanitizeLocationForDocument(nextCell.location, document);
              recordActionValue(
                parsed.action,
                nextCell.text,
                acc,
                source,
                loc,
                nextCell.hasComputedValue === true,
              );
              i += 1;
            } else {
              const loc = sanitizeLocationForDocument(cell.location, document);
              recordActionValue(parsed.action, "", acc, source, loc, cell.hasComputedValue === true);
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
          const parsed = parseRowCell(cell.text, "none");

          if (parsed.kind === "inline_value") {
            if (cellUncertain) {
              acc.markUncertain(parsed.assignment.field, cellLoc);
            } else {
              acc.addReading(parsed.assignment.field, parsed.assignment.value, sourceOverride ?? "document_text", cellLoc);
            }
            continue;
          }
          if (parsed.kind !== "empty_label" && parsed.kind !== "bare_label") continue;
          if (parsed.action.kind !== "field") continue;
          if (cellUncertain) {
            acc.markUncertain(parsed.action.field, cellLoc);
            continue;
          }

          const nextColIndex = columnNameToIndex(cell.column) + 1;
          const nextCell = byCol.get(nextColIndex);
          // Never steal an adjacent label as the value of an empty spreadsheet cell.
          if (nextCell !== undefined && isFieldLabelText(nextCell.text, "none")) {
            acc.addReading(parsed.action.field, "", sourceOverride ?? "document_text", cellLoc);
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
            acc.markUncertain(parsed.action.field, targetLoc);
          } else {
            acc.addReading(parsed.action.field, nextCell?.text.trim() ?? "", sourceOverride ?? "document_text", targetLoc);
          }
        }
      }
    }
  } else {
    const defaultSource: FieldReadingSource = preview.kind === "image"
      ? "ocr_text"
      : sourceOverride ?? "document_text";

    if (preview.kind === "pdf") {
      const allRows = preview.pages.flatMap((page) => groupPageSegmentsIntoRows(page.segments));
      const useFormSections = hasAnyFormSectionHeading(allRows);
      for (const page of preview.pages) {
        processVisualPageRows(
          groupPageSegmentsIntoRows(page.segments),
          acc,
          undefined,
          document,
          defaultSource,
          pageCount,
          useFormSections,
        );
      }
    } else {
      const rows = groupPageSegmentsIntoRows(preview.segments);
      const useFormSections = hasAnyFormSectionHeading(rows);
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

  const pushAction = (action: LabelAction, rawValue: string): void => {
    if (action.kind === "ignored") return;
    if (action.kind === "field") {
      results.push({ field: action.field, value: rawValue.trim() });
      return;
    }
    if (action.kind === "composite_id_nationality") {
      const parsed = splitNationalIdAndNationality(rawValue);
      results.push({ field: "nationalId", value: parsed.nationalId });
      if (parsed.nationality !== undefined) results.push({ field: "nationality", value: parsed.nationality });
      return;
    }
    const parsed = splitStudentEmailAndPhone(rawValue);
    results.push({ field: "studentEmail", value: parsed.email });
    results.push({ field: "studentPhone", value: parsed.phone });
  };

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    if (hasSections) {
      const detected = detectFormSection(trimmed);
      if (detected !== undefined) {
        section = detected;
        continue;
      }
      if (section === "commission_approval") continue;
      if (section === "student_approval") {
        const approvalDate = extractApprovalDateFromText(trimmed);
        if (approvalDate !== undefined) {
          results.push({ field: "studentApprovalDate", value: approvalDate });
        }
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
        pushAction(compositeInline.action, compositeInline.value);
        continue;
      }
      const sectionParsed = parseInlineAssignmentInSection(trimmed, section);
      if (sectionParsed !== undefined) {
        results.push({ field: sectionParsed.field, value: sectionParsed.value });
        continue;
      }
      continue;
    }

    const parsed = parseUntrustedAssignment(line);
    if (parsed !== undefined) {
      results.push({ field: parsed.field, value: parsed.value });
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
      } else {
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
              if (colSec === "student_approval") {
                lines.push("ÖĞRENCİNİN ONAYI");
                lines.push(cell.text);
              } else if (colSec === "commission_approval") {
                lines.push("BÖLÜM STAJ KOMİSYON YETKİLİSİ ONAYI");
                lines.push(cell.text);
              } else {
                lines.push(cell.text);
              }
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
  const dummyDoc: DocumentReference = { id: "plain-text", type: preview.kind === "pdf" ? "pdf" : "png", version: 1 };
  if (preview.kind === "pdf") {
    const allRows = preview.pages.flatMap((page) => groupPageSegmentsIntoRows(page.segments));
    const useFormSections = hasAnyFormSectionHeading(allRows);
    if (!useFormSections) {
      for (const page of preview.pages) {
        for (const row of groupPageSegmentsIntoRows(page.segments)) {
          appendPlainTextForSequentialRow(row.map((segment) => segment.text), lines);
        }
      }
    } else {
      for (const page of preview.pages) {
        processVisualPageRows(
          groupPageSegmentsIntoRows(page.segments),
          undefined,
          lines,
          dummyDoc,
          "document_text",
          preview.pageCount,
          true,
        );
      }
    }
    for (const segment of unplacedDocumentSegments) {
      if (segment.text.trim().length > 0) lines.push(segment.text);
    }
    return lines.join("\n");
  }
  const rows = groupPageSegmentsIntoRows(preview.segments);
  const useFormSections = hasAnyFormSectionHeading(rows);
  if (!useFormSections) {
    for (const row of rows) {
      appendPlainTextForSequentialRow(row.map((segment) => segment.text), lines);
    }
  } else {
    processVisualPageRows(rows, undefined, lines, dummyDoc, "ocr_text", 1, true);
  }
  return lines.join("\n");
}
