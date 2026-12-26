export {
  evaluateMRule,
  evaluateMRulesTechnicalError,
  evaluatePRulesNotApplicableForOffice,
  evaluatePRulesTechnicalError,
  normalizeVisionFindings,
  disabledAiExecution,
  isTrustedExecution,
  systemTechnicalErrorFinding,
} from "./ek1-ai-rules.js";
export {
  compareApplicationToDocument,
  safeDocumentComparisonValues,
  type DocumentComparisonField,
  type DocumentComparisonValues,
  type DocumentDifference,
  type DocumentSuggestion,
} from "./application-comparison.js";
export {
  EXTRACTABLE_FIELD_KEYS,
  EXTRACTABLE_M_FIELD_KEYS,
  EXTRACTABLE_RULE_VALUE_KEYS,
  INACTIVE_RULE_IDS,
  LABEL_TO_FIELD,
  M_RULE_IDS,
  P_RULE_IDS,
  isExtractableFieldKey,
  normalizeLabel,
  type ExtractableFieldKey,
  type ExtractableMFieldKey,
  type ExtractableRuleValueKey,
  type ExtractedFieldValues,
  type FieldConflict,
  type FieldLocationMap,
  type FieldReading,
  type FieldReadingSource,
} from "./field-catalog.js";
export {
  buildUntrustedPlainText,
  extractFieldsFromPreview,
  extractUntrustedTextAssignments,
  mergeStructuredExtraction,
  parseUntrustedAssignment,
  sanitizeLocationForDocument,
  splitNationalIdAndNationality,
  splitStudentEmailAndPhone,
  type FieldExtractionResult,
} from "./field-extractor.js";
export {
  createMockAiTaskProfiles,
  createMockOcrPort,
  createMockStructuredExtractionPort,
  createMockVisionReviewPort,
  type MockOcrOptions,
  type MockStructuredExtractionOptions,
  type MockVisionFindingInput,
  type MockVisionReviewOptions,
} from "./mock-ai.js";
export {
  verifyDocument,
  type VerificationAiConfig,
  type VerificationSummary,
  type VerifiedFinding,
  type VerifyDocumentInput,
  type VerifyDocumentResult,
} from "./pipeline.js";
export { DocumentsService, DocumentFailure, type DocumentActor, type UploadDocumentInput, type DocumentRecord, type DocumentVersionRecord, type DocumentTypePolicy, type DocumentRepository, type DocumentTransaction, type AnalysisEnqueuePort } from "./service.js";
