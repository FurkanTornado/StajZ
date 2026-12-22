import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import {
  AnalysisJobSchema,
  CommonErrorSchema,
  FindingSchema,
  isFinding,
  isAiExecution,
  findingBlocksSubmission,
  ResultStatusSchema,
  TextExtractionResultSchema,
} from "./index.js";
import type { Finding } from "./index.js";

function finding(type: Finding["document"]["type"], location: Finding["location"]): Finding {
  return {
    id: "finding-1",
    ruleId: "EK1-01",
    ruleVersion: "v1",
    document: { id: "synthetic-document", type, version: 1 },
    status: "pass",
    sourceType: "deterministic_rule",
    blocksSubmission: false,
    explanation: "Sentetik fixture.",
    location,
  };
}

describe("contract schemas", () => {
  it("defines the five finding result states", () => {
    for (const status of ["pass", "issue", "uncertain", "not_applicable", "technical_error"]) {
      expect(Value.Check(ResultStatusSchema, status)).toBe(true);
    }
  });

  it("accepts page, DOCX, XLSX and unknown locations in the shared finding schema", () => {
    const samples: Finding[] = [
      finding("pdf", { kind: "page_region", page: 1, x: 0.1, y: 0.2, width: 0.3, height: 0.2 }),
      finding("jpeg", { kind: "page_region", page: 1, x: 0.1, y: 0.2, width: 0.3, height: 0.2 }),
      finding("png", { kind: "page_region", page: 2, x: 0, y: 0, width: 1, height: 1 }),
      finding("docx", { kind: "docx_paragraph", paragraphIndex: 0, textRange: { start: 0, end: 5 } }),
      finding("docx", { kind: "docx_table_cell", tableIndex: 0, rowIndex: 0, cellIndex: 0 }),
      finding("xlsx", { kind: "xlsx_cell", sheetName: "Staj", range: "C10" }),
      finding("xlsx", { kind: "xlsx_cell", sheetName: "Staj", range: "B2:D4" }),
      ...(["pdf", "jpeg", "png", "docx", "xlsx"] as const).map((type) => finding(type, { kind: "document" })),
    ];
    for (const sample of samples) {
      expect(Value.Check(FindingSchema, sample)).toBe(true);
      expect(isFinding(sample)).toBe(true);
    }
  });

  it("rejects invalid and type-mismatched locations", () => {
    expect(isFinding(finding("pdf", { kind: "page_region", page: 1, x: 0.8, y: 0, width: 0.3, height: 0.2 }))).toBe(false);
    expect(isFinding(finding("pdf", { kind: "page_region", page: 0, x: 0, y: 0, width: 0.2, height: 0.2 }))).toBe(false);
    expect(isFinding(finding("docx", { kind: "docx_paragraph", paragraphIndex: 0, textRange: { start: 5, end: 2 } }))).toBe(false);
    expect(isFinding(finding("docx", { kind: "xlsx_cell", sheetName: "Staj", range: "A0" }))).toBe(false);
    expect(isFinding(finding("xlsx", { kind: "docx_paragraph", paragraphIndex: -1 }))).toBe(false);
    expect(isFinding(finding("xlsx", { kind: "xlsx_cell", sheetName: "Staj", range: "A0" }))).toBe(false);
  });

  it("validates extraction results, analysis jobs and common errors", () => {
    expect(Value.Check(TextExtractionResultSchema, {
      status: "success",
      document: { id: "synthetic-document", type: "docx", version: 2 },
      method: "docx_text",
      text: "student.email=synthetic@example.test",
      segments: [{ text: "student.email=synthetic@example.test", location: { kind: "docx_paragraph", paragraphIndex: 0 } }],
    })).toBe(true);
    expect(Value.Check(TextExtractionResultSchema, {
      status: "success",
      execution: { mode: "mock", isMock: true, providerId: "mock", modelId: "mock-model", modelVersion: "fixture-v1", taskProfileId: "t", taskProfileVersion: "1" },
      document: { id: "synthetic-document", type: "pdf", version: 1 }, method: "ocr", text: "ok", segments: [],
    })).toBe(true);
    expect(Value.Check(TextExtractionResultSchema, {
      status: "success", execution: { mode: "mock", isMock: true, providerId: "mock", modelId: "mock-model", modelVersion: "fixture-v1", taskProfileId: "t", taskProfileVersion: "1" },
      document: { id: "synthetic-document", type: "pdf", version: 1 }, method: "embedded_text", text: "ok", segments: [],
    })).toBe(false);
    for (const [type, method] of [["docx", "docx_text"], ["xlsx", "xlsx_values"], ["pdf", "embedded_text"]] as const) {
      expect(Value.Check(TextExtractionResultSchema, { status: "success", document: { id: "synthetic-document", type, version: 1 }, method, text: "metin", segments: [] })).toBe(true);
    }
    expect(Value.Check(TextExtractionResultSchema, {
      status: "uncertain",
      document: { id: "synthetic-document", type: "xlsx", version: 1 },
      method: "xlsx_values",
      explanation: "Formülün kayıtlı değeri yok.",
      alternatives: [],
    })).toBe(true);
    expect(Value.Check(AnalysisJobSchema, {
      id: "job-1",
      documentId: "synthetic-document",
      documentVersion: 1,
      status: "queued",
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
    })).toBe(true);
    expect(Value.Check(CommonErrorSchema, { code: "timeout", message: "İşlem zaman aşımına uğradı.", retryable: true })).toBe(true);
  });

  it("rejects inconsistent mock/real execution labels", () => {
    expect(isAiExecution({ mode: "mock", isMock: true, providerId: "mock", modelId: "m", modelVersion: "1", taskProfileId: "t", taskProfileVersion: "1" })).toBe(true);
    expect(isAiExecution({ mode: "hosted", isMock: true, providerId: "mock", modelId: "m", modelVersion: "1", taskProfileId: "t", taskProfileVersion: "1" })).toBe(false);
  });

  it("only allows a listed deterministic issue to block submission", () => {
    const exactIssue = { ...finding("pdf", { kind: "document" }), status: "issue" as const, blocksSubmission: true };
    expect(isFinding(exactIssue)).toBe(true);
    expect(findingBlocksSubmission(exactIssue, ["EK1-01"])).toBe(true);
    expect(findingBlocksSubmission({ ...exactIssue, sourceType: "ai", blocksSubmission: false, aiExecution: { mode: "mock", isMock: true, providerId: "mock", modelId: "m", modelVersion: "1", taskProfileId: "t", taskProfileVersion: "1" } }, ["EK1-01"])).toBe(false);
    expect(isFinding({ ...exactIssue, status: "uncertain" })).toBe(false);
  });
});
