import { describe, expect, it } from "vitest";
import { DocumentReadError } from "@stajz/adapter-documents";
import { isPermanentAnalysisError } from "./analysis-errors.js";

describe("worker analysis error retry policy", () => {
  it("does not retry document, missing storage, or permanent client errors", () => {
    expect(isPermanentAnalysisError(new DocumentReadError("invalid_input", "corrupt_pdf", "Belge okunamadı."))).toBe(true);
    expect(isPermanentAnalysisError(Object.assign(new Error("missing"), { code: "ENOENT" }))).toBe(true);
    expect(isPermanentAnalysisError({ $metadata: { httpStatusCode: 404 } })).toBe(true);
  });

  it("retries transient server errors while excluding timeout and rate-limit statuses from permanent classification", () => {
    expect(isPermanentAnalysisError({ statusCode: 503 })).toBe(false);
    expect(isPermanentAnalysisError({ statusCode: 408 })).toBe(false);
    expect(isPermanentAnalysisError({ statusCode: 429 })).toBe(false);
  });
});
