import { Type, type Static } from "@sinclair/typebox";

const DocumentTypeSchema = Type.Union([Type.Literal("pdf"), Type.Literal("jpeg"), Type.Literal("png"), Type.Literal("docx"), Type.Literal("xlsx")]);
const AiExecutionSchema = Type.Object({ mode: Type.Union([Type.Literal("mock"), Type.Literal("local"), Type.Literal("hosted"), Type.Literal("disabled")]), isMock: Type.Boolean(), providerId: Type.Union([Type.String(), Type.Null()]), modelId: Type.Union([Type.String(), Type.Null()]), modelVersion: Type.Union([Type.String(), Type.Null()]), taskProfileId: Type.String(), taskProfileVersion: Type.String() }, { additionalProperties: false });
const ResultStatusSchema = Type.Union([Type.Literal("pass"), Type.Literal("issue"), Type.Literal("uncertain"), Type.Literal("not_applicable"), Type.Literal("technical_error")]);

const Uuid = Type.String({ format: "uuid" });
const SafeText = Type.String();
const Location = Type.Object({ kind: Type.Literal("page_region"), page: Type.Integer({ minimum: 1 }), x: Type.Number({ minimum: 0, maximum: 1 }), y: Type.Number({ minimum: 0, maximum: 1 }), width: Type.Number({ exclusiveMinimum: 0, maximum: 1 }), height: Type.Number({ exclusiveMinimum: 0, maximum: 1 }) }, { additionalProperties: false });
const DocxParagraph = Type.Object({ kind: Type.Literal("docx_paragraph"), paragraphIndex: Type.Integer({ minimum: 0 }), textRange: Type.Optional(Type.Object({ start: Type.Integer({ minimum: 0 }), end: Type.Integer({ minimum: 1 }) }, { additionalProperties: false })) }, { additionalProperties: false });
const DocxCell = Type.Object({ kind: Type.Literal("docx_table_cell"), tableIndex: Type.Integer({ minimum: 0 }), rowIndex: Type.Integer({ minimum: 0 }), cellIndex: Type.Integer({ minimum: 0 }), textRange: Type.Optional(Type.Object({ start: Type.Integer({ minimum: 0 }), end: Type.Integer({ minimum: 1 }) }, { additionalProperties: false })) }, { additionalProperties: false });
const XlsxCellLocation = Type.Object({ kind: Type.Literal("xlsx_cell"), sheetName: Type.String({ minLength: 1 }), range: Type.String({ minLength: 1 }) }, { additionalProperties: false });
const DocumentLocation = Type.Object({ kind: Type.Literal("document") }, { additionalProperties: false });
const PreviewLocation = Type.Union([Location, DocxParagraph, DocxCell, XlsxCellLocation, DocumentLocation]);
const FindingSchema = Type.Object({ id: Uuid, ruleId: Type.String(), ruleVersion: Type.String(), document: Type.Object({ id: Uuid, type: DocumentTypeSchema, version: Type.Integer({ minimum: 1 }) }), status: ResultStatusSchema, sourceType: Type.Union([Type.Literal("deterministic_rule"), Type.Literal("ai"), Type.Literal("system")]), blocksSubmission: Type.Boolean(), aiExecution: Type.Optional(AiExecutionSchema), expected: Type.Optional(Type.String()), observed: Type.Optional(Type.String()), explanation: Type.String(), location: PreviewLocation }, { additionalProperties: false });

const SafePreviewContentSchema = Type.Union([
  Type.Object({ kind: Type.Literal("docx"), blocks: Type.Array(Type.Union([
    Type.Object({ kind: Type.Literal("paragraph"), paragraphIndex: Type.Integer({ minimum: 0 }), text: SafeText, location: DocxParagraph }, { additionalProperties: false }),
    Type.Object({ kind: Type.Literal("table"), tableIndex: Type.Integer({ minimum: 0 }), rows: Type.Array(Type.Object({ rowIndex: Type.Integer({ minimum: 0 }), cells: Type.Array(Type.Object({ cellIndex: Type.Integer({ minimum: 0 }), text: SafeText, location: DocxCell }, { additionalProperties: false })) }, { additionalProperties: false })) }, { additionalProperties: false }),
  ])) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("xlsx"), sheets: Type.Array(Type.Object({ sheetName: Type.String(), rows: Type.Array(Type.Object({ rowIndex: Type.Integer({ minimum: 0 }), cells: Type.Array(Type.Object({ address: Type.String(), column: Type.String(), row: Type.Integer({ minimum: 1 }), text: SafeText, valueStatus: Type.Union([Type.Literal("present"), Type.Literal("empty"), Type.Literal("formula_cached"), Type.Literal("formula_missing_value")]), formulaIgnored: Type.Boolean(), location: XlsxCellLocation }, { additionalProperties: false })) }, { additionalProperties: false })) }, { additionalProperties: false })) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("pdf"), pageCount: Type.Integer({ minimum: 1 }), hasEmbeddedText: Type.Boolean(), pages: Type.Array(Type.Object({ page: Type.Integer({ minimum: 1 }), segments: Type.Array(Type.Object({ text: SafeText, location: Location }, { additionalProperties: false })) }, { additionalProperties: false })) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("image"), width: Type.Integer({ minimum: 1 }), height: Type.Integer({ minimum: 1 }), segments: Type.Array(Type.Object({ text: SafeText, location: PreviewLocation }, { additionalProperties: false })) }, { additionalProperties: false }),
]);
export { SafePreviewContentSchema };
export type SafePreviewContent = Static<typeof SafePreviewContentSchema>;

export const UploadDocumentBodySchema = Type.Object({ applicationDocumentType: Type.String({ minLength: 1, maxLength: 80 }), documentId: Type.Optional(Uuid) }, { additionalProperties: false });
export const DocumentVersionSummarySchema = Type.Object({
  versionId: Uuid, versionNumber: Type.Integer({ minimum: 1 }), fileNameSafe: Type.String({ minLength: 1 }), mimeType: Type.String({ minLength: 1 }), byteSize: Type.Integer({ minimum: 1 }), scanStatus: Type.Union([Type.Literal("clean"), Type.Literal("infected")]), isCurrent: Type.Boolean(), latestAnalysisRunId: Type.Optional(Uuid), activeJobId: Type.Optional(Type.String()), analysisStatus: Type.Optional(Type.Union([Type.Literal("queued"), Type.Literal("running"), Type.Literal("completed"), Type.Literal("failed"), Type.Literal("cancelled")])), createdAt: Type.String(),
}, { additionalProperties: false });
export const ApplicationDocumentsResponseSchema = Type.Object({
  items: Type.Array(Type.Object({ documentId: Uuid, applicationDocumentType: Type.String(), currentVersionId: Type.Union([Uuid, Type.Null()]), versions: Type.Array(DocumentVersionSummarySchema) }, { additionalProperties: false })),
  documentTypes: Type.Array(Type.Object({ applicationDocumentType: Type.String(), required: Type.Boolean(), acceptedFormats: Type.Array(DocumentTypeSchema) }, { additionalProperties: false })),
}, { additionalProperties: false });
export const DocumentVersionsResponseSchema = Type.Object({ documentId: Uuid, applicationDocumentType: Type.String(), currentVersionId: Type.Union([Uuid, Type.Null()]), items: Type.Array(Type.Object({ versionId: Uuid, versionNumber: Type.Integer({ minimum: 1 }), isCurrent: Type.Boolean(), sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }), mimeType: Type.String(), byteSize: Type.Integer({ minimum: 1 }), scanStatus: Type.String(), latestAnalysisRunId: Type.Optional(Uuid), analysisStatus: Type.Optional(Type.String()), aiExecution: Type.Optional(AiExecutionSchema), createdAt: Type.String() }, { additionalProperties: false })) }, { additionalProperties: false });
export const UploadDocumentResponseSchema = Type.Object({ documentId: Uuid, versionId: Uuid, versionNumber: Type.Integer({ minimum: 1 }), isCurrent: Type.Literal(true), scanStatus: Type.Literal("clean"), analysisRunId: Uuid, analysisJobId: Type.Optional(Type.String()), analysisStatus: Type.Union([Type.Literal("queued"), Type.Literal("failed")]), reused: Type.Boolean() }, { additionalProperties: false });
export const DocumentPreviewResponseSchema = Type.Object({ versionId: Uuid, applicationDocumentType: Type.String(), contentKind: Type.Union([Type.Literal("docx"), Type.Literal("xlsx"), Type.Literal("pdf"), Type.Literal("image")]), safeContent: SafePreviewContentSchema }, { additionalProperties: false });
export const AnalysisJobResponseSchema = Type.Object({ jobId: Type.Union([Type.String(), Type.Null()]), analysisRunId: Uuid, runNumber: Type.Integer({ minimum: 1 }), documentVersionId: Uuid, isCurrentVersion: Type.Boolean(), isLatestForVersion: Type.Boolean(), status: Type.Union([Type.Literal("queued"), Type.Literal("running"), Type.Literal("completed"), Type.Literal("failed"), Type.Literal("cancelled")]), ruleSetVersionId: Uuid, policyVersionId: Uuid, analysisProfileVersion: Type.Integer({ minimum: 1 }), triggerKind: Type.String(), requiresHumanReview: Type.Boolean(), errorSummary: Type.Optional(Type.String()), aiExecution: AiExecutionSchema, startedAt: Type.Optional(Type.String()), completedAt: Type.Optional(Type.String()) }, { additionalProperties: false });
export const DocumentFindingItemSchema = Type.Object({
  findingId: Uuid, ruleId: Type.String(), ruleSetVersionId: Uuid, status: ResultStatusSchema,
  sourceType: Type.Union([Type.Literal("deterministic_rule"), Type.Literal("ai"), Type.Literal("system")]),
  blocksSubmission: Type.Boolean(), requiresHumanReview: Type.Boolean(), expectedValue: Type.Optional(Type.String()),
  observedValue: Type.Optional(Type.String()), summary: Type.String(), recommendedAction: Type.String(), location: PreviewLocation,
  aiExecution: Type.Optional(AiExecutionSchema),
}, { additionalProperties: false });
export const FindingsResponseSchema = Type.Object({ documentVersionId: Uuid, isCurrentVersion: Type.Boolean(), analysisRunId: Type.Optional(Uuid), ruleSetVersionId: Uuid, items: Type.Array(DocumentFindingItemSchema) }, { additionalProperties: false });
const ApplicationFindingSchema = Type.Object({
  documentId: Uuid, documentVersionId: Uuid, findingId: Uuid, ruleId: Type.String(), ruleSetVersionId: Uuid,
  status: ResultStatusSchema, sourceType: Type.Union([Type.Literal("deterministic_rule"), Type.Literal("ai"), Type.Literal("system")]),
  blocksSubmission: Type.Boolean(), requiresHumanReview: Type.Boolean(), expectedValue: Type.Optional(Type.String()),
  observedValue: Type.Optional(Type.String()), summary: Type.String(), recommendedAction: Type.String(), location: PreviewLocation,
  aiExecution: Type.Optional(AiExecutionSchema),
}, { additionalProperties: false });
const ApplicationAnalysisDocumentSchema = Type.Object({ documentId: Uuid, documentVersionId: Uuid,
  latestAnalysisRunId: Type.Optional(Uuid), activeJobId: Type.Optional(Type.String()),
  analysisStatus: Type.Optional(Type.Union([Type.Literal("queued"), Type.Literal("running"), Type.Literal("completed"), Type.Literal("failed"), Type.Literal("cancelled")])) }, { additionalProperties: false });
export const ApplicationFindingsResponseSchema = Type.Object({ applicationId: Uuid, ruleSetVersionId: Uuid, policyVersionId: Uuid,
  allDocumentsAnalyzed: Type.Boolean(), documents: Type.Array(ApplicationAnalysisDocumentSchema), canSubmit: Type.Boolean(),
  blockingIssues: Type.Array(ApplicationFindingSchema), aiWarnings: Type.Array(ApplicationFindingSchema),
  uncertainItems: Type.Array(ApplicationFindingSchema), technicalErrors: Type.Array(ApplicationFindingSchema),
  documentDifferences: Type.Array(Type.Object({
    field: Type.Union([Type.Literal("companyName"), Type.Literal("internshipStart"), Type.Literal("internshipEnd"), Type.Literal("studentName"), Type.Literal("studentNumber")]),
    applicationValue: Type.String(), documentValue: Type.String(), documentVersionId: Uuid,
  }, { additionalProperties: false })),
  documentSuggestions: Type.Array(Type.Object({
    field: Type.Union([Type.Literal("companyName"), Type.Literal("internshipStart"), Type.Literal("internshipEnd")]),
    value: Type.String(),
  }, { additionalProperties: false })),
  aiExecutionSummary: Type.Array(AiExecutionSchema) }, { additionalProperties: false });
export const AnalysisJobStartBodySchema = Type.Object({ forceRerun: Type.Optional(Type.Boolean()), reason: Type.Optional(Type.Union([Type.Literal("retry_after_error"), Type.Literal("model_profile_change")])) }, { additionalProperties: false });
export const AnalysisJobStartResponseSchema = Type.Object({ jobId: Type.Union([Type.String(), Type.Null()]), analysisRunId: Uuid, runNumber: Type.Integer({ minimum: 1 }), documentVersionId: Uuid, status: Type.Union([Type.Literal("queued"), Type.Literal("running"), Type.Literal("failed")]), ruleSetVersionId: Uuid, analysisProfileVersion: Type.Integer({ minimum: 1 }), triggerKind: Type.String(), reused: Type.Boolean(), aiExecution: AiExecutionSchema }, { additionalProperties: false });

export type UploadDocumentBody = Static<typeof UploadDocumentBodySchema>;
export type SafePreviewContentContract = Static<typeof SafePreviewContentSchema>;
