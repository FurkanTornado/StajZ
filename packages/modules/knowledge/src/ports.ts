import type {
  AcademicTermSummary,
  AdminKnowledgeDocument,
  AdminUser,
  AdminUserAssignment,
  AuditEventItem,
  CalendarRuleInput,
  DepartmentSummary,
  DocumentType,
  FaqCorrection,
  FaqCorrectionStatus,
  KnowledgeSection,
  KnowledgeSectionInput,
  KnowledgeVersionStatus,
  PolicyVersionSummary,
  Role,
  RuleProfile,
  RuleProfileStatus,
  SystemSetting,
  SystemSettingKey,
} from "@stajz/contracts";
import type { ActorContext } from "@stajz/identity";

export type MutationContext = {
  actor: ActorContext;
  requestId: string;
  now: Date;
};

export type AuditRecordInput = {
  actorUserId: string;
  actorRole: Role;
  action: string;
  targetType: string;
  targetId: string;
  departmentId: string | null;
  requestId: string;
  metadata: Record<string, unknown>;
};

export type StoredKnowledgeDocument = {
  id: string;
  institutionId: string;
  departmentId: string | null;
  termId: string | null;
  docType: string;
  title: string;
  createdAt: string;
};

export type StoredKnowledgeVersion = {
  versionId: string;
  knowledgeDocumentId: string;
  version: number;
  revision: number;
  status: KnowledgeVersionStatus;
  effectiveFrom: string;
  effectiveTo: string | null;
  sourceRef: string;
  isInstitutionVerified: boolean;
  createdAt: string;
  sections: KnowledgeSection[];
};

export type StoredKnowledgeDocumentWithVersions = StoredKnowledgeDocument & {
  versions: StoredKnowledgeVersion[];
};

export type StoredCalendarEvent = {
  eventId: string;
  eventType: string;
  label: string;
  eventDate: string | null;
  isPublished: boolean;
  publishedAt: string | null;
  sourceRef: string | null;
};

export type StoredCalendar = {
  calendarId: string | null;
  departmentId: string;
  termId: string;
  version: number;
  items: StoredCalendarEvent[];
};

export type ScopePort = {
  listDepartments(): Promise<DepartmentSummary[]>;
  listAcademicTerms(): Promise<AcademicTermSummary[]>;
  listPolicyVersions(): Promise<PolicyVersionSummary[]>;
  findDefaultInstitutionId(): Promise<string | null>;
  departmentExists(departmentId: string): Promise<boolean>;
  departmentsExist(departmentIds: readonly string[]): Promise<boolean>;
  termExists(termId: string): Promise<boolean>;
  findDepartmentScope(departmentId: string): Promise<{ id: string; institutionId: string } | null>;
  findTermScope(termId: string): Promise<{ id: string; institutionId: string; startsAt: string; endsAt: string } | null>;
  findPolicyVersionScope(policyVersionId: string): Promise<{
    id: string;
    departmentId: string;
    effectiveFrom: string;
    effectiveTo: string | null;
  } | null>;
  findKnowledgeVersionScope(versionId: string): Promise<{
    versionId: string;
    status: KnowledgeVersionStatus;
    institutionId: string;
    departmentId: string | null;
  } | null>;
};

export type KnowledgePort = {
  listPublicEffectiveDocuments(query: {
    todayIstanbul: string;
    departmentId?: string;
    termId?: string;
    docType?: string;
    limit: number;
    cursorId?: string;
    cursorCreatedAt?: string;
  }): Promise<{
    items: Array<{
      document: StoredKnowledgeDocument;
      currentVersion: StoredKnowledgeVersion;
    }>;
    hasMore: boolean;
  }>;
  findDocumentWithVersions(knowledgeDocId: string): Promise<StoredKnowledgeDocumentWithVersions | null>;
  findVersionWithSections(knowledgeDocId: string, versionId: string): Promise<{
    document: StoredKnowledgeDocument;
    version: StoredKnowledgeVersion;
  } | null>;
  listAdminDocuments(query: {
    departmentId?: string;
    termId?: string;
    docType?: string;
    status?: KnowledgeVersionStatus;
    limit: number;
    cursorId?: string;
    cursorCreatedAt?: string;
  }): Promise<{ items: AdminKnowledgeDocument[]; hasMore: boolean }>;
  createDocumentOrVersion(input: {
    storageObject?: { id: string; bucket: string; key: string; checksum: string; byteSize: number };
    knowledgeDocId?: string;
    institutionId?: string;
    departmentId: string | null;
    termId: string | null;
    docType?: string;
    title?: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    sourceRef: string;
    status: "draft" | "published";
    sections: KnowledgeSectionInput[];
    audit: AuditRecordInput;
  }): Promise<{
    knowledgeDocId: string;
    versionId: string;
    version: number;
    revision: number;
    status: "draft" | "published";
    effectiveFrom: string;
    effectiveTo: string | null;
    sourceRef: string;
    isInstitutionVerified: boolean;
  }>;
  updateVersion(input: {
    knowledgeDocId: string;
    versionId: string;
    status: KnowledgeVersionStatus;
    effectiveFrom?: string;
    effectiveTo?: string | null;
    expectedRevision: number;
    audit: AuditRecordInput;
  }): Promise<{
    knowledgeDocId: string;
    versionId: string;
    version: number;
    revision: number;
    status: KnowledgeVersionStatus;
    effectiveFrom: string;
    effectiveTo: string | null;
    sourceRef: string;
    isInstitutionVerified: boolean;
    previousStatus: KnowledgeVersionStatus;
  }>;
};

export type CalendarPort = {
  findCalendar(departmentId: string, termId: string): Promise<StoredCalendar>;
  replaceCalendar(input: {
    departmentId: string;
    termId: string;
    expectedVersion?: number;
    now: Date;
    items: Array<{
      eventType: string;
      label: string;
      eventDate: string | null;
      isPublished: boolean;
      sourceRef: string | null;
    }>;
    audit: AuditRecordInput;
  }): Promise<StoredCalendar>;
};

export type FaqCorrectionPort = {
  listFaqCorrections(query: {
    departmentIds?: readonly string[];
    status?: FaqCorrectionStatus;
    limit: number;
    cursorId?: string;
    cursorUpdatedAt?: string;
  }): Promise<{ items: FaqCorrection[]; hasMore: boolean }>;
  findFaqCorrectionById(correctionId: string): Promise<FaqCorrection | null>;
  createFaqCorrection(input: {
    departmentId: string;
    questionNormalized: string;
    correctedAnswer: string;
    sourceKnowledgeVersionId: string | null;
    piiScrubbed: boolean;
    status: FaqCorrectionStatus;
    approvedByUserId: string | null;
    now: Date;
    audit: AuditRecordInput;
  }): Promise<FaqCorrection>;
  updateFaqCorrection(input: {
    correctionId: string;
    correctedAnswer?: string;
    sourceKnowledgeVersionId?: string | null;
    piiScrubbed?: boolean;
    status?: FaqCorrectionStatus;
    approvedByUserId?: string | null;
    expectedVersion: number;
    now: Date;
    audit: AuditRecordInput;
  }): Promise<FaqCorrection>;
};

export type RuleProfilePort = {
  listRuleProfiles(query: {
    departmentId?: string;
    termId?: string;
    internshipType?: string;
    status?: RuleProfileStatus;
  }): Promise<RuleProfile[]>;
  findRuleProfileById(ruleSetVersionId: string): Promise<RuleProfile | null>;
  createDraftRuleProfile(input: {
    baseRuleSetVersionId?: string;
    policyVersionId: string;
    departmentId: string;
    termId: string;
    internshipType: string;
    acceptedDocumentTypes: DocumentType[];
    calendarRules: CalendarRuleInput[];
    sourceRef: string;
    audit: AuditRecordInput;
  }): Promise<RuleProfile>;
  activateRuleProfile(input: {
    ruleSetVersionId: string;
    expectedRevision: number;
    audit: AuditRecordInput;
  }): Promise<{
    ruleSetVersionId: string;
    departmentId: string;
    termId: string;
    internshipType: string;
    version: number;
    revision: number;
    status: "active";
    isActive: true;
    isInstitutionVerified: boolean;
    previousActiveRuleSetVersionId: string | null;
  }>;
};

export type AdminUserPort = {
  listUsers(query: {
    role?: Role;
    departmentId?: string;
    limit: number;
    cursorHandle?: string;
    cursorId?: string;
  }): Promise<{ items: AdminUser[]; hasMore: boolean }>;
  findUserById(userId: string): Promise<AdminUser | null>;
  createSyntheticUser(input: {
    displayName: string;
    accountHandle: string;
    studentNumber?: string;
    contactEmail?: string;
    assignments: AdminUserAssignment[];
    audit: AuditRecordInput;
  }): Promise<AdminUser>;
  updateUserRoles(input: {
    userId: string;
    assignments: AdminUserAssignment[];
    active: boolean;
    expectedVersion: number;
    revokeSessions: boolean;
    enforceNotLastActiveAdmin: boolean;
    now: Date;
    audit: AuditRecordInput;
  }): Promise<AdminUser>;
};

export type SystemSettingPort = {
  listSettings(departmentId?: string): Promise<SystemSetting[]>;
  findEffectiveSettingValue(settingKey: SystemSettingKey, departmentId?: string): Promise<unknown | undefined>;
  upsertSetting(input: {
    settingKey: SystemSettingKey;
    departmentId: string | null;
    valueJson: unknown;
    expectedVersion: number;
    updatedByUserId: string;
    now: Date;
    audit: AuditRecordInput;
  }): Promise<SystemSetting>;
};

export type AuditEventPort = {
  listAuditEvents(query: {
    actorUserId?: string;
    action?: string;
    targetType?: string;
    limit: number;
    cursorCreatedAt?: string;
    cursorId?: string;
  }): Promise<{ items: AuditEventItem[]; hasMore: boolean }>;
};

export type KnowledgeModulePorts = {
  scopes: ScopePort;
  knowledge: KnowledgePort;
  calendars: CalendarPort;
  faqCorrections: FaqCorrectionPort;
  ruleProfiles: RuleProfilePort;
  adminUsers: AdminUserPort;
  systemSettings: SystemSettingPort;
  auditEvents: AuditEventPort;
};
