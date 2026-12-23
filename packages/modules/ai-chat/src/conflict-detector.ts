import {
  foldTurkishToAscii,
  UNICODE_WORD_END,
  UNICODE_WORD_START,
  unicodePrefix,
  unicodeWord,
} from "./classifier.js";
import type { RetrievedKnowledgeChunk } from "./retrieval.js";

export type ConflictDetectionResult =
  | { readonly hasConflict: false }
  | {
      readonly hasConflict: true;
      readonly conflictingChunks: readonly RetrievedKnowledgeChunk[];
      readonly detail: string;
    };

type DeliveryChannel = "system" | "physical_office" | "email";
type NumericTopic =
  | "application_lead_time"
  | "report_deadline"
  | "insurance_lead_time"
  | "evaluation_deadline"
  | "absence_limit"
  | "internship_duration";
type TemporalRelation = "before" | "after" | "within" | "duration";

const SYSTEM_CHANNEL_PATTERN = unicodeWord("sistemden|sistem\\s+uzerinden|portaldan|cevrimici|online");
const PHYSICAL_CHANNEL_PATTERN = unicodeWord("sekreterlig[\\p{L}]*|sekreterlik[\\p{L}]*|elden|buroya|ofise");
const EMAIL_CHANNEL_PATTERN = unicodeWord("e-?posta[\\p{L}]*|mail[\\p{L}]*");
const EXCLUSIVITY_PATTERN = unicodeWord("yalniz|yalnizca|sadece|tek\\s+yol");

const NUMERIC_UNIT_PATTERN = new RegExp(
  `${UNICODE_WORD_START}(\\d+)\\s+(is\\s+gun(?:u(?:dur|nden|ne|nu|n)?|luk|dur|den|de|e|i)?|takvim\\s+gun(?:u(?:dur|nden|ne|nu|n)?|luk|dur|den|de|e|i)?|gun(?:u(?:dur|nden|ne|nu|n)?|luk|dur|den|de|e|i)?|hafta(?:dir|lik|dan|da|ya|yi|si|nin)?|ay(?:dir|lik|dan|da|a|i|in)?)${UNICODE_WORD_END}`,
  "gu",
);

const NEGATIVE_OBLIGATION_PATTERN = unicodeWord(
  "zorunlu\\s+degil[\\p{L}]*|gerekmez|gerekli\\s+degil[\\p{L}]*|gerek\\s+yok[\\p{L}]*|sart\\s+degil[\\p{L}]*|mecburi\\s+degil[\\p{L}]*|kabul\\s+edilmez|verilmez|yuklenmez|istenmez|eklenmez",
);
const POSITIVE_OBLIGATION_PATTERN = unicodeWord(
  "zorunludur|gerekir|gereklidir|sarttir|mecburidir|verilir|yuklenir|istenir|eklenir|edilmelidir|yapilmalidir",
);

const GENERIC_SUBJECT_HEADS = new Set(["form", "belge", "dosya"]);

const SUBJECT_RULES: readonly { readonly tag: string; readonly pattern: RegExp }[] = [
  { tag: "sigorta", pattern: unicodePrefix("sigorta|sgk") },
  { tag: "fotograf", pattern: unicodePrefix("fotograf|vesikalik") },
  { tag: "basvuru", pattern: unicodePrefix("basvuru") },
  { tag: "defter", pattern: unicodePrefix("defter") },
  { tag: "rapor", pattern: unicodePrefix("rapor") },
  { tag: "dilekce", pattern: unicodePrefix("dilekce") },
  { tag: "sozlesme", pattern: unicodePrefix("sozlesme") },
  { tag: "transkript", pattern: unicodePrefix("transkript") },
  { tag: "kimlik", pattern: unicodePrefix("kimlik|nufus") },
  { tag: "ek1", pattern: unicodeWord("ek[-\\s]?1a?") },
  { tag: "sicil", pattern: unicodePrefix("sicil") },
  { tag: "imza", pattern: unicodePrefix("imza|muhur|kase") },
  { tag: "saglik", pattern: unicodePrefix("saglik|isg") },
  { tag: "ucret", pattern: unicodePrefix("ucret|maas") },
  { tag: "devamsizlik", pattern: unicodePrefix("devamsizlik|izin") },
  { tag: "itiraz", pattern: unicodePrefix("itiraz") },
  { tag: "belge", pattern: unicodePrefix("belge|evrak") },
  { tag: "form", pattern: unicodePrefix("form") },
  { tag: "dosya", pattern: unicodePrefix("dosya") },
];

const IGNORED_FALLBACK_STEMS = new Set([
  "staj",
  "staji",
  "stajin",
  "zorunlu",
  "yaz",
  "birim",
  "yalniz",
  "yalnizca",
  "sadece",
  "sistemden",
  "sekreterlik",
  "sekreterligine",
  "komisyon",
  "komisyona",
  "elden",
  "verilir",
  "verilmez",
  "yuklenir",
  "yuklenmez",
  "gerekir",
  "gereklidir",
  "gerekmez",
  "zorunludur",
  "degil",
  "degildir",
  "kabul",
  "edilmez",
  "edilir",
  "yapilir",
  "surer",
  "icin",
  "veya",
  "ile",
  "bir",
  "gunu",
  "gunudur",
  "hafta",
]);

function extractDeliveryChannels(folded: string): Set<DeliveryChannel> {
  const channels = new Set<DeliveryChannel>();
  if (SYSTEM_CHANNEL_PATTERN.test(folded)) {
    channels.add("system");
  }
  if (PHYSICAL_CHANNEL_PATTERN.test(folded)) {
    channels.add("physical_office");
  }
  if (EMAIL_CHANNEL_PATTERN.test(folded)) {
    channels.add("email");
  }
  return channels;
}

function hasExclusivityMarker(folded: string): boolean {
  return EXCLUSIVITY_PATTERN.test(folded);
}

function normalizeUnit(rawUnit: string): string {
  const compact = rawUnit.replace(/\s+/g, " ");
  if (compact.startsWith("is ")) return "is gunu";
  if (compact.startsWith("takvim ")) return "takvim gunu";
  if (compact.startsWith("gun")) return "gun";
  if (compact.startsWith("hafta")) return "hafta";
  if (compact.startsWith("ay")) return "ay";
  return compact;
}

function extractNumericUnits(folded: string): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const match of folded.matchAll(NUMERIC_UNIT_PATTERN)) {
    const value = match[1];
    const rawUnit = match[2];
    if (value === undefined || rawUnit === undefined) continue;
    const unit = normalizeUnit(rawUnit);
    let values = map.get(unit);
    if (values === undefined) {
      values = new Set<string>();
      map.set(unit, values);
    }
    values.add(value);
  }
  return map;
}

function extractSubjectTags(folded: string): Set<string> {
  const tags = new Set<string>();
  for (const rule of SUBJECT_RULES) {
    if (rule.pattern.test(folded)) {
      tags.add(rule.tag);
    }
  }
  return tags;
}

function extractFallbackContentStems(folded: string): Set<string> {
  const stems = new Set<string>();
  for (const match of folded.matchAll(/[\p{L}]{4,}/gu)) {
    const token = match[0];
    if (IGNORED_FALLBACK_STEMS.has(token)) continue;
    stems.add(token.slice(0, 6));
  }
  return stems;
}

function shareSameSubject(leftFolded: string, rightFolded: string): boolean {
  const leftTags = extractSubjectTags(leftFolded);
  const rightTags = extractSubjectTags(rightFolded);

  if (leftTags.size > 0 && rightTags.size > 0) {
    const leftSpecific = [...leftTags].filter((tag) => !GENERIC_SUBJECT_HEADS.has(tag));
    const rightSpecific = [...rightTags].filter((tag) => !GENERIC_SUBJECT_HEADS.has(tag));

    // When both chunks name specific subjects (e.g. "sigorta formu" vs "basvuru formu"),
    // require a shared specific subject rather than matching only on generic "form"/"belge".
    if (leftSpecific.length > 0 && rightSpecific.length > 0) {
      return leftSpecific.some((tag) => rightTags.has(tag));
    }

    // If one chunk names a specific subject (e.g. "defter") and the other only a generic head ("belge"),
    // do not treat them as the same topic unless the specific subject itself also matches.
    if (leftSpecific.length > 0 || rightSpecific.length > 0) {
      return false;
    }

    // Both chunks refer purely to generic document heads (e.g. KN-2/KN-3 "Staj belgeleri...").
    return [...leftTags].some((tag) => rightTags.has(tag));
  }

  if (leftTags.size > 0 || rightTags.size > 0) {
    return false;
  }

  const leftStems = extractFallbackContentStems(leftFolded);
  const rightStems = extractFallbackContentStems(rightFolded);
  if (leftStems.size === 0 || rightStems.size === 0) return false;

  let shared = 0;
  for (const stem of leftStems) {
    if (rightStems.has(stem)) shared += 1;
  }
  const minSize = Math.min(leftStems.size, rightStems.size);
  return shared > 0 && shared / minSize >= 0.34;
}

const BEFORE_PATTERN = unicodePrefix("once|baslangic|kala");
const AFTER_PATTERN = unicodePrefix("sonra|bitis");
const WITHIN_PATTERN = unicodePrefix("icinde|icerisinde");

function detectTemporalRelation(folded: string): TemporalRelation {
  if (BEFORE_PATTERN.test(folded)) return "before";
  if (AFTER_PATTERN.test(folded)) return "after";
  if (WITHIN_PATTERN.test(folded)) return "within";
  return "duration";
}

const APP_LEAD_PATTERN = unicodePrefix("once|baslangic|son\\s+gun|son\\s+tarih|kala|icinde|teslim");
const REPORT_DEADLINE_PATTERN = unicodePrefix("teslim|sonra|icinde|once|yukle|bitis");
const INSURANCE_LEAD_PATTERN = unicodePrefix("once|bildir|giris|islem|teslim|icinde");
const EVAL_DEADLINE_PATTERN = unicodePrefix("degerlendir|incele|itiraz|sonuc");
const NON_DURATION_MARKER_PATTERN = unicodePrefix(
  "once|sonra|icinde|icerisinde|baslangic|bitis|son\\s+tarih|kala|teslim|basvuru|defter|rapor|sigorta|sgk|devamsizlik|itiraz|izin",
);

function classifyNumericTopic(folded: string): NumericTopic | null {
  if (unicodePrefix("basvuru").test(folded) && APP_LEAD_PATTERN.test(folded)) {
    return "application_lead_time";
  }
  if (unicodePrefix("defter|rapor").test(folded) && REPORT_DEADLINE_PATTERN.test(folded)) {
    return "report_deadline";
  }
  if (unicodePrefix("sigorta|sgk").test(folded) && INSURANCE_LEAD_PATTERN.test(folded)) {
    return "insurance_lead_time";
  }
  if (EVAL_DEADLINE_PATTERN.test(folded) && unicodePrefix("icinde|sonra|sure").test(folded)) {
    return "evaluation_deadline";
  }
  if (unicodePrefix("devamsizlik|izin|raporlu").test(folded)) {
    return "absence_limit";
  }
  if (unicodePrefix("staj").test(folded) && !NON_DURATION_MARKER_PATTERN.test(folded)) {
    return "internship_duration";
  }
  return null;
}

function shareSameNumericTopic(leftFolded: string, rightFolded: string): boolean {
  const leftTopic = classifyNumericTopic(leftFolded);
  const rightTopic = classifyNumericTopic(rightFolded);

  if (leftTopic !== null && rightTopic !== null) {
    return leftTopic === rightTopic;
  }
  if (leftTopic !== null || rightTopic !== null) {
    return false;
  }

  return (
    detectTemporalRelation(leftFolded) === detectTemporalRelation(rightFolded) &&
    shareSameSubject(leftFolded, rightFolded)
  );
}

function hasNegativeObligation(folded: string): boolean {
  return NEGATIVE_OBLIGATION_PATTERN.test(folded);
}

function hasPositiveObligation(folded: string): boolean {
  if (hasNegativeObligation(folded)) {
    return false;
  }
  return POSITIVE_OBLIGATION_PATTERN.test(folded);
}

/**
 * Deterministic, lexical contradiction detector over active retrieved chunks.
 * Scope limit: detects explicit channel conflicts (e.g. KN-2 vs KN-3), conflicting numeric
 * values on identical units for the same topic, and direct positive/negative obligation pairs
 * about the same subject. It does not solve general semantic contradiction across paraphrased legal prose.
 */
export function detectSourceConflicts(chunks: readonly RetrievedKnowledgeChunk[]): ConflictDetectionResult {
  if (chunks.length < 2) {
    return { hasConflict: false };
  }

  const conflictingIds = new Set<string>();
  let reason: string | undefined;

  for (let i = 0; i < chunks.length; i += 1) {
    const left = chunks[i];
    if (left === undefined) continue;
    const leftFolded = foldTurkishToAscii(left.contentText);

    for (let j = i + 1; j < chunks.length; j += 1) {
      const right = chunks[j];
      if (right === undefined) continue;
      if (left.knowledgeVersionId === right.knowledgeVersionId) continue;

      const rightFolded = foldTurkishToAscii(right.contentText);
      const sameSubject = shareSameSubject(leftFolded, rightFolded);

      const leftChannels = extractDeliveryChannels(leftFolded);
      const rightChannels = extractDeliveryChannels(rightFolded);
      if (sameSubject && leftChannels.size > 0 && rightChannels.size > 0) {
        const disjoint = [...leftChannels].every((channel) => !rightChannels.has(channel));
        if (disjoint && (hasExclusivityMarker(leftFolded) || hasExclusivityMarker(rightFolded))) {
          conflictingIds.add(left.chunkId);
          conflictingIds.add(right.chunkId);
          reason = "delivery_channel_conflict";
          continue;
        }
      }

      const leftUnits = extractNumericUnits(leftFolded);
      const rightUnits = extractNumericUnits(rightFolded);
      if (leftUnits.size > 0 && rightUnits.size > 0 && shareSameNumericTopic(leftFolded, rightFolded)) {
        for (const [unit, leftValues] of leftUnits) {
          const rightValues = rightUnits.get(unit);
          if (rightValues === undefined) continue;
          const allValues = new Set([...leftValues, ...rightValues]);
          if (allValues.size > 1) {
            conflictingIds.add(left.chunkId);
            conflictingIds.add(right.chunkId);
            reason = "numeric_rule_conflict";
          }
        }
      }

      if (
        sameSubject &&
        ((hasPositiveObligation(leftFolded) && hasNegativeObligation(rightFolded)) ||
          (hasNegativeObligation(leftFolded) && hasPositiveObligation(rightFolded)))
      ) {
        conflictingIds.add(left.chunkId);
        conflictingIds.add(right.chunkId);
        reason = "obligation_polarity_conflict";
      }
    }
  }

  if (conflictingIds.size === 0 || reason === undefined) {
    return { hasConflict: false };
  }

  return {
    hasConflict: true,
    conflictingChunks: chunks.filter((chunk) => conflictingIds.has(chunk.chunkId)),
    detail: reason,
  };
}
