import type { FieldConflict, ExtractableRuleValueKey } from "./field-catalog.js";

export const DOCUMENT_COMPARISON_FIELDS = [
  "companyName",
  "internshipStart",
  "internshipEnd",
  "studentName",
  "studentNumber",
] as const satisfies readonly ExtractableRuleValueKey[];

export type DocumentComparisonField = (typeof DOCUMENT_COMPARISON_FIELDS)[number];
export type DocumentComparisonValues = Partial<Record<DocumentComparisonField, string>>;
export type DocumentDifference = {
  field: DocumentComparisonField;
  applicationValue: string;
  documentValue: string;
  documentVersionId: string;
};
export type DocumentSuggestion = {
  field: "companyName" | "internshipStart" | "internshipEnd";
  value: string;
};

const BLANK_VALUES = new Set(["", "-", "—", "yok"]);

function nonBlank(value: string | undefined): value is string {
  return value !== undefined && !BLANK_VALUES.has(value.trim().toLocaleLowerCase("tr-TR"));
}

export function safeDocumentComparisonValues(
  values: Partial<Record<DocumentComparisonField, string>>,
  uncertainFields: ReadonlySet<string>,
  conflicts: readonly FieldConflict[],
): DocumentComparisonValues {
  const conflicted = new Set(conflicts.map((conflict) => conflict.field));
  const safe: DocumentComparisonValues = {};
  for (const field of DOCUMENT_COMPARISON_FIELDS) {
    const value = values[field]?.trim();
    if (value && !BLANK_VALUES.has(value.toLocaleLowerCase("tr-TR")) && !uncertainFields.has(field) && !conflicted.has(field)) {
      safe[field] = value;
    }
  }
  return safe;
}

function normalizeText(value: string): string {
  return value.normalize("NFC").toLocaleLowerCase("tr-TR")
    .replace(/\p{P}+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function normalizeCompany(value: string): string {
  return normalizeText(value)
    .replace(/(^| )(?:ltd|limited) (?:şti|sti|şirketi|sirketi)(?= |$)/gu, "$1limitedsirketi")
    .replace(/(^| )(?:a ş|aş|anonim (?:şirketi|sirketi))(?= |$)/gu, "$1anonimsirketi");
}

function canonicalDate(value: string): string | null {
  const input = value.trim();
  let year: number;
  let month: number;
  let day: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(input);
  const local = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/u.exec(input);
  if (iso) {
    year = Number(iso[1]); month = Number(iso[2]); day = Number(iso[3]);
  } else if (local) {
    day = Number(local[1]); month = Number(local[2]); year = Number(local[3]);
  } else return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return null;
  return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${day.toString().padStart(2, "0")}`;
}

function valuesMatch(field: DocumentComparisonField, applicationValue: string, documentValue: string): boolean {
  if (field === "internshipStart" || field === "internshipEnd") {
    const applicationDate = canonicalDate(applicationValue);
    const documentDate = canonicalDate(documentValue);
    return applicationDate !== null && documentDate !== null && applicationDate === documentDate;
  }
  if (field === "studentNumber") {
    const normalizeNumber = (value: string) => value.normalize("NFC").toLocaleLowerCase("tr-TR").replace(/[\s\p{P}\p{S}]/gu, "");
    return normalizeNumber(applicationValue) === normalizeNumber(documentValue);
  }
  const normalize = field === "companyName" ? normalizeCompany : normalizeText;
  return normalize(applicationValue) === normalize(documentValue);
}

export function compareApplicationToDocument(input: {
  application: Partial<Record<DocumentComparisonField, string | null>>;
  document: DocumentComparisonValues;
  documentVersionId: string;
}): { differences: DocumentDifference[]; suggestions: DocumentSuggestion[] } {
  const differences: DocumentDifference[] = [];
  const suggestions: DocumentSuggestion[] = [];
  for (const field of DOCUMENT_COMPARISON_FIELDS) {
    const applicationValue = input.application[field]?.trim() ?? "";
    const documentValue = input.document[field];
    if (!nonBlank(documentValue)) continue;

    const isDate = field === "internshipStart" || field === "internshipEnd";
    const comparable = !isDate || canonicalDate(documentValue) !== null;
    if (field === "companyName" || field === "internshipStart" || field === "internshipEnd") {
      if (comparable && (!nonBlank(applicationValue) || !valuesMatch(field, applicationValue, documentValue))) {
        suggestions.push({ field, value: isDate ? canonicalDate(documentValue)! : documentValue });
      }
    }

    if (nonBlank(applicationValue) && comparable && !valuesMatch(field, applicationValue, documentValue)) {
      differences.push({ field, applicationValue, documentValue, documentVersionId: input.documentVersionId });
    }
  }
  return { differences, suggestions };
}
