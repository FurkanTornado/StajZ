import type { TaskProfile } from "@stajz/ai-core";
import { isAiExecution, isFinding } from "@stajz/contracts";
import type { AiExecution, DocumentReference, Finding, FindingLocation, ResultStatus } from "@stajz/contracts";
import {
  M_RULE_IDS,
  P_RULE_IDS,
  type ExtractableFieldKey,
  type MRuleId,
  type PRuleId,
} from "./field-catalog.js";
import { sanitizeLocationForDocument, type FieldExtractionResult } from "./field-extractor.js";

const VISUAL_DISCLAIMER = "Görsel bulgu insan incelemesini destekler, sahtecilik kararı değildir; belgeler arası imza/kaşe karşılaştırması kapsam dışıdır.";

const P_RULE_SET = new Set<string>(P_RULE_IDS);

export function disabledAiExecution(taskProfileId: string, taskProfileVersion: string): AiExecution {
  return {
    mode: "disabled",
    isMock: false,
    providerId: null,
    modelId: null,
    modelVersion: null,
    taskProfileId,
    taskProfileVersion,
  };
}

export function isTrustedExecution(execution: unknown, profile: TaskProfile): execution is AiExecution {
  if (!isAiExecution(execution)) return false;
  if (execution.taskProfileId !== profile.id || execution.taskProfileVersion !== profile.version) return false;
  if (execution.providerId !== profile.providerId || execution.modelId !== profile.modelId) return false;
  // Never permit a mock profile response to drop its mock label.
  if (profile.providerId === "mock" && (execution.mode !== "mock" || !execution.isMock)) return false;
  return true;
}

export function systemTechnicalErrorFinding(
  ruleId: string,
  ruleVersion: string,
  document: DocumentReference,
  explanation: string,
  location: FindingLocation = { kind: "document" },
  aiExecution?: AiExecution,
): Finding {
  return {
    id: `${document.id}:${document.version}:${ruleId}`,
    ruleId,
    ruleVersion,
    document,
    status: "technical_error",
    sourceType: "system",
    blocksSubmission: false,
    ...(aiExecution !== undefined ? { aiExecution } : {}),
    explanation,
    location: sanitizeLocationForDocument(location, document),
  };
}

function aiFinding(
  ruleId: MRuleId | PRuleId,
  ruleVersion: string,
  document: DocumentReference,
  status: ResultStatus,
  execution: AiExecution,
  explanation: string,
  location: FindingLocation,
  expected?: string,
  observed?: string,
  pageCount?: number,
): Finding {
  return {
    id: `${document.id}:${document.version}:${ruleId}`,
    ruleId,
    ruleVersion,
    document,
    status,
    sourceType: "ai",
    // AI findings must never block submission.
    blocksSubmission: false,
    aiExecution: execution,
    explanation,
    location: sanitizeLocationForDocument(location, document, pageCount),
    ...(expected === undefined ? {} : { expected }),
    ...(observed === undefined ? {} : { observed }),
  };
}

function isBlank(value: string | undefined): boolean {
  if (value === undefined) return true;
  return ["", "-", "—", "yok"].includes(value.trim().toLocaleLowerCase("tr-TR"));
}

function pickFieldLoc(
  extraction: FieldExtractionResult,
  document: DocumentReference,
  fields: readonly ExtractableFieldKey[],
): FindingLocation {
  for (const field of fields) {
    const loc = extraction.fieldLocations[field];
    if (loc !== undefined) return sanitizeLocationForDocument(loc, document);
  }
  return { kind: "document" };
}

function isUncertainOrConflicting(extraction: FieldExtractionResult, field: ExtractableFieldKey): boolean {
  return extraction.uncertainFields.has(field);
}

const TURKISH_UNITS = new Map<string, number>([
  ["sıfır", 0], ["sifir", 0], ["bir", 1], ["iki", 2], ["üç", 3], ["uc", 3],
  ["dört", 4], ["dort", 4], ["beş", 5], ["bes", 5], ["altı", 6], ["alti", 6],
  ["yedi", 7], ["sekiz", 8], ["dokuz", 9],
]);

const TURKISH_TENS = new Map<string, number>([
  ["on", 10], ["yirmi", 20], ["otuz", 30], ["kırk", 40], ["kirk", 40],
  ["elli", 50], ["altmış", 60], ["altmis", 60], ["yetmiş", 70], ["yetmis", 70],
  ["seksen", 80], ["doksan", 90],
]);

const TURKISH_SCALES = new Map<string, number>([
  ["yüz", 100], ["yuz", 100], ["bin", 1000], ["milyon", 1_000_000],
]);

function parsePositiveInteger(raw: string): number | "range" | undefined {
  const normalized = raw.normalize("NFC").trim().toLocaleLowerCase("tr-TR");
  if (normalized.length === 0) return undefined;
  if (/^\d+\s*[-–—]\s*\d+$/.test(normalized)) return "range";
  if (/^-?\d+$/.test(normalized)) {
    const parsed = Number(normalized);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  const tokens = normalized.split(/\s+/);
  let total = 0;
  let current = 0;
  let matchedAny = false;
  for (const token of tokens) {
    const unit = TURKISH_UNITS.get(token);
    if (unit !== undefined) {
      current += unit;
      matchedAny = true;
      continue;
    }
    const ten = TURKISH_TENS.get(token);
    if (ten !== undefined) {
      current += ten;
      matchedAny = true;
      continue;
    }
    const scale = TURKISH_SCALES.get(token);
    if (scale !== undefined) {
      matchedAny = true;
      if (scale === 100) {
        current = (current === 0 ? 1 : current) * 100;
      } else {
        total += (current === 0 ? 1 : current) * scale;
        current = 0;
      }
      continue;
    }
    return undefined;
  }
  return matchedAny ? total + current : undefined;
}

function evaluateEk100(
  extraction: FieldExtractionResult,
  document: DocumentReference,
  ruleVersion: string,
  execution: AiExecution,
): Finding {
  const loc = pickFieldLoc(extraction, document, ["documentCodeLabel", "documentTitle"]);
  const code = extraction.values.documentCodeLabel;
  const title = extraction.values.documentTitle;
  const observed = `${code ?? ""} / ${title ?? ""}`.trim();

  if (isUncertainOrConflicting(extraction, "documentCodeLabel") || isUncertainOrConflicting(extraction, "documentTitle")) {
    return aiFinding("EK1-00", ruleVersion, document, "uncertain", execution, "Belge türü ibareleri güvenle okunamadı veya çelişiyor; insan incelemesine yönlendirildi.", loc, "EK-1 / ZORUNLU STAJ KABUL FORMU (Yaz stajı)", observed);
  }
  if (isBlank(code) && isBlank(title)) {
    return aiFinding("EK1-00", ruleVersion, document, "uncertain", execution, "Belge türü ibareleri çıkarılamadı; insan incelemesine yönlendirildi.", loc, "EK-1 / ZORUNLU STAJ KABUL FORMU (Yaz stajı)", observed);
  }

  const codeNorm = (code ?? "").normalize("NFC").trim().toUpperCase();
  const titleNorm = (title ?? "").normalize("NFC").trim().toLocaleLowerCase("tr-TR");
  const isCodeEk1a = codeNorm === "EK-1A" || codeNorm === "EK1A";
  const isCodeEk1 = codeNorm === "EK-1" || codeNorm === "EK1";
  const hasDonemIci = titleNorm.includes("dönem içi") || titleNorm.includes("donem ici");
  const hasYazStaji = titleNorm.includes("yaz stajı") || titleNorm.includes("yaz staji");
  const hasMainTitle = titleNorm.includes("zorunlu staj kabul formu");

  if (isCodeEk1a && hasDonemIci) {
    return aiFinding("EK1-00", ruleVersion, document, "not_applicable", execution, "Tutarlı EK-1A (Dönem İçi) belgesi; EK-1 profiliyle denetlenmez.", loc, "EK-1 / Yaz stajı", observed);
  }
  if ((isCodeEk1 && hasDonemIci) || (isCodeEk1a && hasYazStaji)) {
    return aiFinding("EK1-00", ruleVersion, document, "issue", execution, "Sağ üst belge işareti ile başlık çelişiyor.", loc, "EK-1 / ZORUNLU STAJ KABUL FORMU (Yaz stajı)", observed);
  }
  if (isCodeEk1 && hasMainTitle && hasYazStaji) {
    return aiFinding("EK1-00", ruleVersion, document, "pass", execution, "Belge türü ibareleri EK-1 yaz stajı formuyla tutarlı (mock AI).", loc, "EK-1 / ZORUNLU STAJ KABUL FORMU (Yaz stajı)", observed);
  }
  return aiFinding("EK1-00", ruleVersion, document, "uncertain", execution, "Belge türü ibareleri kesinleştirilemedi; insan incelemesine yönlendirildi.", loc, "EK-1 / ZORUNLU STAJ KABUL FORMU (Yaz stajı)", observed);
}

function evaluateEk109(
  extraction: FieldExtractionResult,
  document: DocumentReference,
  ruleVersion: string,
  execution: AiExecution,
): Finding {
  const loc = pickFieldLoc(extraction, document, ["employeeCount"]);
  const value = extraction.values.employeeCount;
  if (isUncertainOrConflicting(extraction, "employeeCount")) {
    return aiFinding("EK1-09", ruleVersion, document, "uncertain", execution, "Firma çalışan sayısı güvenle okunamadı veya çelişiyor; insan incelemesine yönlendirildi.", loc, "Sıfırdan büyük sayı", value);
  }
  if (value === undefined) {
    return aiFinding("EK1-09", ruleVersion, document, "uncertain", execution, "Firma çalışan sayısı belgede bulunamadı; insan incelemesine yönlendirildi.", loc, "Sıfırdan büyük sayı");
  }
  if (isBlank(value)) {
    return aiFinding("EK1-09", ruleVersion, document, "issue", execution, "Firma çalışan sayısı boş.", loc, "Sıfırdan büyük sayı", value);
  }
  const parsed = parsePositiveInteger(value);
  if (parsed === "range") {
    return aiFinding("EK1-09", ruleVersion, document, "uncertain", execution, "Aralık biçimindeki çalışan sayısı için kural kararı açık (AK-08); insan incelemesine yönlendirildi.", loc, "Tek pozitif sayı", value);
  }
  if (parsed === undefined || parsed <= 0) {
    return aiFinding("EK1-09", ruleVersion, document, "issue", execution, "Firma çalışan sayısı sıfırdan büyük bir sayı olmalı (mock AI).", loc, "Sıfırdan büyük sayı", value);
  }
  return aiFinding("EK1-09", ruleVersion, document, "pass", execution, "Firma çalışan sayısı pozitif bir sayı olarak okundu (mock AI).", loc, "Sıfırdan büyük sayı", value);
}

function evaluateEk110(
  extraction: FieldExtractionResult,
  document: DocumentReference,
  ruleVersion: string,
  execution: AiExecution,
): Finding {
  const loc = pickFieldLoc(extraction, document, ["engineerInfo"]);
  const value = extraction.values.engineerInfo;
  if (isUncertainOrConflicting(extraction, "engineerInfo")) {
    return aiFinding("EK1-10", ruleVersion, document, "uncertain", execution, "Mühendis sayısı ve alanı güvenle okunamadı veya çelişiyor; insan incelemesine yönlendirildi.", loc, "Pozitif sayı ve mühendislik alanı", value);
  }
  if (value === undefined) {
    return aiFinding("EK1-10", ruleVersion, document, "uncertain", execution, "Mühendis sayısı ve alanı belgede bulunamadı; insan incelemesine yönlendirildi.", loc, "Pozitif sayı ve mühendislik alanı");
  }
  if (isBlank(value)) {
    return aiFinding("EK1-10", ruleVersion, document, "issue", execution, "Mühendis sayısı ve alanı boş.", loc, "Pozitif sayı ve mühendislik alanı", value);
  }

  const parts = value.normalize("NFC").split(/[,;]+/).map((part) => part.trim()).filter((part) => part.length > 0);
  const validPairs = parts.length > 0 && parts.every((part) => {
    const match = /^(\d+)\s*(?:\(([^)]+)\)|([\p{L}\s]+))$/u.exec(part);
    if (match === null) return false;
    const count = Number(match[1]);
    const fieldName = (match[2] ?? match[3] ?? "").trim();
    return Number.isInteger(count) && count > 0 && fieldName.length >= 2 && /\p{L}/u.test(fieldName);
  });

  if (validPairs) {
    return aiFinding("EK1-10", ruleVersion, document, "pass", execution, "Mühendis sayısı ve alanı birlikte belirtilmiş (mock AI).", loc, "Pozitif sayı ve mühendislik alanı", value);
  }
  return aiFinding("EK1-10", ruleVersion, document, "issue", execution, "Mühendis sayısı pozitif olmalı ve alanı belirtilmeli (mock AI).", loc, "Pozitif sayı ve mühendislik alanı", value);
}

function evaluateEk125(
  extraction: FieldExtractionResult,
  document: DocumentReference,
  ruleVersion: string,
  execution: AiExecution,
): Finding {
  const keys = ["formDocNumber", "formFirstPublished", "formRevisionDate", "formRevisionNo", "formPageRef"] as const;
  const loc = pickFieldLoc(extraction, document, keys);
  if (keys.some((key) => isUncertainOrConflicting(extraction, key))) {
    return aiFinding("EK1-25", ruleVersion, document, "uncertain", execution, "Form başlık kutusu alanlarından biri belirsiz veya çelişkili; insan incelemesine yönlendirildi.", loc, "Referans form sürümü v00 veya v01");
  }
  if (keys.every((key) => extraction.values[key] === undefined)) {
    return aiFinding("EK1-25", ruleVersion, document, "uncertain", execution, "Form başlık kutusu alanları çıkarılamadı; insan incelemesine yönlendirildi.", loc, "Referans form sürümü v00 veya v01");
  }

  const docNo = (extraction.values.formDocNumber ?? "").trim();
  const firstPub = (extraction.values.formFirstPublished ?? "").trim();
  const revDate = isBlank(extraction.values.formRevisionDate) ? "" : (extraction.values.formRevisionDate ?? "").trim();
  const revNo = (extraction.values.formRevisionNo ?? "").trim();
  const pageRef = (extraction.values.formPageRef ?? "").trim();
  const observed = `${docNo} / ${firstPub} / ${revDate || "boş"} / ${revNo} / ${pageRef}`;

  const matchesInitial = docNo === "KDYS.FR.0296" && firstPub === "19.03.2025" && revDate === "" && revNo === "00" && pageRef === "1/1";
  const matchesCurrent = docNo === "KDYS.FR.0296" && firstPub === "19.03.2025" && revDate === "08.07.2026" && revNo === "01" && pageRef === "1/1";

  if (matchesInitial || matchesCurrent) {
    return aiFinding("EK1-25", ruleVersion, document, "pass", execution, `Form başlık kutusu ${matchesCurrent ? "güncel (01)" : "ilk (00)"} referans sürümle eşleşti (mock AI).`, loc, "KDYS.FR.0296 sürüm 00 veya 01", observed);
  }
  return aiFinding("EK1-25", ruleVersion, document, "issue", execution, "Form başlık kutusu alanları referans sürümlerden hiçbiriyle eşleşmiyor veya sürümler karışmış (mock AI).", loc, "KDYS.FR.0296 sürüm 00 veya 01", observed);
}

export function evaluateMRule(
  ruleId: MRuleId,
  extraction: FieldExtractionResult,
  document: DocumentReference,
  ruleVersion: string,
  execution: AiExecution,
): Finding {
  switch (ruleId) {
    case "EK1-00": return evaluateEk100(extraction, document, ruleVersion, execution);
    case "EK1-09": return evaluateEk109(extraction, document, ruleVersion, execution);
    case "EK1-10": return evaluateEk110(extraction, document, ruleVersion, execution);
    case "EK1-25": return evaluateEk125(extraction, document, ruleVersion, execution);
  }
}

export function evaluateMRulesTechnicalError(
  ruleVersion: string,
  document: DocumentReference,
  explanation: string,
  execution?: AiExecution,
): Finding[] {
  return M_RULE_IDS.map((ruleId) =>
    systemTechnicalErrorFinding(ruleId, ruleVersion, document, explanation, { kind: "document" }, execution),
  );
}

export function evaluatePRulesTechnicalError(
  ruleVersion: string,
  document: DocumentReference,
  explanation: string,
  execution?: AiExecution,
): Finding[] {
  return P_RULE_IDS.map((ruleId) =>
    systemTechnicalErrorFinding(ruleId, ruleVersion, document, explanation, { kind: "document" }, execution),
  );
}

export function evaluatePRulesNotApplicableForOffice(
  ruleVersion: string,
  document: DocumentReference,
): Finding[] {
  return P_RULE_IDS.map((ruleId) => ({
    id: `${document.id}:${document.version}:${ruleId}`,
    ruleId,
    ruleVersion,
    document,
    status: "not_applicable",
    sourceType: "deterministic_rule",
    blocksSubmission: false,
    explanation: `İmza/kaşe görsel incelemesi (${ruleId}) DOCX/XLSX üzerinde çalıştırılmaz; ADR-001 gereği imzalı son hâl PDF veya görüntü olmalıdır.`,
    location: { kind: "document" },
  }));
}

export function normalizeVisionFindings(
  rawFindings: readonly Finding[],
  status: "pass" | "uncertain",
  document: DocumentReference,
  ruleVersion: string,
  execution: AiExecution,
  pageCount?: number,
): Finding[] {
  const byRule = new Map<PRuleId, Finding>();

  for (const raw of rawFindings) {
    // Prevent AI vision output from injecting or overwriting K/M/inactive rules.
    if (!P_RULE_SET.has(raw.ruleId)) continue;
    const ruleId = raw.ruleId as PRuleId;
    const normalizedStatus: ResultStatus = raw.status;
    const explanation = raw.explanation.includes("sahtecilik kararı değildir")
      ? raw.explanation
      : `${raw.explanation} ${VISUAL_DISCLAIMER}`;
    const candidate = aiFinding(
      ruleId,
      ruleVersion,
      document,
      normalizedStatus,
      execution,
      explanation,
      sanitizeLocationForDocument(raw.location, document, pageCount),
      raw.expected,
      raw.observed,
      pageCount,
    );
    if (isFinding(candidate)) {
      byRule.set(ruleId, candidate);
    }
  }

  return P_RULE_IDS.map((ruleId) => {
    const existing = byRule.get(ruleId);
    if (existing !== undefined) return existing;
    return status === "pass"
      ? aiFinding(
          ruleId,
          ruleVersion,
          document,
          "pass",
          execution,
          `Görsel ön incelemede olumsuz gösterge bulunmadı (mock AI). ${VISUAL_DISCLAIMER}`,
          { kind: "document" },
        )
      : aiFinding(
          ruleId,
          ruleVersion,
          document,
          "uncertain",
          execution,
          `Görsel inceleme sonucu belirsiz; insan incelemesine yönlendirildi. ${VISUAL_DISCLAIMER}`,
          { kind: "document" },
        );
  });
}
