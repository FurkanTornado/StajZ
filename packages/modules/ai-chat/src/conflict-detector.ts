import { normalizeTurkish } from "./classifier.js";
import type { RetrievedKnowledgeChunk } from "./retrieval.js";

export type ConflictDetectionResult =
  | { readonly hasConflict: false }
  | {
      readonly hasConflict: true;
      readonly conflictingChunks: readonly RetrievedKnowledgeChunk[];
      readonly detail: string;
    };

type DeliveryChannel = "system" | "physical_office" | "email";

function extractDeliveryChannels(text: string): Set<DeliveryChannel> {
  const normalized = normalizeTurkish(text);
  const channels = new Set<DeliveryChannel>();
  if (/\b(?:sistemden|sistem\s+üzerinden|portaldan|çevrimiçi|online)\b/u.test(normalized)) {
    channels.add("system");
  }
  if (/\b(?:sekreterliğ|sekreterlik|elden|büroya|ofise)\b/u.test(normalized)) {
    channels.add("physical_office");
  }
  if (/\b(?:e-?posta|mail)\b/u.test(normalized)) {
    channels.add("email");
  }
  return channels;
}

function hasExclusivityMarker(text: string): boolean {
  return /\b(?:yalnız|yalnızca|sadece|tek\s+yol)\b/u.test(normalizeTurkish(text));
}

function extractNumericUnits(text: string): Map<string, Set<string>> {
  const normalized = normalizeTurkish(text);
  const map = new Map<string, Set<string>>();
  const regex = /\b(\d+)\s+(iş\s+günü|takvim\s+günü|gün|hafta|ay)\b/gu;
  for (const match of normalized.matchAll(regex)) {
    const value = match[1];
    const unit = match[2]?.replace(/\s+/g, " ");
    if (value === undefined || unit === undefined) continue;
    let values = map.get(unit);
    if (values === undefined) {
      values = new Set<string>();
      map.set(unit, values);
    }
    values.add(value);
  }
  return map;
}

function hasPositiveObligation(text: string): boolean {
  return /\b(?:zorunludur|gerekir|gereklidir|şarttır|verilir|yüklenir)\b/u.test(normalizeTurkish(text));
}

function hasNegativeObligation(text: string): boolean {
  return /\b(?:zorunlu\s+değildir|gerekmez|gerekli\s+değildir|kabul\s+edilmez|verilmez|yüklenmez)\b/u.test(normalizeTurkish(text));
}

/**
 * Deterministic, lexical contradiction detector over active retrieved chunks.
 * Scope limit: detects explicit channel conflicts (e.g. KN-2 vs KN-3), conflicting numeric
 * values on identical units, and direct positive/negative obligation pairs. It does not solve
 * general semantic contradiction across paraphrased legal prose.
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
    for (let j = i + 1; j < chunks.length; j += 1) {
      const right = chunks[j];
      if (right === undefined) continue;
      if (left.knowledgeVersionId === right.knowledgeVersionId) continue;

      const leftChannels = extractDeliveryChannels(left.contentText);
      const rightChannels = extractDeliveryChannels(right.contentText);
      if (leftChannels.size > 0 && rightChannels.size > 0) {
        const disjoint = [...leftChannels].every((channel) => !rightChannels.has(channel));
        if (disjoint && (hasExclusivityMarker(left.contentText) || hasExclusivityMarker(right.contentText))) {
          conflictingIds.add(left.chunkId);
          conflictingIds.add(right.chunkId);
          reason = "delivery_channel_conflict";
          continue;
        }
      }

      const leftUnits = extractNumericUnits(left.contentText);
      const rightUnits = extractNumericUnits(right.contentText);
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

      if (
        (hasPositiveObligation(left.contentText) && hasNegativeObligation(right.contentText)) ||
        (hasNegativeObligation(left.contentText) && hasPositiveObligation(right.contentText))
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
