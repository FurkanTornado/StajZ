import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";

// index.ts knowledge.ts'yi yeniden dışa aktardığı için döngüsel importtan kaçınılır.
const LocalRoleSchema = Type.Union([
  Type.Literal("student"),
  Type.Literal("commission"),
  Type.Literal("admin"),
]);

const LocalDocumentTypeSchema = Type.Union([
  Type.Literal("pdf"),
  Type.Literal("jpeg"),
  Type.Literal("png"),
  Type.Literal("docx"),
  Type.Literal("xlsx"),
]);

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const ISO_DATE_PATTERN = "^\\d{4}-\\d{2}-\\d{2}$";

export const UuidSchema = Type.String({ pattern: UUID_PATTERN });
export const IsoDateSchema = Type.String({ pattern: ISO_DATE_PATTERN });
export const NullableUuidSchema = Type.Union([UuidSchema, Type.Null()]);
export const NullableIsoDateSchema = Type.Union([IsoDateSchema, Type.Null()]);
export const NullableStringSchema = Type.Union([Type.String(), Type.Null()]);

export const KnowledgeVersionStatusSchema = Type.Union([
  Type.Literal("draft"),
  Type.Literal("published"),
  Type.Literal("archived"),
]);
export type KnowledgeVersionStatus = Static<typeof KnowledgeVersionStatusSchema>;

export const RuleProfileStatusSchema = Type.Union([
  Type.Literal("draft"),
  Type.Literal("active"),
  Type.Literal("archived"),
]);
export type RuleProfileStatus = Static<typeof RuleProfileStatusSchema>;

export const FaqCorrectionStatusSchema = Type.Union([
  Type.Literal("draft"),
  Type.Literal("published"),
  Type.Literal("archived"),
]);
export type FaqCorrectionStatus = Static<typeof FaqCorrectionStatusSchema>;

export const ALLOWED_SYSTEM_SETTING_KEYS = [
  "ai.external_data_transfer_enabled",
  "ai.default_mode",
  "knowledge.default_page_size",
  "calendar.unpublished_notice",
  "review.require_revision_reason",
] as const;

export const SystemSettingKeySchema = Type.Union([
  Type.Literal("ai.external_data_transfer_enabled"),
  Type.Literal("ai.default_mode"),
  Type.Literal("knowledge.default_page_size"),
  Type.Literal("calendar.unpublished_notice"),
  Type.Literal("review.require_revision_reason"),
]);
export type SystemSettingKey = Static<typeof SystemSettingKeySchema>;

// --- Reference scopes ---

export const DepartmentSummarySchema = Type.Object({
  id: UuidSchema,
  code: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1 }),
}, { additionalProperties: false });
export type DepartmentSummary = Static<typeof DepartmentSummarySchema>;

export const AcademicTermSummarySchema = Type.Object({
  id: UuidSchema,
  code: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1 }),
  startsAt: IsoDateSchema,
  endsAt: IsoDateSchema,
  active: Type.Boolean(),
}, { additionalProperties: false });
export type AcademicTermSummary = Static<typeof AcademicTermSummarySchema>;

export const PolicyVersionSummarySchema = Type.Object({
  id: UuidSchema,
  policyProfileId: UuidSchema,
  departmentId: UuidSchema,
  profileName: Type.String({ minLength: 1 }),
  version: Type.Integer({ minimum: 1 }),
  sourceRef: Type.String({ minLength: 1 }),
  isInstitutionVerified: Type.Boolean(),
  effectiveFrom: IsoDateSchema,
  effectiveTo: NullableIsoDateSchema,
}, { additionalProperties: false });
export type PolicyVersionSummary = Static<typeof PolicyVersionSummarySchema>;

export const KnowledgeScopesResponseSchema = Type.Object({
  departments: Type.Array(DepartmentSummarySchema),
  terms: Type.Array(AcademicTermSummarySchema),
}, { additionalProperties: false });
export type KnowledgeScopesResponse = Static<typeof KnowledgeScopesResponseSchema>;

export const AdminScopesResponseSchema = Type.Object({
  departments: Type.Array(DepartmentSummarySchema),
  terms: Type.Array(AcademicTermSummarySchema),
  policyVersions: Type.Array(PolicyVersionSummarySchema),
}, { additionalProperties: false });
export type AdminScopesResponse = Static<typeof AdminScopesResponseSchema>;

// --- Public Knowledge (§2.8) ---

export const KnowledgeSectionInputSchema = Type.Object({
  pageOrSectionRef: Type.String({ minLength: 1, maxLength: 200 }),
  contentText: Type.String({ minLength: 1, maxLength: 20_000 }),
}, { additionalProperties: false });
export type KnowledgeSectionInput = Static<typeof KnowledgeSectionInputSchema>;

export const KnowledgeSectionSchema = Type.Object({
  position: Type.Integer({ minimum: 1 }),
  pageOrSectionRef: Type.String({ minLength: 1 }),
  contentText: Type.String({ minLength: 1 }),
}, { additionalProperties: false });
export type KnowledgeSection = Static<typeof KnowledgeSectionSchema>;

export const KnowledgeCurrentVersionSummarySchema = Type.Object({
  versionId: UuidSchema,
  version: Type.Integer({ minimum: 1 }),
  revision: Type.Integer({ minimum: 1 }),
  effectiveFrom: IsoDateSchema,
  effectiveTo: NullableIsoDateSchema,
  sourceRef: Type.String({ minLength: 1 }),
  isInstitutionVerified: Type.Boolean(),
}, { additionalProperties: false });
export type KnowledgeCurrentVersionSummary = Static<typeof KnowledgeCurrentVersionSummarySchema>;

export const KnowledgeDocumentListItemSchema = Type.Object({
  id: UuidSchema,
  docType: Type.String({ minLength: 1 }),
  title: Type.String({ minLength: 1 }),
  departmentId: NullableUuidSchema,
  termId: NullableUuidSchema,
  currentVersion: KnowledgeCurrentVersionSummarySchema,
}, { additionalProperties: false });
export type KnowledgeDocumentListItem = Static<typeof KnowledgeDocumentListItemSchema>;

export const KnowledgeDocumentListResponseSchema = Type.Object({
  items: Type.Array(KnowledgeDocumentListItemSchema),
  nextCursor: NullableStringSchema,
  hasMore: Type.Boolean(),
}, { additionalProperties: false });
export type KnowledgeDocumentListResponse = Static<typeof KnowledgeDocumentListResponseSchema>;

export const KnowledgeVersionDetailSchema = Type.Object({
  versionId: UuidSchema,
  version: Type.Integer({ minimum: 1 }),
  revision: Type.Integer({ minimum: 1 }),
  status: Type.Union([Type.Literal("published"), Type.Literal("archived")]),
  effectiveFrom: IsoDateSchema,
  effectiveTo: NullableIsoDateSchema,
  isEffectiveNow: Type.Boolean(),
  effectiveLabel: Type.String({ minLength: 1 }),
  sourceRef: Type.String({ minLength: 1 }),
  isInstitutionVerified: Type.Boolean(),
  downloadPath: NullableStringSchema,
  sections: Type.Array(KnowledgeSectionSchema),
}, { additionalProperties: false });
export type KnowledgeVersionDetail = Static<typeof KnowledgeVersionDetailSchema>;

export const KnowledgeDocumentDetailResponseSchema = Type.Object({
  id: UuidSchema,
  docType: Type.String({ minLength: 1 }),
  title: Type.String({ minLength: 1 }),
  departmentId: NullableUuidSchema,
  termId: NullableUuidSchema,
  currentVersion: Type.Union([KnowledgeVersionDetailSchema, Type.Null()]),
  versions: Type.Array(KnowledgeVersionDetailSchema),
}, { additionalProperties: false });
export type KnowledgeDocumentDetailResponse = Static<typeof KnowledgeDocumentDetailResponseSchema>;

export const CalendarEventPublicSchema = Type.Object({
  eventId: UuidSchema,
  eventType: Type.String({ minLength: 1 }),
  label: Type.String({ minLength: 1 }),
  eventDate: NullableIsoDateSchema,
  isPublished: Type.Boolean(),
  publishedAt: NullableStringSchema,
  sourceRef: NullableStringSchema,
  isInstitutionVerified: Type.Boolean(),
}, { additionalProperties: false });
export type CalendarEventPublic = Static<typeof CalendarEventPublicSchema>;

export const KnowledgeCalendarResponseSchema = Type.Object({
  departmentId: UuidSchema,
  termId: UuidSchema,
  isInstitutionVerified: Type.Boolean(),
  unpublishedNotice: Type.String({ minLength: 1 }),
  items: Type.Array(CalendarEventPublicSchema),
}, { additionalProperties: false });
export type KnowledgeCalendarResponse = Static<typeof KnowledgeCalendarResponseSchema>;

// --- FAQ Corrections (§2.8) ---

export const FaqCorrectionSchema = Type.Object({
  id: UuidSchema,
  departmentId: UuidSchema,
  questionNormalized: Type.String({ minLength: 1 }),
  correctedAnswer: Type.String({ minLength: 1 }),
  sourceKnowledgeVersionId: NullableUuidSchema,
  piiScrubbed: Type.Boolean(),
  status: FaqCorrectionStatusSchema,
  approvedByUserId: NullableUuidSchema,
  version: Type.Integer({ minimum: 1 }),
  updatedAt: Type.String({ minLength: 1 }),
}, { additionalProperties: false });
export type FaqCorrection = Static<typeof FaqCorrectionSchema>;

export const FaqCorrectionListResponseSchema = Type.Object({
  items: Type.Array(FaqCorrectionSchema),
  nextCursor: NullableStringSchema,
  hasMore: Type.Boolean(),
}, { additionalProperties: false });
export type FaqCorrectionListResponse = Static<typeof FaqCorrectionListResponseSchema>;

export const CreateFaqCorrectionBodySchema = Type.Object({
  departmentId: UuidSchema,
  questionNormalized: Type.String({ minLength: 1, maxLength: 1000 }),
  correctedAnswer: Type.String({ minLength: 1, maxLength: 4000 }),
  sourceKnowledgeVersionId: Type.Optional(NullableUuidSchema),
  piiScrubbed: Type.Boolean(),
  publish: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export type CreateFaqCorrectionBody = Static<typeof CreateFaqCorrectionBodySchema>;

export const CreateFaqCorrectionResponseSchema = Type.Object({
  id: UuidSchema,
  departmentId: UuidSchema,
  questionNormalized: Type.String({ minLength: 1 }),
  correctedAnswer: Type.String({ minLength: 1 }),
  sourceKnowledgeVersionId: NullableUuidSchema,
  piiScrubbed: Type.Boolean(),
  status: FaqCorrectionStatusSchema,
  approvedByUserId: NullableUuidSchema,
  version: Type.Integer({ minimum: 1 }),
  updatedAt: Type.String({ minLength: 1 }),
  retrievalIndexUpdated: Type.Boolean(),
}, { additionalProperties: false });
export type CreateFaqCorrectionResponse = Static<typeof CreateFaqCorrectionResponseSchema>;

export const UpdateFaqCorrectionBodySchema = Type.Object({
  correctedAnswer: Type.Optional(Type.String({ minLength: 1, maxLength: 4000 })),
  sourceKnowledgeVersionId: Type.Optional(NullableUuidSchema),
  piiScrubbed: Type.Optional(Type.Boolean()),
  status: Type.Optional(FaqCorrectionStatusSchema),
  expectedVersion: Type.Integer({ minimum: 1 }),
}, { additionalProperties: false });
export type UpdateFaqCorrectionBody = Static<typeof UpdateFaqCorrectionBodySchema>;

export const UpdateFaqCorrectionResponseSchema = CreateFaqCorrectionResponseSchema;
export type UpdateFaqCorrectionResponse = Static<typeof UpdateFaqCorrectionResponseSchema>;

// --- Admin Users (§2.9) ---

export const AdminUserAssignmentSchema = Type.Object({
  role: LocalRoleSchema,
  departmentId: NullableUuidSchema,
}, { additionalProperties: false });
export type AdminUserAssignment = Static<typeof AdminUserAssignmentSchema>;

export const AdminUserSchema = Type.Object({
  id: UuidSchema,
  accountHandle: Type.String({ minLength: 1 }),
  displayName: Type.String({ minLength: 1 }),
  isSynthetic: Type.Boolean(),
  roles: Type.Array(LocalRoleSchema),
  departmentId: NullableUuidSchema,
  assignedDepartmentIds: Type.Array(UuidSchema),
  assignments: Type.Array(AdminUserAssignmentSchema),
  active: Type.Boolean(),
  version: Type.Integer({ minimum: 1 }),
}, { additionalProperties: false });
export type AdminUser = Static<typeof AdminUserSchema>;

export const AdminUserListResponseSchema = Type.Object({
  items: Type.Array(AdminUserSchema),
  nextCursor: NullableStringSchema,
  hasMore: Type.Boolean(),
}, { additionalProperties: false });
export type AdminUserListResponse = Static<typeof AdminUserListResponseSchema>;

export const CreateAdminUserBodySchema = Type.Object({
  displayName: Type.String({ minLength: 1, maxLength: 200 }),
  accountHandle: Type.String({ minLength: 2, maxLength: 100, pattern: "^[a-z0-9-]+$" }),
  roles: Type.Array(LocalRoleSchema, { minItems: 1 }),
  assignedDepartmentIds: Type.Array(UuidSchema),
  departmentId: Type.Optional(NullableUuidSchema),
  studentNumber: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  contactEmail: Type.Optional(Type.String({ minLength: 3, maxLength: 254, pattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$" })),
  isSynthetic: Type.Boolean(),
}, { additionalProperties: false });
export type CreateAdminUserBody = Static<typeof CreateAdminUserBodySchema>;

export const UpdateAdminUserRolesBodySchema = Type.Object({
  roles: Type.Array(LocalRoleSchema, { minItems: 1 }),
  assignedDepartmentIds: Type.Array(UuidSchema),
  departmentId: Type.Optional(NullableUuidSchema),
  active: Type.Optional(Type.Boolean()),
  expectedVersion: Type.Integer({ minimum: 1 }),
}, { additionalProperties: false });
export type UpdateAdminUserRolesBody = Static<typeof UpdateAdminUserRolesBodySchema>;

// --- Admin Settings (§2.9) ---

export const SystemSettingSchema = Type.Object({
  settingKey: SystemSettingKeySchema,
  departmentId: NullableUuidSchema,
  valueJson: Type.Unknown(),
  version: Type.Integer({ minimum: 1 }),
  updatedAt: Type.String({ minLength: 1 }),
}, { additionalProperties: false });
export type SystemSetting = Static<typeof SystemSettingSchema>;

export const SystemSettingListResponseSchema = Type.Object({
  items: Type.Array(SystemSettingSchema),
}, { additionalProperties: false });
export type SystemSettingListResponse = Static<typeof SystemSettingListResponseSchema>;

export const UpdateSystemSettingBodySchema = Type.Object({
  departmentId: Type.Optional(NullableUuidSchema),
  valueJson: Type.Unknown(),
  expectedVersion: Type.Integer({ minimum: 0 }),
}, { additionalProperties: false });
export type UpdateSystemSettingBody = Static<typeof UpdateSystemSettingBodySchema>;

// --- Admin Knowledge (§2.9) ---

export const AdminKnowledgeVersionSchema = Type.Object({
  versionId: UuidSchema,
  version: Type.Integer({ minimum: 1 }),
  revision: Type.Integer({ minimum: 1 }),
  status: KnowledgeVersionStatusSchema,
  effectiveFrom: IsoDateSchema,
  effectiveTo: NullableIsoDateSchema,
  sourceRef: Type.String({ minLength: 1 }),
  isInstitutionVerified: Type.Boolean(),
  sectionCount: Type.Integer({ minimum: 0 }),
  createdAt: Type.String({ minLength: 1 }),
}, { additionalProperties: false });
export type AdminKnowledgeVersion = Static<typeof AdminKnowledgeVersionSchema>;

export const AdminKnowledgeDocumentSchema = Type.Object({
  id: UuidSchema,
  docType: Type.String({ minLength: 1 }),
  title: Type.String({ minLength: 1 }),
  departmentId: NullableUuidSchema,
  termId: NullableUuidSchema,
  createdAt: Type.String({ minLength: 1 }),
  versions: Type.Array(AdminKnowledgeVersionSchema),
}, { additionalProperties: false });
export type AdminKnowledgeDocument = Static<typeof AdminKnowledgeDocumentSchema>;

export const AdminKnowledgeDocumentListResponseSchema = Type.Object({
  items: Type.Array(AdminKnowledgeDocumentSchema),
  nextCursor: NullableStringSchema,
  hasMore: Type.Boolean(),
}, { additionalProperties: false });
export type AdminKnowledgeDocumentListResponse = Static<typeof AdminKnowledgeDocumentListResponseSchema>;

export const CreateAdminKnowledgeDocumentBodySchema = Type.Object({
  knowledgeDocId: Type.Optional(UuidSchema),
  docType: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
  departmentId: Type.Optional(NullableUuidSchema),
  termId: Type.Optional(NullableUuidSchema),
  effectiveFrom: IsoDateSchema,
  effectiveTo: Type.Optional(NullableIsoDateSchema),
  sourceRef: Type.String({ minLength: 1, maxLength: 500 }),
  isInstitutionVerified: Type.Optional(Type.Boolean()),
  status: Type.Optional(Type.Union([Type.Literal("draft"), Type.Literal("published")])),
  sections: Type.Array(KnowledgeSectionInputSchema, { minItems: 1, maxItems: 100 }),
  // Dosya alanı G08-P02'yi bekler; gönderilirse rota 415 döner.
  file: Type.Optional(Type.Unknown()),
}, { additionalProperties: false });
export type CreateAdminKnowledgeDocumentBody = Static<typeof CreateAdminKnowledgeDocumentBodySchema>;

export const CreateAdminKnowledgeDocumentResponseSchema = Type.Object({
  knowledgeDocId: UuidSchema,
  versionId: UuidSchema,
  version: Type.Integer({ minimum: 1 }),
  revision: Type.Integer({ minimum: 1 }),
  status: Type.Union([Type.Literal("draft"), Type.Literal("published")]),
  effectiveFrom: IsoDateSchema,
  effectiveTo: NullableIsoDateSchema,
  sourceRef: Type.String({ minLength: 1 }),
  isInstitutionVerified: Type.Boolean(),
}, { additionalProperties: false });
export type CreateAdminKnowledgeDocumentResponse = Static<typeof CreateAdminKnowledgeDocumentResponseSchema>;

export const UpdateAdminKnowledgeVersionBodySchema = Type.Object({
  status: KnowledgeVersionStatusSchema,
  effectiveFrom: Type.Optional(IsoDateSchema),
  effectiveTo: Type.Optional(NullableIsoDateSchema),
  expectedVersion: Type.Integer({ minimum: 1 }),
}, { additionalProperties: false });
export type UpdateAdminKnowledgeVersionBody = Static<typeof UpdateAdminKnowledgeVersionBodySchema>;

export const UpdateAdminKnowledgeVersionResponseSchema = Type.Object({
  knowledgeDocId: UuidSchema,
  versionId: UuidSchema,
  version: Type.Integer({ minimum: 1 }),
  revision: Type.Integer({ minimum: 1 }),
  status: KnowledgeVersionStatusSchema,
  effectiveFrom: IsoDateSchema,
  effectiveTo: NullableIsoDateSchema,
  sourceRef: Type.String({ minLength: 1 }),
  isInstitutionVerified: Type.Boolean(),
  retrievalIndexUpdated: Type.Boolean(),
}, { additionalProperties: false });
export type UpdateAdminKnowledgeVersionResponse = Static<typeof UpdateAdminKnowledgeVersionResponseSchema>;

// --- Admin Calendar (§2.9) ---

export const AdminCalendarEventInputSchema = Type.Object({
  eventType: Type.String({ minLength: 1, maxLength: 80 }),
  label: Type.String({ minLength: 1, maxLength: 200 }),
  eventDate: NullableIsoDateSchema,
  isPublished: Type.Boolean(),
  sourceRef: Type.Optional(NullableStringSchema),
}, { additionalProperties: false });
export type AdminCalendarEventInput = Static<typeof AdminCalendarEventInputSchema>;

export const PutAdminCalendarBodySchema = Type.Object({
  expectedVersion: Type.Optional(Type.Integer({ minimum: 0 })),
  items: Type.Array(AdminCalendarEventInputSchema, { maxItems: 50 }),
}, { additionalProperties: false });
export type PutAdminCalendarBody = Static<typeof PutAdminCalendarBodySchema>;

export const AdminCalendarResponseSchema = Type.Object({
  departmentId: UuidSchema,
  termId: UuidSchema,
  version: Type.Integer({ minimum: 0 }),
  isInstitutionVerified: Type.Boolean(),
  items: Type.Array(CalendarEventPublicSchema),
}, { additionalProperties: false });
export type AdminCalendarResponse = Static<typeof AdminCalendarResponseSchema>;

// --- Admin Rule Profiles (§2.9) ---

export const CalendarRuleInputSchema = Type.Object({
  parameterKey: Type.String({ minLength: 1, maxLength: 80 }),
  value: Type.String({ minLength: 1, maxLength: 200 }),
  unit: Type.String({ minLength: 1, maxLength: 40 }),
}, { additionalProperties: false });
export type CalendarRuleInput = Static<typeof CalendarRuleInputSchema>;

export const RuleProfileSchema = Type.Object({
  ruleSetVersionId: UuidSchema,
  policyVersionId: UuidSchema,
  departmentId: UuidSchema,
  termId: UuidSchema,
  internshipType: Type.String({ minLength: 1 }),
  version: Type.Integer({ minimum: 1 }),
  revision: Type.Integer({ minimum: 1 }),
  status: RuleProfileStatusSchema,
  isActive: Type.Boolean(),
  isInstitutionVerified: Type.Boolean(),
  acceptedDocumentTypes: Type.Array(LocalDocumentTypeSchema),
  calendarRules: Type.Array(CalendarRuleInputSchema),
  sourceRef: Type.String({ minLength: 1 }),
  createdAt: Type.String({ minLength: 1 }),
}, { additionalProperties: false });
export type RuleProfile = Static<typeof RuleProfileSchema>;

export const RuleProfileListResponseSchema = Type.Object({
  items: Type.Array(RuleProfileSchema),
}, { additionalProperties: false });
export type RuleProfileListResponse = Static<typeof RuleProfileListResponseSchema>;

export const CreateRuleProfileBodySchema = Type.Object({
  baseRuleSetVersionId: Type.Optional(UuidSchema),
  policyVersionId: UuidSchema,
  departmentId: UuidSchema,
  termId: UuidSchema,
  internshipType: Type.String({ minLength: 1, maxLength: 80 }),
  acceptedDocumentTypes: Type.Array(LocalDocumentTypeSchema, { minItems: 1, maxItems: 5 }),
  calendarRules: Type.Array(CalendarRuleInputSchema, { maxItems: 30 }),
  sourceRef: Type.String({ minLength: 1, maxLength: 500 }),
  isInstitutionVerified: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export type CreateRuleProfileBody = Static<typeof CreateRuleProfileBodySchema>;

export const ActivateRuleProfileBodySchema = Type.Object({
  expectedVersion: Type.Integer({ minimum: 1 }),
}, { additionalProperties: false });
export type ActivateRuleProfileBody = Static<typeof ActivateRuleProfileBodySchema>;

export const ActivateRuleProfileResponseSchema = Type.Object({
  ruleSetVersionId: UuidSchema,
  departmentId: UuidSchema,
  termId: UuidSchema,
  internshipType: Type.String({ minLength: 1 }),
  version: Type.Integer({ minimum: 1 }),
  revision: Type.Integer({ minimum: 1 }),
  status: Type.Literal("active"),
  isActive: Type.Literal(true),
  isInstitutionVerified: Type.Boolean(),
  previousActiveRuleSetVersionId: NullableUuidSchema,
}, { additionalProperties: false });
export type ActivateRuleProfileResponse = Static<typeof ActivateRuleProfileResponseSchema>;

// --- Admin Audit Events (§2.9) ---

export const AuditEventItemSchema = Type.Object({
  id: UuidSchema,
  actorUserId: NullableUuidSchema,
  actorRole: Type.Union([LocalRoleSchema, Type.Literal("system")]),
  action: Type.String({ minLength: 1 }),
  targetType: Type.String({ minLength: 1 }),
  targetId: Type.String({ minLength: 1 }),
  departmentId: NullableUuidSchema,
  requestId: Type.String({ minLength: 1 }),
  createdAt: Type.String({ minLength: 1 }),
}, { additionalProperties: false });
export type AuditEventItem = Static<typeof AuditEventItemSchema>;

export const AuditEventListResponseSchema = Type.Object({
  items: Type.Array(AuditEventItemSchema),
  nextCursor: NullableStringSchema,
  hasMore: Type.Boolean(),
}, { additionalProperties: false });
export type AuditEventListResponse = Static<typeof AuditEventListResponseSchema>;
