import { DocumentReadError } from "@stajz/adapter-documents";

export function isPermanentAnalysisError(error: unknown): boolean {
  if (error instanceof DocumentReadError) return true;
  if (typeof error !== "object" || error === null) return false;
  const value = error as { code?: unknown; statusCode?: unknown; $metadata?: { httpStatusCode?: unknown } };
  if (value.code === "ENOENT") return true;
  const status = typeof value.statusCode === "number" ? value.statusCode : value.$metadata?.httpStatusCode;
  return typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429;
}
