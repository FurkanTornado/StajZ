import { isValidIsoDate } from "./date-utils.js";
import { badRequest } from "./errors.js";

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TIMESTAMP_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|([+-])(\d{2}):(\d{2}))$/;

export function isValidUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function isValidIsoTimestamp(value: string): boolean {
  const match = ISO_TIMESTAMP_RE.exec(value);
  if (match === null) return false;
  const [, datePart, hourStr, minuteStr, secondStr, , tz, , tzHourStr, tzMinStr] = match;
  if (datePart === undefined || !isValidIsoDate(datePart)) return false;
  const hour = Number(hourStr);
  const minute = Number(minuteStr);
  const second = Number(secondStr);
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (tz !== "Z") {
    const tzHour = Number(tzHourStr);
    const tzMin = Number(tzMinStr);
    if (tzHour > 23 || tzMin > 59) return false;
  }
  return !Number.isNaN(Date.parse(value));
}

export function normalizePageLimit(limit: number | undefined, defaultLimit = DEFAULT_PAGE_LIMIT): number {
  const effectiveDefault = Number.isInteger(defaultLimit) && defaultLimit >= 1 && defaultLimit <= MAX_PAGE_LIMIT
    ? defaultLimit
    : DEFAULT_PAGE_LIMIT;
  if (limit === undefined) return effectiveDefault;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    throw badRequest(`Sayfa boyutu 1 ile ${MAX_PAGE_LIMIT} arasında olmalıdır.`);
  }
  return limit;
}

export function encodeCursor(payload: Record<string, string | number>): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string | undefined): Record<string, string | number> | null {
  if (cursor === undefined || cursor.length === 0) return null;
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw badRequest("Sayfalama imleci geçersiz.");
    }
    return parsed as Record<string, string | number>;
  } catch (error) {
    if (error instanceof Error && error.name === "KnowledgeFailure") throw error;
    throw badRequest("Sayfalama imleci geçersiz.");
  }
}

export function parseTimestampIdCursor(
  cursor: string | undefined,
  timestampKey: "createdAt" | "updatedAt",
): { timestamp: string; id: string } | null {
  const decoded = decodeCursor(cursor);
  if (decoded === null) return null;
  const timestamp = decoded[timestampKey];
  const id = decoded.id;
  if (
    typeof timestamp !== "string"
    || typeof id !== "string"
    || !isValidIsoTimestamp(timestamp)
    || !isValidUuid(id)
  ) {
    throw badRequest("Sayfalama imleci geçersiz.");
  }
  return { timestamp, id };
}

export function parseHandleIdCursor(
  cursor: string | undefined,
): { accountHandle: string; id: string } | null {
  const decoded = decodeCursor(cursor);
  if (decoded === null) return null;
  const accountHandle = decoded.accountHandle;
  const id = decoded.id;
  if (
    typeof accountHandle !== "string"
    || accountHandle.length === 0
    || accountHandle.length > 100
    || typeof id !== "string"
    || !isValidUuid(id)
  ) {
    throw badRequest("Sayfalama imleci geçersiz.");
  }
  return { accountHandle, id };
}
