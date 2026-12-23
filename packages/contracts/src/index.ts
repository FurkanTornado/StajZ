import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

export const ResultStatusSchema = Type.Union([
  Type.Literal("pass"),
  Type.Literal("issue"),
  Type.Literal("uncertain"),
  Type.Literal("not_applicable"),
  Type.Literal("technical_error"),
]);
export type ResultStatus = Static<typeof ResultStatusSchema>;

export const AiExecutionSchema = Type.Object({
  mode: Type.Union([Type.Literal("mock"), Type.Literal("local"), Type.Literal("hosted"), Type.Literal("disabled")]),
  isMock: Type.Boolean(),
  providerId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  modelId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  modelVersion: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  taskProfileId: Type.String({ minLength: 1 }),
  taskProfileVersion: Type.String({ minLength: 1 }),
}, { additionalProperties: false });
export type AiExecution = Static<typeof AiExecutionSchema>;

export const DocumentTypeSchema = Type.Union([
  Type.Literal("pdf"),
  Type.Literal("jpeg"),
  Type.Literal("png"),
  Type.Literal("docx"),
  Type.Literal("xlsx"),
]);
export type DocumentType = Static<typeof DocumentTypeSchema>;

export const DocumentReferenceSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    type: DocumentTypeSchema,
    version: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);
export type DocumentReference = Static<typeof DocumentReferenceSchema>;

export const PageRegionLocationSchema = Type.Object(
  {
    kind: Type.Literal("page_region"),
    page: Type.Integer({ minimum: 1 }),
    x: Type.Number({ minimum: 0, maximum: 1 }),
    y: Type.Number({ minimum: 0, maximum: 1 }),
    width: Type.Number({ exclusiveMinimum: 0, maximum: 1 }),
    height: Type.Number({ exclusiveMinimum: 0, maximum: 1 }),
  },
  { additionalProperties: false },
);

const TextRangeSchema = Type.Object(
  {
    start: Type.Integer({ minimum: 0 }),
    end: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

export const DocxParagraphLocationSchema = Type.Object(
  {
    kind: Type.Literal("docx_paragraph"),
    paragraphIndex: Type.Integer({ minimum: 0 }),
    textRange: Type.Optional(TextRangeSchema),
  },
  { additionalProperties: false },
);

export const DocxTableCellLocationSchema = Type.Object(
  {
    kind: Type.Literal("docx_table_cell"),
    tableIndex: Type.Integer({ minimum: 0 }),
    rowIndex: Type.Integer({ minimum: 0 }),
    cellIndex: Type.Integer({ minimum: 0 }),
    textRange: Type.Optional(TextRangeSchema),
  },
  { additionalProperties: false },
);

export const XlsxCellLocationSchema = Type.Object(
  {
    kind: Type.Literal("xlsx_cell"),
    sheetName: Type.String({ minLength: 1 }),
    range: Type.String({ pattern: "^[A-Z]{1,3}[1-9][0-9]*(?::[A-Z]{1,3}[1-9][0-9]*)?$" }),
  },
  { additionalProperties: false },
);

export const DocumentWideLocationSchema = Type.Object(
  { kind: Type.Literal("document") },
  { additionalProperties: false },
);

export const FindingLocationSchema = Type.Union([
  PageRegionLocationSchema,
  DocxParagraphLocationSchema,
  DocxTableCellLocationSchema,
  XlsxCellLocationSchema,
  DocumentWideLocationSchema,
]);
export type FindingLocation = Static<typeof FindingLocationSchema>;

export const FindingSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    ruleId: Type.String({ minLength: 1 }),
    ruleVersion: Type.String({ minLength: 1 }),
    document: DocumentReferenceSchema,
    status: ResultStatusSchema,
    sourceType: Type.Union([Type.Literal("deterministic_rule"), Type.Literal("ai"), Type.Literal("system")]),
    blocksSubmission: Type.Boolean(),
    aiExecution: Type.Optional(AiExecutionSchema),
    expected: Type.Optional(Type.String()),
    observed: Type.Optional(Type.String()),
    explanation: Type.String({ minLength: 1 }),
    location: FindingLocationSchema,
  },
  { additionalProperties: false },
);
export type Finding = Static<typeof FindingSchema>;

export const ErrorCodeSchema = Type.Union([
  Type.Literal("invalid_input"),
  Type.Literal("unsupported_file"),
  Type.Literal("file_too_large"),
  Type.Literal("malware_detected"),
  Type.Literal("not_found"),
  Type.Literal("forbidden"),
  Type.Literal("conflict"),
  Type.Literal("timeout"),
  Type.Literal("unavailable"),
  Type.Literal("rate_limited"),
  Type.Literal("internal_error"),
]);
export type ErrorCode = Static<typeof ErrorCodeSchema>;

export const CommonErrorSchema = Type.Object(
  {
    code: ErrorCodeSchema,
    message: Type.String({ minLength: 1 }),
    retryable: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type CommonError = Static<typeof CommonErrorSchema>;

export const SessionErrorCodeSchema = Type.Union([
  Type.Literal("unauthenticated"),
  Type.Literal("csrf_failed"),
]);
export type SessionErrorCode = Static<typeof SessionErrorCodeSchema>;

export const SessionErrorSchema = Type.Object({
  code: SessionErrorCodeSchema,
  message: Type.String({ minLength: 1 }),
  retryable: Type.Boolean(),
}, { additionalProperties: false });
export type SessionError = Static<typeof SessionErrorSchema>;
export type InternalError = CommonError | SessionError;

export const ApiErrorResponseSchema = Type.Object({
  error: Type.Object({
    code: Type.String({ pattern: "^[A-Z][A-Z0-9_]*$" }),
    message: Type.String({ minLength: 1 }),
    requestId: Type.String({ minLength: 1 }),
    retryable: Type.Boolean(),
    details: Type.Optional(Type.Array(Type.Object({
      field: Type.Optional(Type.String()),
      reason: Type.String({ minLength: 1 }),
    }, { additionalProperties: false }))),
  }, { additionalProperties: false }),
}, { additionalProperties: false });
export type ApiErrorResponse = Static<typeof ApiErrorResponseSchema>;

export const RoleSchema = Type.Union([
  Type.Literal("student"),
  Type.Literal("commission"),
  Type.Literal("admin"),
]);
export type Role = Static<typeof RoleSchema>;

export const SessionUserSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  displayName: Type.String({ minLength: 1 }),
  roles: Type.Array(RoleSchema, { minItems: 1 }),
  assignedDepartmentIds: Type.Array(Type.String({ minLength: 1 }), {
    description: "Komisyon olarak görev verilen bölümlerin kimlikleri. Öğrenci bölümü bu listeye eklenmez.",
  }),
  departmentId: Type.Optional(Type.String({ minLength: 1 })),
  isSynthetic: Type.Boolean(),
  capabilities: Type.Array(Type.String({ minLength: 1 })),
}, { additionalProperties: false });
export type SessionUser = Static<typeof SessionUserSchema>;

export const SessionResponseSchema = Type.Object({
  user: SessionUserSchema,
  csrfToken: Type.String({ minLength: 32 }),
}, { additionalProperties: false });
export type SessionResponse = Static<typeof SessionResponseSchema>;

export const CsrfTokenResponseSchema = Type.Object({
  csrfToken: Type.String({ minLength: 32 }),
}, { additionalProperties: false });
export type CsrfTokenResponse = Static<typeof CsrfTokenResponseSchema>;

export const ScenarioAccountSchema = Type.Object({
  accountHandle: Type.String({ minLength: 1 }),
  displayLabel: Type.String({ minLength: 1 }),
  role: RoleSchema,
  departmentCode: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  isSynthetic: Type.Literal(true),
}, { additionalProperties: false });
export type ScenarioAccount = Static<typeof ScenarioAccountSchema>;

export const ScenarioAccountListSchema = Type.Object({
  items: Type.Array(ScenarioAccountSchema),
}, { additionalProperties: false });
export type ScenarioAccountList = Static<typeof ScenarioAccountListSchema>;

export const TextExtractionMethodSchema = Type.Union([
  Type.Literal("embedded_text"),
  Type.Literal("ocr"),
  Type.Literal("docx_text"),
  Type.Literal("xlsx_values"),
]);
export type TextExtractionMethod = Static<typeof TextExtractionMethodSchema>;

const TextSegmentSchema = Type.Object(
  {
    text: Type.String(),
    location: FindingLocationSchema,
  },
  { additionalProperties: false },
);

export const TextExtractionResultSchema = Type.Union([
  Type.Object(
    {
      status: Type.Literal("success"),
      execution: AiExecutionSchema,
      document: DocumentReferenceSchema,
      method: Type.Literal("ocr"),
      text: Type.String(),
      segments: Type.Array(TextSegmentSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Literal("success"),
      document: DocumentReferenceSchema,
      method: Type.Union([Type.Literal("embedded_text"), Type.Literal("docx_text"), Type.Literal("xlsx_values")]),
      text: Type.String(),
      segments: Type.Array(TextSegmentSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Literal("uncertain"),
      execution: AiExecutionSchema,
      document: DocumentReferenceSchema,
      method: Type.Literal("ocr"),
      explanation: Type.String({ minLength: 1 }),
      alternatives: Type.Array(Type.String()),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Literal("uncertain"),
      document: DocumentReferenceSchema,
      method: Type.Union([Type.Literal("embedded_text"), Type.Literal("docx_text"), Type.Literal("xlsx_values")]),
      explanation: Type.String({ minLength: 1 }),
      alternatives: Type.Array(Type.String()),
    },
    { additionalProperties: false },
  ),
]);
export type TextExtractionResult = Static<typeof TextExtractionResultSchema>;

export const AnalysisJobStatusSchema = Type.Union([
  Type.Literal("queued"),
  Type.Literal("running"),
  Type.Literal("completed"),
  Type.Literal("failed"),
  Type.Literal("cancelled"),
]);
export type AnalysisJobStatus = Static<typeof AnalysisJobStatusSchema>;

export const AnalysisJobSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    documentId: Type.String({ minLength: 1 }),
    documentVersion: Type.Integer({ minimum: 1 }),
    status: AnalysisJobStatusSchema,
    createdAt: Type.String({ minLength: 1 }),
    updatedAt: Type.String({ minLength: 1 }),
    error: Type.Optional(CommonErrorSchema),
  },
  { additionalProperties: false },
);
export type AnalysisJob = Static<typeof AnalysisJobSchema>;

function hasValidLocationForDocument(finding: Finding): boolean {
  const location = finding.location;
  if (location.kind === "document") return true;

  if (location.kind === "page_region") {
    const typeAllowsPage = ["pdf", "jpeg", "png"].includes(finding.document.type);
    return (
      typeAllowsPage &&
      location.x + location.width <= 1 &&
      location.y + location.height <= 1
    );
  }

  if ("textRange" in location && location.textRange !== undefined && location.textRange.end <= location.textRange.start) return false;
  if (location.kind === "xlsx_cell") return finding.document.type === "xlsx";
  if (location.kind === "docx_paragraph" || location.kind === "docx_table_cell") {
    return finding.document.type === "docx";
  }
  return false;
}

export function isFinding(value: unknown): value is Finding {
  if (!Value.Check(FindingSchema, value)) return false;
  const finding = value as Finding;
  if (!hasValidLocationForDocument(finding)) return false;
  if (finding.blocksSubmission && (finding.sourceType !== "deterministic_rule" || finding.status !== "issue")) return false;
  if (finding.sourceType === "ai" && finding.aiExecution === undefined) return false;
  if (finding.aiExecution && !isAiExecution(finding.aiExecution)) return false;
  return true;
}

export function isAiExecution(value: unknown): value is AiExecution {
  if (!Value.Check(AiExecutionSchema, value)) return false;
  const execution = value as AiExecution;
  if (execution.mode === "mock") return execution.isMock && execution.providerId !== null && execution.modelId !== null;
  if (execution.mode === "disabled") return !execution.isMock && execution.providerId === null && execution.modelId === null && execution.modelVersion === null;
  return !execution.isMock && execution.providerId !== null && execution.modelId !== null;
}

export function findingBlocksSubmission(finding: Finding, blockingRuleIds: readonly string[]): boolean {
  return finding.sourceType === "deterministic_rule" && finding.status === "issue" && blockingRuleIds.includes(finding.ruleId);
}

export * from "./internships.js";
export * from "./knowledge.js";
export * from "./chat.js";
export * from "./documents.js";
