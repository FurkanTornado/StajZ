import { findingBlocksSubmission } from "@stajz/contracts";
import type { DocumentReference, Finding, FindingLocation, ResultStatus } from "@stajz/contracts";

export const K_RULE_IDS = [
  "EK1-01",
  "EK1-02",
  "EK1-03",
  "EK1-04",
  "EK1-05",
  "EK1-06",
  "EK1-07",
  "EK1-08",
  "EK1-11",
  "EK1-12",
  "EK1-13",
  "EK1-14",
  "EK1-15",
  "EK1-16",
  "EK1-17",
  "EK1-18",
  "EK1-21",
  "EK1-26",
] as const;
export type KRuleId = (typeof K_RULE_IDS)[number];

export interface RuleProfile {
  readonly id: string;
  readonly version: string;
  readonly studentNumberCode: string;
  readonly studentNumberFirstYear: number;
  readonly requiredInternshipWorkdays: number;
  readonly submissionLeadTimeDays: number;
  readonly submissionLeadTimeUnit?: "calendar" | "business";
  readonly exactSubmissionLeadTimeAllowed?: boolean;
  readonly dependentRuleInputStatus: "uncertain" | "not_applicable";
  readonly allowLowercaseYesNo?: boolean;
  readonly submissionBlockingRuleIds?: readonly string[];
}

export interface InternshipWindow {
  readonly year: number;
  readonly start: string;
  readonly end?: string;
}

export interface RuleCalendar {
  readonly internshipWindows: readonly InternshipWindow[];
  readonly halfDayHolidays?: readonly string[];
  readonly isComplete?: boolean;
}

export interface RuleContext {
  readonly profile: RuleProfile;
  readonly calendar: RuleCalendar;
  readonly holidays: readonly string[];
  readonly evaluationDate: string;
}

export interface RuleValues {
  readonly studentNumber?: string;
  readonly studentName?: string;
  readonly nationalId?: string;
  readonly nationality?: string;
  readonly studentEmail?: string;
  readonly studentPhone?: string;
  readonly companyName?: string;
  readonly companyStampName?: string;
  readonly activityArea?: string;
  readonly companyStampActivityArea?: string;
  readonly companyPhone?: string;
  readonly companyStampPhone?: string;
  readonly companyEmail?: string;
  readonly companyStampEmail?: string;
  readonly abroadInternship?: string;
  readonly internshipStart?: string;
  readonly internshipEnd?: string;
  readonly saturdayWork?: string;
  readonly paidInternship?: string;
  readonly authorityName?: string;
  readonly authorityStampName?: string;
  readonly authorityTitle?: string;
  readonly authorityStampTitle?: string;
  readonly authorityEmail?: string;
  readonly authorityStampEmail?: string;
  readonly authorityPhone?: string;
  readonly authorityStampPhone?: string;
  readonly studentApprovalDate?: string;
  readonly uploadedAt?: string;
  readonly declaredInternshipDays?: string;
  readonly uncertainFields?: readonly (keyof RuleValues)[];
}

export interface RuleInput {
  readonly values: RuleValues;
  readonly document?: DocumentReference;
  readonly fieldLocations?: Partial<Record<keyof RuleValues, FindingLocation>>;
}

export type RuleFunction = (input: RuleInput, context: RuleContext) => Finding;

function documentOf(input: RuleInput): DocumentReference {
  return input.document ?? { id: "synthetic-document", type: "pdf", version: 1 };
}

function validLocationForDocument(
  location: FindingLocation | undefined,
  document: DocumentReference,
): FindingLocation {
  if (location === undefined || location.kind === "document") return { kind: "document" };
  if (location.kind === "page_region") {
    const allowsPage = document.type === "pdf" || document.type === "jpeg" || document.type === "png";
    return allowsPage && location.x + location.width <= 1 && location.y + location.height <= 1
      ? location
      : { kind: "document" };
  }
  if ("textRange" in location && location.textRange !== undefined && location.textRange.end <= location.textRange.start) {
    return { kind: "document" };
  }
  if (location.kind === "xlsx_cell") return document.type === "xlsx" ? location : { kind: "document" };
  if (location.kind === "docx_paragraph" || location.kind === "docx_table_cell") {
    return document.type === "docx" ? location : { kind: "document" };
  }
  return { kind: "document" };
}

function pickLocation(input: RuleInput, fields: readonly (keyof RuleValues)[]): FindingLocation {
  const document = documentOf(input);
  for (const field of fields) {
    const candidate = input.fieldLocations?.[field];
    if (candidate !== undefined) return validLocationForDocument(candidate, document);
  }
  return { kind: "document" };
}

function result(
  ruleId: KRuleId,
  input: RuleInput,
  context: RuleContext,
  status: ResultStatus,
  explanation: string,
  expected?: string,
  observed?: string,
  location?: FindingLocation,
): Finding {
  const document = documentOf(input);
  const resolvedLocation = validLocationForDocument(location, document);
  return {
    id: `${document.id}:${document.version}:${ruleId}`,
    ruleId,
    ruleVersion: context.profile.version,
    document,
    status,
    sourceType: "deterministic_rule",
    blocksSubmission: findingBlocksSubmission({
      id: `${document.id}:${document.version}:${ruleId}`, ruleId, ruleVersion: context.profile.version, document,
      status, sourceType: "deterministic_rule", blocksSubmission: false, explanation, location: resolvedLocation,
    }, context.profile.submissionBlockingRuleIds ?? []),
    explanation,
    location: resolvedLocation,
    ...(expected === undefined ? {} : { expected }),
    ...(observed === undefined ? {} : { observed }),
  };
}

function isUncertain(input: RuleInput, field: keyof RuleValues): boolean {
  return input.values.uncertainFields?.includes(field) ?? false;
}

function blank(value: string | undefined): boolean {
  if (value === undefined) return true;
  return ["", "-", "—", "yok"].includes(value.trim().toLocaleLowerCase("tr-TR"));
}

function simpleEmail(value: string | undefined): boolean {
  if (blank(value) || value === undefined || /\s/.test(value)) return false;
  const parts = value.split("@");
  if (parts.length !== 2) return false;
  const user = parts[0];
  const domain = parts[1];
  if (user === undefined || user === "" || domain === undefined || domain === "") return false;
  return domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
}

function validPhone(value: string): boolean {
  let normalized = value.trim().replace(/[\s()\-]/g, "");
  if (normalized.startsWith("+90")) normalized = normalized.slice(3);
  else if (normalized.startsWith("90") && normalized.length === 12) normalized = normalized.slice(2);
  if (normalized.startsWith("0")) normalized = normalized.slice(1);
  if (!/^\d+$/.test(normalized)) return false;
  return /^[2345]\d{9}$/.test(normalized) || /^850\d{7}$/.test(normalized) || /^444\d{4}$/.test(normalized);
}

function oneOrMoreValidPhones(value: string | undefined): boolean {
  if (blank(value) || value === undefined) return false;
  const candidates = value.split(/[;,/\r\n]+|\s+-\s+/).filter(Boolean);
  return validPhone(value) || candidates.some((candidate) => validPhone(candidate));
}

function isYesNo(value: string | undefined): boolean {
  return value !== undefined && ["E", "H", "Evet", "Hayır"].includes(value.trim());
}

function boolIsYes(value: string | undefined, allowLowercase: boolean | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim();
  if (normalized === "E" || normalized === "Evet") return true;
  if (normalized === "H" || normalized === "Hayır") return false;
  if (allowLowercase === true && normalized === "e") return true;
  if (allowLowercase === true && normalized === "h") return false;
  return undefined;
}

const monthNumbers = new Map<string, number>([
  ["ocak", 1], ["şubat", 2], ["subat", 2], ["mart", 3], ["nisan", 4],
  ["mayıs", 5], ["mayis", 5], ["haziran", 6], ["temmuz", 7], ["ağustos", 8],
  ["agustos", 8], ["eylül", 9], ["eylul", 9], ["ekim", 10], ["kasım", 11],
  ["kasim", 11], ["aralık", 12], ["aralik", 12],
]);

function dayNumber(year: number, month: number, day: number): number | undefined {
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const milliseconds = Date.UTC(year, month - 1, day);
  const date = new Date(milliseconds);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return milliseconds / 86_400_000;
}

function parseDate(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const numeric = value.trim().match(/^(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})[./-](\d{1,2})[./-](\d{4}))$/);
  if (numeric !== null) {
    if (numeric[1] !== undefined) return dayNumber(Number(numeric[1]), Number(numeric[2]), Number(numeric[3]));
    return dayNumber(Number(numeric[6]), Number(numeric[5]), Number(numeric[4]));
  }
  const words = value.trim().toLocaleLowerCase("tr-TR").match(/^(\d{1,2})\s+([a-zçğıöşü]+)\s+(\d{4})$/u);
  if (words === null) return undefined;
  const month = monthNumbers.get(words[2] ?? "");
  return month === undefined ? undefined : dayNumber(Number(words[3]), month, Number(words[1]));
}

function parseFormDate(value: string | undefined): number | undefined {
  if (value === undefined || /^\d{4}-\d{1,2}-\d{1,2}$/.test(value.trim())) return undefined;
  return parseDate(value);
}

function parseSystemDate(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (value.includes("T")) return parseIstanbulTimestamp(value);
  const iso = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return iso ? dayNumber(Number(iso[1]), Number(iso[2]), Number(iso[3])) : undefined;
}

function parseIstanbulTimestamp(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return undefined;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(timestamp));
  const part = (type: string) => parts.find((item) => item.type === type)?.value;
  const year = part("year"); const month = part("month"); const day = part("day");
  return year && month && day ? dayNumber(Number(year), Number(month), Number(day)) : undefined;
}

function dateYear(day: number): number {
  return new Date(day * 86_400_000).getUTCFullYear();
}

function emailFinding(
  ruleId: "EK1-08" | "EK1-17",
  input: RuleInput,
  context: RuleContext,
  field: "companyEmail" | "authorityEmail",
  stampField: "companyStampEmail" | "authorityStampEmail",
): Finding {
  const value = input.values[field];
  const stamped = input.values[stampField];
  const loc = blank(value) && (!blank(stamped) || isUncertain(input, stampField))
    ? pickLocation(input, [stampField, field])
    : pickLocation(input, [field, stampField]);
  if (isUncertain(input, field) || (blank(value) && isUncertain(input, stampField))) {
    return result(ruleId, input, context, "uncertain", "E-posta alanı güvenle okunamadı.", "Geçerli e-posta", value, loc);
  }
  const ok = blank(value) ? simpleEmail(stamped) : simpleEmail(value);
  return result(ruleId, input, context, ok ? "pass" : "issue", ok ? "E-posta biçimi uygun." : "Geçerli e-posta bulunamadı.", "Geçerli e-posta", value ?? stamped, loc);
}

function contactPhoneFinding(
  ruleId: "EK1-07" | "EK1-18",
  input: RuleInput,
  context: RuleContext,
  field: "companyPhone" | "authorityPhone",
  stampField: "companyStampPhone" | "authorityStampPhone",
): Finding {
  const value = input.values[field];
  const stampValue = input.values[stampField];
  const loc = blank(value) && (!blank(stampValue) || isUncertain(input, stampField))
    ? pickLocation(input, [stampField, field])
    : pickLocation(input, [field, stampField]);
  if (isUncertain(input, field) || (blank(value) && isUncertain(input, stampField))) {
    return result(ruleId, input, context, "uncertain", "Telefon alanı güvenle okunamadı.", "Kural profiline uygun telefon", value, loc);
  }

  if (blank(value)) {
    const exceptionPass = oneOrMoreValidPhones(stampValue);
    return result(ruleId, input, context, exceptionPass ? "pass" : "issue", exceptionPass ? "Telefon kaşe istisnasıyla bulundu." : "Geçerli telefon bulunamadı.", "Kural profiline uygun telefon", stampValue, loc);
  }

  const enteredValue = value ?? "";
  const valid = oneOrMoreValidPhones(enteredValue);
  if (ruleId === "EK1-18" && !valid && /^(?:dahili\s*)?\d{1,6}$/iu.test(enteredValue.trim())) {
    const knownCompanyPhone = !isUncertain(input, "companyPhone") && oneOrMoreValidPhones(input.values.companyPhone);
    const knownStampPhone = !isUncertain(input, "companyStampPhone") && oneOrMoreValidPhones(input.values.companyStampPhone);
    if ((isUncertain(input, "companyPhone") || isUncertain(input, "companyStampPhone")) && !knownCompanyPhone && !knownStampPhone) {
      return result(ruleId, input, context, "uncertain", "Dahili numarayı doğrulamak için firma telefonu belirsiz.", "Firma telefonu ve dahili numara", enteredValue, loc);
    }
    const companyPhoneExists = knownCompanyPhone || knownStampPhone;
    return result(ruleId, input, context, companyPhoneExists ? "pass" : "issue", companyPhoneExists ? "Dahili numara firma telefonu ile birlikte verildi." : "Dahili numara için firma telefonu yok.", "Firma telefonu veya geçerli yetkili telefonu", value, loc);
  }
  return result(ruleId, input, context, valid ? "pass" : "issue", valid ? "Telefon biçimi uygun." : "Telefon biçimi uygun değil.", "Kural profiline uygun telefon", enteredValue, loc);
}

function isTurkishLetters(value: string): boolean {
  return /^\p{Script=Latin}+$/u.test(value.normalize("NFC"));
}

function validPersonName(value: string | undefined, allowTitles: boolean): boolean {
  if (blank(value) || value === undefined) return false;
  let normalized = value.normalize("NFC").trim();
  if (allowTitles) {
    normalized = normalized.replace(/^(?:(?:[A-Za-zÇĞİÖŞÜçğıöşü]{1,8})\.\s*)+/u, "");
  }
  const words = normalized.split(/ +/);
  if (words.length < 2 || words.some((word) => word === "")) return false;
  return words.every((word) => {
    if (allowTitles && /^\p{Script=Latin}\.$/u.test(word.normalize("NFC"))) return true;
    return word.length >= 2 && isTurkishLetters(word);
  });
}

function taxIdValid(value: string): boolean {
  if (!/^\d{11}$/.test(value) || value[0] === "0") return false;
  const digits = [...value].map(Number);
  const odd = (digits[0] ?? 0) + (digits[2] ?? 0) + (digits[4] ?? 0) + (digits[6] ?? 0) + (digits[8] ?? 0);
  const even = (digits[1] ?? 0) + (digits[3] ?? 0) + (digits[5] ?? 0) + (digits[7] ?? 0);
  const tenth = ((odd * 7 - even) % 10 + 10) % 10;
  const firstTenSum = digits.slice(0, 10).reduce((sum, digit) => sum + digit, 0);
  return digits[9] === tenth && digits[10] === firstTenSum % 10;
}

function parseYesNoFinding(
  ruleId: "EK1-11" | "EK1-13" | "EK1-14",
  input: RuleInput,
  context: RuleContext,
  field: "abroadInternship" | "saturdayWork" | "paidInternship",
): Finding {
  const value = input.values[field];
  const loc = pickLocation(input, [field]);
  if (isUncertain(input, field)) return result(ruleId, input, context, "uncertain", "E/H alanı güvenle okunamadı.", "E, H, Evet veya Hayır", value, loc);
  if ((value?.trim() === "e" || value?.trim() === "h") && context.profile.allowLowercaseYesNo === undefined) {
    return result(ruleId, input, context, "uncertain", "Küçük harf E/H için profil kararı tanımlanmamış.", "Profilde belirlenen E/H yazımı", value, loc);
  }
  if ((value?.trim() === "e" || value?.trim() === "h") && context.profile.allowLowercaseYesNo === true) {
    return result(ruleId, input, context, "pass", "Profil küçük harf E/H kullanımını kabul ediyor.", "Profilde izin verilen E/H yazımı", value, loc);
  }
  const valid = isYesNo(value);
  return result(ruleId, input, context, valid ? "pass" : "issue", valid ? "E/H değeri geçerli." : "E/H değeri eksik veya geçersiz.", "E, H, Evet veya Hayır", value, loc);
}

function businessDaysBetween(start: number, end: number, holidays: ReadonlySet<number>, saturdayCounts = false): number {
  let count = 0;
  for (let day = start + 1; day < end; day += 1) {
    const weekday = new Date(day * 86_400_000).getUTCDay();
    if (weekday === 0 || (weekday === 6 && !saturdayCounts) || holidays.has(day)) continue;
    count += 1;
  }
  return count;
}

function dayDifference(start: number, end: number): number {
  return end - start;
}

function rule01(input: RuleInput, context: RuleContext): Finding {
  const value = input.values.studentNumber;
  const loc = pickLocation(input, ["studentNumber"]);
  if (isUncertain(input, "studentNumber")) return result("EK1-01", input, context, "uncertain", "Öğrenci numarası güvenle okunamadı.", "12 haneli öğrenci numarası", value, loc);
  if (value === undefined || !/^\d{12}$/.test(value)) return result("EK1-01", input, context, "issue", "Öğrenci numarası 12 rakam olmalı.", "YYYY + profil kodu + 3 rakam", value, loc);
  const entryYear = Number(value.slice(0, 4));
  const evalDay = parseDate(context.evaluationDate);
  if (evalDay === undefined) return result("EK1-01", input, context, "uncertain", "Değerlendirme günü geçerli değil.", "Geçerli değerlendirme günü", context.evaluationDate, loc);
  const upperYear = dateYear(evalDay);
  const valid = value.slice(4, 9) === context.profile.studentNumberCode && entryYear >= context.profile.studentNumberFirstYear && entryYear <= upperYear;
  return result("EK1-01", input, context, valid ? "pass" : "issue", valid ? "Öğrenci numarası profil biçimine uyuyor." : "Öğrenci numarası profil biçimine uymuyor.", `YYYY${context.profile.studentNumberCode}NNN`, value, loc);
}

function rule02(input: RuleInput, context: RuleContext): Finding {
  const value = input.values.studentName;
  const loc = pickLocation(input, ["studentName"]);
  if (isUncertain(input, "studentName")) return result("EK1-02", input, context, "uncertain", "Ad alanı güvenle okunamadı.", "En az iki, harflerden oluşan sözcük", value, loc);
  const normalized = value?.normalize("NFC").trim();
  const words = normalized?.split(/ +/) ?? [];
  const valid = words.length >= 2 && words.every((word) => word.length >= 2 && isTurkishLetters(word));
  return result("EK1-02", input, context, valid ? "pass" : "issue", valid ? "Ad biçimi kaynak koşullarına uyuyor." : "Ad biçimi kaynak koşullarına uymuyor.", "En az iki sözcük; yalnız harf ve boşluk", value, loc);
}

function rule03(input: RuleInput, context: RuleContext): Finding {
  const value = input.values.nationalId;
  const loc = pickLocation(input, ["nationalId"]);
  if (isUncertain(input, "nationalId")) return result("EK1-03", input, context, "uncertain", "Kimlik numarası güvenle okunamadı.", "Geçerli 11 haneli numara", value, loc);
  const match = value?.trim().match(/^(\d{11})(?:\s*\/\s*([\p{L}. ]+))?$/u);
  const digits = match?.[1];
  const suffixNationality = match?.[2]?.replace(/[.\s]/g, "");
  const nationality = !blank(input.values.nationality) ? input.values.nationality : suffixNationality;
  if (digits !== undefined && digits.startsWith("99") && taxIdValid(digits) && blank(suffixNationality) && isUncertain(input, "nationality")) {
    return result("EK1-03", input, context, "uncertain", "99 ile başlayan numarada uyruk alanı güvenle okunamadı.", "Uyruk", input.values.nationality, pickLocation(input, ["nationality", "nationalId"]));
  }
  const missingNationality = digits !== undefined && digits.startsWith("99") && taxIdValid(digits) && blank(nationality);
  const valid = digits !== undefined && taxIdValid(digits) && (!digits.startsWith("99") || !blank(nationality));
  return result("EK1-03", input, context, valid ? "pass" : "issue", valid ? "Kimlik numarası biçim kontrolünden geçti." : "Kimlik numarası biçim kontrolünden geçmedi.", "Geçerli 11 haneli numara", value, missingNationality ? pickLocation(input, ["nationality", "nationalId"]) : loc);
}

function rule04(input: RuleInput, context: RuleContext): Finding {
  const { studentEmail, studentPhone } = input.values;
  const emailUncertain = isUncertain(input, "studentEmail");
  const phoneUncertain = isUncertain(input, "studentPhone");
  if (emailUncertain || phoneUncertain) {
    const loc = emailUncertain ? pickLocation(input, ["studentEmail", "studentPhone"]) : pickLocation(input, ["studentPhone", "studentEmail"]);
    return result("EK1-04", input, context, "uncertain", "Öğrenci iletişim alanı güvenle okunamadı.", "E-posta ve cep telefonu", `${studentEmail ?? ""} ${studentPhone ?? ""}`.trim(), loc);
  }
  const phoneDigits = studentPhone?.trim().replace(/[\s()\-]/g, "").replace(/^\+?90/, "").replace(/^0/, "") ?? "";
  const emailValid = simpleEmail(studentEmail);
  const phoneValid = /^5\d{9}$/.test(phoneDigits);
  const valid = emailValid && phoneValid;
  const loc = !emailValid ? pickLocation(input, ["studentEmail", "studentPhone"]) : !phoneValid ? pickLocation(input, ["studentPhone", "studentEmail"]) : pickLocation(input, ["studentEmail", "studentPhone"]);
  return result("EK1-04", input, context, valid ? "pass" : "issue", valid ? "E-posta ve cep telefonu biçimleri uygun." : "E-posta veya cep telefonu biçimi uygun değil.", "Geçerli e-posta ve 5 ile başlayan 10 haneli cep telefonu", `${studentEmail ?? ""} ${studentPhone ?? ""}`.trim(), loc);
}

function rule05(input: RuleInput, context: RuleContext): Finding {
  const value = input.values.companyName;
  const stamp = input.values.companyStampName;
  const loc = blank(value) && (!blank(stamp) || isUncertain(input, "companyStampName")) ? pickLocation(input, ["companyStampName", "companyName"]) : pickLocation(input, ["companyName", "companyStampName"]);
  if (isUncertain(input, "companyName") || (blank(value) && isUncertain(input, "companyStampName"))) return result("EK1-05", input, context, "uncertain", "Firma adı güvenle okunamadı.", "Dolu alan veya firma adı taşıyan kaşe", value, loc);
  const valid = !blank(value) || !blank(stamp);
  return result("EK1-05", input, context, valid ? "pass" : "issue", valid ? "Firma adı mevcut." : "Firma adı bulunamadı.", "Firma adı", value ?? stamp, loc);
}

function rule06(input: RuleInput, context: RuleContext): Finding {
  const value = input.values.activityArea;
  const stamp = input.values.companyStampActivityArea;
  const loc = blank(value) && (!blank(stamp) || isUncertain(input, "companyStampActivityArea")) ? pickLocation(input, ["companyStampActivityArea", "activityArea"]) : pickLocation(input, ["activityArea", "companyStampActivityArea"]);
  if (isUncertain(input, "activityArea") || (blank(value) && isUncertain(input, "companyStampActivityArea"))) return result("EK1-06", input, context, "uncertain", "Faaliyet alanı güvenle okunamadı.", "Dolu alan veya kaşede faaliyet bilgisi", value, loc);
  const valid = !blank(value) || !blank(stamp);
  return result("EK1-06", input, context, valid ? "pass" : "issue", valid ? "Faaliyet alanı mevcut." : "Faaliyet alanı bulunamadı.", "Faaliyet alanı", value ?? stamp, loc);
}

function rule07(input: RuleInput, context: RuleContext): Finding {
  return contactPhoneFinding("EK1-07", input, context, "companyPhone", "companyStampPhone");
}

function rule08(input: RuleInput, context: RuleContext): Finding {
  return emailFinding("EK1-08", input, context, "companyEmail", "companyStampEmail");
}

function rule11(input: RuleInput, context: RuleContext): Finding {
  return parseYesNoFinding("EK1-11", input, context, "abroadInternship");
}

function rule12(input: RuleInput, context: RuleContext): Finding {
  const { internshipStart, internshipEnd } = input.values;
  const startUncertain = isUncertain(input, "internshipStart");
  const endUncertain = isUncertain(input, "internshipEnd");
  if (startUncertain || endUncertain) {
    const loc = startUncertain ? pickLocation(input, ["internshipStart", "internshipEnd"]) : pickLocation(input, ["internshipEnd", "internshipStart"]);
    return result("EK1-12", input, context, "uncertain", "Staj tarihi güvenle okunamadı.", "İki geçerli tarih; başlangıç bitişten önce", `${internshipStart ?? ""}/${internshipEnd ?? ""}`, loc);
  }
  const start = parseFormDate(internshipStart);
  const end = parseFormDate(internshipEnd);
  const valid = start !== undefined && end !== undefined && start < end;
  const loc = start !== undefined && end === undefined ? pickLocation(input, ["internshipEnd", "internshipStart"]) : pickLocation(input, ["internshipStart", "internshipEnd"]);
  return result("EK1-12", input, context, valid ? "pass" : "issue", valid ? "Staj tarihleri geçerli ve sıralı." : "Staj tarihleri eksik, geçersiz veya sırasız.", "Başlangıç < bitiş", `${internshipStart ?? ""}/${internshipEnd ?? ""}`, loc);
}

function rule13(input: RuleInput, context: RuleContext): Finding {
  return parseYesNoFinding("EK1-13", input, context, "saturdayWork");
}

function rule14(input: RuleInput, context: RuleContext): Finding {
  return parseYesNoFinding("EK1-14", input, context, "paidInternship");
}

function rule15(input: RuleInput, context: RuleContext): Finding {
  const value = input.values.authorityName;
  const stamped = input.values.authorityStampName;
  const loc = blank(value) && (!blank(stamped) || isUncertain(input, "authorityStampName")) ? pickLocation(input, ["authorityStampName", "authorityName"]) : pickLocation(input, ["authorityName", "authorityStampName"]);
  if (isUncertain(input, "authorityName") || (blank(value) && isUncertain(input, "authorityStampName"))) return result("EK1-15", input, context, "uncertain", "Yetkili adı güvenle okunamadı.", "İsim veya isim kaşesi", value, loc);
  const candidate = blank(value) ? stamped : value;
  const valid = validPersonName(candidate, true);
  return result("EK1-15", input, context, valid ? "pass" : "issue", valid ? "Yetkili adı biçimi uygun." : "Yetkili adı biçimi uygun değil.", "En az iki ad sözcüğü; izinli unvan/baş harfler", candidate, loc);
}

function rule16(input: RuleInput, context: RuleContext): Finding {
  const value = input.values.authorityTitle;
  const stamp = input.values.authorityStampTitle;
  const loc = blank(value) && (!blank(stamp) || isUncertain(input, "authorityStampTitle")) ? pickLocation(input, ["authorityStampTitle", "authorityTitle"]) : pickLocation(input, ["authorityTitle", "authorityStampTitle"]);
  if (isUncertain(input, "authorityTitle") || (blank(value) && isUncertain(input, "authorityStampTitle"))) return result("EK1-16", input, context, "uncertain", "Yetkili unvanı güvenle okunamadı.", "Dolu unvan alanı veya kaşedeki unvan", value, loc);
  const valid = !blank(value) || !blank(stamp);
  return result("EK1-16", input, context, valid ? "pass" : "issue", valid ? "Yetkili unvanı mevcut." : "Yetkili unvanı bulunamadı.", "Görev unvanı", value ?? stamp, loc);
}

function rule17(input: RuleInput, context: RuleContext): Finding {
  return emailFinding("EK1-17", input, context, "authorityEmail", "authorityStampEmail");
}

function rule18(input: RuleInput, context: RuleContext): Finding {
  return contactPhoneFinding("EK1-18", input, context, "authorityPhone", "authorityStampPhone");
}

function rule21(input: RuleInput, context: RuleContext): Finding {
  const approval = input.values.studentApprovalDate;
  const uploadedAt = input.values.uploadedAt ?? context.evaluationDate;
  const startText = input.values.internshipStart;
  const approvalUncertain = isUncertain(input, "studentApprovalDate");
  const startUncertain = isUncertain(input, "internshipStart");
  if (approvalUncertain || startUncertain) {
    const loc = approvalUncertain ? pickLocation(input, ["studentApprovalDate", "internshipStart"]) : pickLocation(input, ["internshipStart", "studentApprovalDate"]);
    return result("EK1-21", input, context, "uncertain", "Onay veya staj başlangıç tarihi güvenle okunamadı.", "Onay ve yükleme tarihi geçerli; yükleme en az 20 gün önce", `${approval ?? ""}/${uploadedAt}/${startText ?? ""}`, loc);
  }
  const approvalDay = parseFormDate(approval);
  const uploadDay = parseSystemDate(uploadedAt);
  const startDay = parseFormDate(startText);
  if (uploadDay === undefined) return result("EK1-21", input, context, "uncertain", "Sistem yükleme zamanı eksik veya bozuk.", "Güvenilir sistem yükleme zamanı", uploadedAt, { kind: "document" });
  if (approvalDay === undefined || startDay === undefined) {
    const loc = approvalDay === undefined ? pickLocation(input, ["studentApprovalDate", "internshipStart"]) : pickLocation(input, ["internshipStart", "studentApprovalDate"]);
    return result("EK1-21", input, context, "issue", "Onay veya başlangıç form tarihi eksik/geçersiz.", "Geçerli form tarihi", `${approval ?? ""}/${startText ?? ""}`, loc);
  }
  const approvalLoc = pickLocation(input, ["studentApprovalDate", "internshipStart"]);
  if (approvalDay > uploadDay) return result("EK1-21", input, context, "issue", "Onay tarihi yüklemeden sonra.", "Onay tarihi ≤ yükleme tarihi", approval, approvalLoc);

  const calendarDays = dayDifference(uploadDay, startDay);
  const holidayDays = new Set(context.holidays.map(parseDate).filter((day): day is number => day !== undefined));
  const businessDays = businessDaysBetween(uploadDay, startDay, holidayDays);
  let enough: boolean | undefined;
  if (context.profile.submissionLeadTimeUnit === "calendar") {
    if (calendarDays === context.profile.submissionLeadTimeDays && context.profile.exactSubmissionLeadTimeAllowed === undefined) {
      return result("EK1-21", input, context, "uncertain", "Tam gün sınırı profil kararı bekliyor.", `${context.profile.submissionLeadTimeDays} takvim günü`, String(calendarDays), approvalLoc);
    }
    enough = calendarDays > context.profile.submissionLeadTimeDays ||
      (calendarDays === context.profile.submissionLeadTimeDays && context.profile.exactSubmissionLeadTimeAllowed === true);
  } else if (context.profile.submissionLeadTimeUnit === "business") {
    if (businessDays === context.profile.submissionLeadTimeDays && context.profile.exactSubmissionLeadTimeAllowed === undefined) {
      return result("EK1-21", input, context, "uncertain", "Tam iş günü sınırı profil kararı bekliyor.", `${context.profile.submissionLeadTimeDays} iş günü`, String(businessDays), approvalLoc);
    }
    enough = businessDays > context.profile.submissionLeadTimeDays ||
      (businessDays === context.profile.submissionLeadTimeDays && context.profile.exactSubmissionLeadTimeAllowed === true);
  } else {
    const meetsLeadTime = (days: number): boolean | undefined => {
      if (days > context.profile.submissionLeadTimeDays) return true;
      if (days < context.profile.submissionLeadTimeDays) return false;
      return context.profile.exactSubmissionLeadTimeAllowed;
    };
    const calendarEnough = meetsLeadTime(calendarDays);
    const businessEnough = meetsLeadTime(businessDays);
    if (calendarEnough === undefined || businessEnough === undefined) {
      return result("EK1-21", input, context, "uncertain", "Gün birimi veya tam gün sınırı açık profil kararı bekliyor.", `En az ${context.profile.submissionLeadTimeDays} gün`, `${calendarDays} takvim / ${businessDays} iş günü`, approvalLoc);
    }
    if (calendarEnough !== businessEnough) return result("EK1-21", input, context, "uncertain", "Gün türü açık profil kararı bekliyor.", `En az ${context.profile.submissionLeadTimeDays} gün`, `${calendarDays} takvim / ${businessDays} iş günü`, approvalLoc);
    enough = calendarEnough;
  }
  return result("EK1-21", input, context, enough ? "pass" : "issue", enough ? "Yükleme süresi koşulu sağlandı." : "Yükleme başlangıçtan yeterince önce değil.", `En az ${context.profile.submissionLeadTimeDays} gün önce`, `${calendarDays} takvim / ${businessDays} iş günü`, approvalLoc);
}

function dependentInputStatus(context: RuleContext): "uncertain" | "not_applicable" {
  return context.profile.dependentRuleInputStatus;
}

function rule26(input: RuleInput, context: RuleContext): Finding {
  const { internshipStart, internshipEnd, saturdayWork, declaredInternshipDays } = input.values;
  if (context.calendar.isComplete === false) {
    return result("EK1-26", input, context, "uncertain", "Kural setindeki takvim kaydı eksik veya bozuk.", "Geçerli ve eksiksiz kural seti takvimi", `${internshipStart ?? ""}–${internshipEnd ?? ""}`, pickLocation(input, ["internshipStart", "internshipEnd", "declaredInternshipDays"]));
  }
  const dependencyFields = ["internshipStart", "internshipEnd", "saturdayWork"] as const;
  const uncertainDependency = dependencyFields.find((field) => isUncertain(input, field));
  if (uncertainDependency !== undefined) {
    return result("EK1-26", input, context, "uncertain", "Bağımlı alanlardan biri güvenle okunamadı.", `Tam ${context.profile.requiredInternshipWorkdays} iş günü`, `${internshipStart ?? ""}/${internshipEnd ?? ""}/${saturdayWork ?? ""}`, pickLocation(input, [uncertainDependency, "internshipStart", "internshipEnd", "declaredInternshipDays"]));
  }
  const start = parseFormDate(internshipStart);
  const end = parseFormDate(internshipEnd);
  const saturdayCounts = boolIsYes(saturdayWork, context.profile.allowLowercaseYesNo);
  if (start === undefined || end === undefined || start >= end || saturdayCounts === undefined) {
    const status = dependentInputStatus(context);
    const loc = start === undefined
      ? pickLocation(input, ["internshipStart", "internshipEnd", "saturdayWork", "declaredInternshipDays"])
      : end === undefined || start >= end
        ? pickLocation(input, ["internshipEnd", "internshipStart", "saturdayWork", "declaredInternshipDays"])
        : pickLocation(input, ["saturdayWork", "internshipStart", "internshipEnd", "declaredInternshipDays"]);
    return result("EK1-26", input, context, status, "Bağımlı tarih veya E/H girdisi değerlendirmeye uygun değil.", "Profilde belirlenen bağımlı girdi davranışı", `${internshipStart ?? ""}/${internshipEnd ?? ""}/${saturdayWork ?? ""}`, loc);
  }
  const daysLoc = pickLocation(input, ["declaredInternshipDays", "internshipStart", "internshipEnd"]);
  if (isUncertain(input, "declaredInternshipDays")) return result("EK1-26", input, context, "uncertain", "Formdaki gün sayısı okunamadı.", String(context.profile.requiredInternshipWorkdays), declaredInternshipDays, daysLoc);
  const dayMatches = declaredInternshipDays?.normalize("NFC").match(/\d+(?=\s*(?:iş\s+)?gün)/giu);
  const declared = dayMatches?.at(-1);
  if (declared === undefined || Number(declared) !== context.profile.requiredInternshipWorkdays) {
    return result("EK1-26", input, context, "issue", "Formdaki gün sayısı profilin istediği değere eşit değil.", String(context.profile.requiredInternshipWorkdays), declaredInternshipDays, daysLoc);
  }

  const rangeLoc = pickLocation(input, ["internshipStart", "internshipEnd", "declaredInternshipDays"]);
  const year = dateYear(start);
  const window = context.calendar.internshipWindows.find((candidate) => candidate.year === year);
  if (window === undefined || dateYear(end) !== year) {
    return result("EK1-26", input, context, "uncertain", "Bu tarih aralığı için tam akademik takvim yok.", "Yayımlanmış takvim penceresi", `${internshipStart}/${internshipEnd}`, rangeLoc);
  }
  const windowStart = parseDate(window.start);
  const windowEnd = window.end === undefined ? undefined : parseDate(window.end);
  if (windowStart === undefined || start < windowStart || windowEnd !== undefined && (end > windowEnd || end === undefined)) {
    return result("EK1-26", input, context, "issue", "Staj aralığı takvimde izin verilen pencerenin dışında.", `${window.start}–${window.end ?? "?"}`, `${internshipStart}–${internshipEnd}`, rangeLoc);
  }
  if (windowEnd === undefined) {
    return result("EK1-26", input, context, "uncertain", `${year} yaz stajı için son tarih henüz yayımlanmadı; komisyon kontrol edecek.`, "Tam akademik takvim penceresi", `${internshipStart}–${internshipEnd}`, rangeLoc);
  }

  const holidays = new Set(context.holidays.map(parseDate).filter((day): day is number => day !== undefined));
  const halfDayHolidays = new Set((context.calendar.halfDayHolidays ?? []).map(parseDate).filter((day): day is number => day !== undefined));
  let workdays = 0;
  let halfDays = 0;
  for (let day = start; day <= end; day += 1) {
    const weekday = new Date(day * 86_400_000).getUTCDay();
    if (weekday === 0 || weekday === 6 && !saturdayCounts || holidays.has(day)) continue;
    if (halfDayHolidays.has(day)) halfDays += 1;
    else workdays += 1;
  }
  const withHalfDays = workdays + halfDays;
  const withoutHalfDays = workdays;
  const validWithHalfDays = withHalfDays === context.profile.requiredInternshipWorkdays;
  const validWithoutHalfDays = withoutHalfDays === context.profile.requiredInternshipWorkdays;
  if (validWithHalfDays !== validWithoutHalfDays) {
    return result("EK1-26", input, context, "uncertain", "Sonuç 28 Ekim yarım gününün hesabına bağlı; AK-03 kararı bekleniyor.", `${context.profile.requiredInternshipWorkdays} iş günü`, `${withoutHalfDays}–${withHalfDays} iş günü`, rangeLoc);
  }
  return result("EK1-26", input, context, validWithHalfDays ? "pass" : "issue", validWithHalfDays ? "Staj gün sayısı ve takvim aralığı uygun." : "Staj iş günü sayısı profil değerine eşit değil.", `${context.profile.requiredInternshipWorkdays} iş günü`, `${withHalfDays} iş günü`, rangeLoc);
}

export const rules: Readonly<Record<KRuleId, RuleFunction>> = {
  "EK1-01": rule01,
  "EK1-02": rule02,
  "EK1-03": rule03,
  "EK1-04": rule04,
  "EK1-05": rule05,
  "EK1-06": rule06,
  "EK1-07": rule07,
  "EK1-08": rule08,
  "EK1-11": rule11,
  "EK1-12": rule12,
  "EK1-13": rule13,
  "EK1-14": rule14,
  "EK1-15": rule15,
  "EK1-16": rule16,
  "EK1-17": rule17,
  "EK1-18": rule18,
  "EK1-21": rule21,
  "EK1-26": rule26,
};

export function evaluateRule(ruleId: KRuleId, input: RuleInput, context: RuleContext): Finding {
  return rules[ruleId](input, context);
}
