import { badRequest } from "./errors.js";

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;

export function normalizePageLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_PAGE_LIMIT;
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
