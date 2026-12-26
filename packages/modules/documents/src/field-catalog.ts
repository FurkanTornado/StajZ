import type { FindingLocation } from "@stajz/contracts";
import type { RuleValues } from "@stajz/rules";

export const M_RULE_IDS = ["EK1-00", "EK1-09", "EK1-10", "EK1-25"] as const;
export type MRuleId = (typeof M_RULE_IDS)[number];

export const P_RULE_IDS = ["EK1-19", "EK1-20", "EK1-22"] as const;
export type PRuleId = (typeof P_RULE_IDS)[number];

export const INACTIVE_RULE_IDS = ["EK1-23", "EK1-24"] as const;

/**
 * Document-extractable fields. `uploadedAt` is intentionally omitted because
 * untrusted document text must never override the trusted server upload timestamp.
 */
export const EXTRACTABLE_RULE_VALUE_KEYS = [
  "studentNumber",
  "studentName",
  "nationalId",
  "nationality",
  "studentEmail",
  "studentPhone",
  "companyName",
  "companyStampName",
  "activityArea",
  "companyStampActivityArea",
  "companyPhone",
  "companyStampPhone",
  "companyEmail",
  "companyStampEmail",
  "abroadInternship",
  "internshipStart",
  "internshipEnd",
  "saturdayWork",
  "paidInternship",
  "authorityName",
  "authorityStampName",
  "authorityTitle",
  "authorityStampTitle",
  "authorityEmail",
  "authorityStampEmail",
  "authorityPhone",
  "authorityStampPhone",
  "studentApprovalDate",
  "declaredInternshipDays",
] as const satisfies readonly Exclude<keyof RuleValues, "uploadedAt" | "uncertainFields">[];

export const EXTRACTABLE_M_FIELD_KEYS = [
  "documentCodeLabel",
  "documentTitle",
  "employeeCount",
  "engineerInfo",
  "formDocNumber",
  "formFirstPublished",
  "formRevisionDate",
  "formRevisionNo",
  "formPageRef",
] as const;

export const EXTRACTABLE_FIELD_KEYS = [
  ...EXTRACTABLE_RULE_VALUE_KEYS,
  ...EXTRACTABLE_M_FIELD_KEYS,
] as const;

export type ExtractableRuleValueKey = (typeof EXTRACTABLE_RULE_VALUE_KEYS)[number];
export type ExtractableMFieldKey = (typeof EXTRACTABLE_M_FIELD_KEYS)[number];
export type ExtractableFieldKey = (typeof EXTRACTABLE_FIELD_KEYS)[number];

const EXTRACTABLE_SET = new Set<string>(EXTRACTABLE_FIELD_KEYS);

export function isExtractableFieldKey(value: string): value is ExtractableFieldKey {
  return EXTRACTABLE_SET.has(value);
}

export function normalizeLabel(raw: string): string {
  return raw
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("tr-TR");
}

const RAW_LABEL_ENTRIES: readonly (readonly [string, ExtractableFieldKey])[] = [
  // Dot-key style matching synthetic fixture conventions
  ["document.code", "documentCodeLabel"],
  ["document.title", "documentTitle"],
  ["student.number", "studentNumber"],
  ["student.name", "studentName"],
  ["student.national_id", "nationalId"],
  ["student.nationality", "nationality"],
  ["student.email", "studentEmail"],
  ["student.phone", "studentPhone"],
  ["student.approval_date", "studentApprovalDate"],
  ["company.name", "companyName"],
  ["company.stamp.name", "companyStampName"],
  ["company.activity_area", "activityArea"],
  ["company.stamp.activity_area", "companyStampActivityArea"],
  ["company.phone", "companyPhone"],
  ["company.stamp.phone", "companyStampPhone"],
  ["company.email", "companyEmail"],
  ["company.stamp.email", "companyStampEmail"],
  ["company.employee_count", "employeeCount"],
  ["company.engineer_info", "engineerInfo"],
  ["internship.abroad", "abroadInternship"],
  ["internship.start", "internshipStart"],
  ["internship.end", "internshipEnd"],
  ["internship.saturday", "saturdayWork"],
  ["internship.paid", "paidInternship"],
  ["internship.days", "declaredInternshipDays"],
  ["authority.name", "authorityName"],
  ["authority.stamp.name", "authorityStampName"],
  ["authority.title", "authorityTitle"],
  ["authority.stamp.title", "authorityStampTitle"],
  ["authority.email", "authorityEmail"],
  ["authority.stamp.email", "authorityStampEmail"],
  ["authority.phone", "authorityPhone"],
  ["authority.stamp.phone", "authorityStampPhone"],
  ["form.doc_no", "formDocNumber"],
  ["form.first_published", "formFirstPublished"],
  ["form.revision_date", "formRevisionDate"],
  ["form.revision_no", "formRevisionNo"],
  ["form.page_ref", "formPageRef"],

  // Canonical camelCase keys for StructuredExtractionPort interoperability
  ...EXTRACTABLE_FIELD_KEYS.map((key) => [key, key] as const),

  // Turkish form labels
  ["sağ üst ibare", "documentCodeLabel"],
  ["belge kodu", "documentCodeLabel"],
  ["belge başlığı", "documentTitle"],
  ["başlık", "documentTitle"],
  ["öğrenci no", "studentNumber"],
  ["öğrenci numarası", "studentNumber"],
  ["öğrenci adı soyadı", "studentName"],
  ["ad soyad", "studentName"],
  ["t.c. kimlik no", "nationalId"],
  ["tc kimlik no", "nationalId"],
  ["kimlik no", "nationalId"],
  ["uyruk", "nationality"],
  ["öğrenci e-posta", "studentEmail"],
  ["öğrenci e-postası", "studentEmail"],
  ["öğrenci telefon", "studentPhone"],
  ["öğrenci cep telefonu", "studentPhone"],
  ["firma adı", "companyName"],
  ["şirket", "companyName"],
  ["şirket adı", "companyName"],
  ["firma kaşe adı", "companyStampName"],
  ["faaliyet alanı", "activityArea"],
  ["firma kaşe faaliyet", "companyStampActivityArea"],
  ["firma telefon", "companyPhone"],
  ["firma telefonu", "companyPhone"],
  ["firma kaşe telefon", "companyStampPhone"],
  ["firma e-posta", "companyEmail"],
  ["firma e-postası", "companyEmail"],
  ["firma kaşe e-posta", "companyStampEmail"],
  ["çalışan sayısı", "employeeCount"],
  ["firma çalışan sayısı", "employeeCount"],
  ["mühendis sayısı ve alanı", "engineerInfo"],
  ["mühendis sayısı (alan belirtilmesi)", "engineerInfo"],
  ["mühendis sayısı", "engineerInfo"],
  ["yurt dışı stajı", "abroadInternship"],
  ["yurtdışı stajı", "abroadInternship"],
  ["başlama tarihi", "internshipStart"],
  ["staj başlama tarihi", "internshipStart"],
  ["bitiş tarihi", "internshipEnd"],
  ["staj bitiş tarihi", "internshipEnd"],
  ["cumartesi çalışması", "saturdayWork"],
  ["cumartesi çalışma", "saturdayWork"],
  ["ücret", "paidInternship"],
  ["ücret bilgisi", "paidInternship"],
  ["yapacağı staj türü ve gün sayısı", "declaredInternshipDays"],
  ["yetkili adı soyadı", "authorityName"],
  ["yetkili adı", "authorityName"],
  ["yetkili kaşe adı", "authorityStampName"],
  ["görev unvanı", "authorityTitle"],
  ["yetkili görev unvanı", "authorityTitle"],
  ["yetkili kaşe unvan", "authorityStampTitle"],
  ["yetkili e-posta", "authorityEmail"],
  ["yetkili e-postası", "authorityEmail"],
  ["yetkili kaşe e-posta", "authorityStampEmail"],
  ["yetkili telefon", "authorityPhone"],
  ["yetkili telefonu", "authorityPhone"],
  ["yetkili kaşe telefon", "authorityStampPhone"],
  ["öğrenci onay tarihi", "studentApprovalDate"],
  ["onay tarihi", "studentApprovalDate"],
  ["staj türü ve gün sayısı", "declaredInternshipDays"],
  ["staj süresi", "declaredInternshipDays"],
  ["gün sayısı", "declaredInternshipDays"],
  ["doküman no", "formDocNumber"],
  ["ilk yayın", "formFirstPublished"],
  ["ilk yayın tarihi", "formFirstPublished"],
  ["revizyon tarihi", "formRevisionDate"],
  ["revizyon no", "formRevisionNo"],
  ["sayfa", "formPageRef"],
  ["sayfa no", "formPageRef"],
];

export const LABEL_TO_FIELD: ReadonlyMap<string, ExtractableFieldKey> = new Map(
  RAW_LABEL_ENTRIES.map(([label, key]) => [normalizeLabel(label), key]),
);

export type FieldReadingSource = "document_text" | "ocr_text" | "structured_extraction";

export interface FieldReading {
  readonly value: string;
  readonly source: FieldReadingSource;
  readonly location: FindingLocation;
}

export interface FieldConflict {
  readonly field: ExtractableFieldKey;
  readonly readings: readonly FieldReading[];
  readonly reason: string;
}

export type ExtractedFieldValues = Partial<Record<ExtractableFieldKey, string>>;
export type FieldLocationMap = Partial<Record<ExtractableFieldKey, FindingLocation>>;
