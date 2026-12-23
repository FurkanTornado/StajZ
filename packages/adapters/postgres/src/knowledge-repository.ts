import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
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
  KnowledgeVersionStatus,
  PolicyVersionSummary,
  Role,
  RuleProfile,
  RuleProfileStatus,
  SystemSetting,
  SystemSettingKey,
} from "@stajz/contracts";
import {
  conflict,
  KnowledgeFailure,
  notFound,
  unprocessable,
  type AuditRecordInput,
  type KnowledgeModulePorts,
  type StoredCalendar,
  type StoredKnowledgeDocument,
  type StoredKnowledgeDocumentWithVersions,
  type StoredKnowledgeVersion,
} from "@stajz/knowledge";
import * as baseSchema from "./schema.js";
import * as sharedSchema from "./schema-shared.js";
import * as knowledgeSchema from "./schema-knowledge.js";

export * from "./schema-knowledge.js";

type Database = NodePgDatabase<typeof baseSchema>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type QueryExecutor = Database | Transaction;

function pgErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (error as { cause?: { code?: unknown } }).cause;
  return typeof cause?.code === "string" ? cause.code : undefined;
}

function pgErrorConstraint(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const direct = (error as { constraint?: unknown }).constraint;
  if (typeof direct === "string") return direct;
  const cause = (error as { cause?: unknown }).cause;
  return typeof cause === "object" && cause !== null && typeof (cause as { constraint?: unknown }).constraint === "string"
    ? (cause as { constraint: string }).constraint
    : undefined;
}

function mapPgError(error: unknown, conflictMessage = "Eşzamanlı güncelleme çakışması oluştu."): never {
  if (error instanceof KnowledgeFailure) throw error;
  const code = pgErrorCode(error);
  if (code === "23505") {
    const constraint = pgErrorConstraint(error) ?? "";
    if (constraint.includes("student_profiles") && constraint.includes("student_number")) throw conflict("Bu bölümde öğrenci numarası zaten kullanılıyor.", "STUDENT_NUMBER_CONFLICT");
    throw conflict(conflictMessage, "CONFLICT");
  }
  if (code === "40001" || code === "40P01") {
    throw conflict("Eşzamanlı işlem çakıştı. Yeniden deneyin.", "CONCURRENT_CONFLICT");
  }
  throw error;
}

async function insertAudit(tx: QueryExecutor, audit: AuditRecordInput): Promise<void> {
  await tx.insert(baseSchema.auditEvents).values({
    id: randomUUID(),
    actorUserId: audit.actorUserId,
    actorRole: audit.actorRole,
    action: audit.action,
    targetType: audit.targetType,
    targetId: audit.targetId,
    departmentId: audit.departmentId,
    requestId: audit.requestId,
    metadata: audit.metadata,
  });
}

function toAdminUser(
  user: { id: string; accountHandle: string; displayName: string; isSynthetic: boolean; active: boolean; version: number },
  assignments: AdminUserAssignment[],
): AdminUser {
  const sortedAssignments = [...assignments].sort((left, right) => {
    const roleCmp = left.role.localeCompare(right.role);
    if (roleCmp !== 0) return roleCmp;
    return (left.departmentId ?? "").localeCompare(right.departmentId ?? "");
  });
  const roles = [...new Set(sortedAssignments.map((item) => item.role))];
  const assignedDepartmentIds = [...new Set(
    sortedAssignments.flatMap((item) => (item.role === "commission" && item.departmentId !== null ? [item.departmentId] : [])),
  )];
  const studentDepartmentId = sortedAssignments.find((item) => item.role === "student")?.departmentId ?? null;
  return {
    id: user.id,
    accountHandle: user.accountHandle,
    displayName: user.displayName,
    isSynthetic: user.isSynthetic,
    roles,
    departmentId: studentDepartmentId,
    assignedDepartmentIds,
    assignments: sortedAssignments,
    active: user.active,
    version: user.version,
  };
}

export class PostgresKnowledgeRepository {
  constructor(
    private readonly db: Database,
    private readonly inTransaction = false,
  ) {}

  static forTransactionClient(client: PoolClient): PostgresKnowledgeRepository {
    return new PostgresKnowledgeRepository(drizzle(client, { schema: baseSchema }), true);
  }

  private runInTransaction<T>(work: (tx: QueryExecutor) => Promise<T>): Promise<T> {
    if (this.inTransaction) {
      return work(this.db);
    }
    return this.db.transaction(work);
  }

  ports(): KnowledgeModulePorts {
    return {
      scopes: {
        listDepartments: () => this.listDepartments(),
        listAcademicTerms: () => this.listAcademicTerms(),
        listPolicyVersions: () => this.listPolicyVersions(),
        findDefaultInstitutionId: () => this.findDefaultInstitutionId(),
        departmentExists: (id) => this.departmentExists(id),
        departmentsExist: (ids) => this.departmentsExist(ids),
        termExists: (id) => this.termExists(id),
        findDepartmentScope: (id) => this.findDepartmentScope(id),
        findTermScope: (id) => this.findTermScope(id),
        findPolicyVersionScope: (id) => this.findPolicyVersionScope(id),
        findKnowledgeVersionScope: (id) => this.findKnowledgeVersionScope(id),
      },
      knowledge: {
        listPublicEffectiveDocuments: (query) => this.listPublicEffectiveDocuments(query),
        findDocumentWithVersions: (id) => this.findDocumentWithVersions(id),
        findVersionWithSections: (docId, versionId) => this.findVersionWithSections(docId, versionId),
        listAdminDocuments: (query) => this.listAdminDocuments(query),
        createDocumentOrVersion: (input) => this.createDocumentOrVersion(input),
        updateVersion: (input) => this.updateVersion(input),
      },
      calendars: {
        findCalendar: (departmentId, termId) => this.findCalendar(departmentId, termId),
        replaceCalendar: (input) => this.replaceCalendar(input),
      },
      faqCorrections: {
        listFaqCorrections: (query) => this.listFaqCorrections(query),
        findFaqCorrectionById: (id) => this.findFaqCorrectionById(id),
        createFaqCorrection: (input) => this.createFaqCorrection(input),
        updateFaqCorrection: (input) => this.updateFaqCorrection(input),
      },
      ruleProfiles: {
        listRuleProfiles: (query) => this.listRuleProfiles(query),
        findRuleProfileById: (id) => this.findRuleProfileById(id),
        createDraftRuleProfile: (input) => this.createDraftRuleProfile(input),
        activateRuleProfile: (input) => this.activateRuleProfile(input),
      },
      adminUsers: {
        listUsers: (query) => this.listUsers(query),
        findUserById: (id) => this.findUserById(id),
        createSyntheticUser: (input) => this.createSyntheticUser(input),
        updateUserRoles: (input) => this.updateUserRoles(input),
      },
      systemSettings: {
        listSettings: (departmentId) => this.listSettings(departmentId),
        findEffectiveSettingValue: (settingKey, departmentId) => this.findEffectiveSettingValue(settingKey, departmentId),
        upsertSetting: (input) => this.upsertSetting(input),
      },
      auditEvents: {
        listAuditEvents: (query) => this.listAuditEvents(query),
      },
    };
  }

  // --- Scopes ---

  private async listDepartments(): Promise<DepartmentSummary[]> {
    return await this.db
      .select({ id: baseSchema.departments.id, code: baseSchema.departments.code, name: baseSchema.departments.name })
      .from(baseSchema.departments)
      .orderBy(asc(baseSchema.departments.code), asc(baseSchema.departments.id));
  }

  private async listAcademicTerms(): Promise<AcademicTermSummary[]> {
    return await this.db
      .select({
        id: sharedSchema.academicTerms.id,
        code: sharedSchema.academicTerms.code,
        name: sharedSchema.academicTerms.name,
        startsAt: sharedSchema.academicTerms.startsAt,
        endsAt: sharedSchema.academicTerms.endsAt,
        active: sharedSchema.academicTerms.active,
      })
      .from(sharedSchema.academicTerms)
      .orderBy(desc(sharedSchema.academicTerms.active), desc(sharedSchema.academicTerms.startsAt), asc(sharedSchema.academicTerms.id));
  }

  private async listPolicyVersions(): Promise<PolicyVersionSummary[]> {
    return await this.db
      .select({
        id: sharedSchema.policyVersions.id,
        policyProfileId: sharedSchema.policyVersions.policyProfileId,
        departmentId: sharedSchema.policyProfiles.departmentId,
        profileName: sharedSchema.policyProfiles.name,
        version: sharedSchema.policyVersions.version,
        sourceRef: sharedSchema.policyVersions.sourceRef,
        isInstitutionVerified: sharedSchema.policyVersions.isInstitutionVerified,
        effectiveFrom: sharedSchema.policyVersions.effectiveFrom,
        effectiveTo: sharedSchema.policyVersions.effectiveTo,
      })
      .from(sharedSchema.policyVersions)
      .innerJoin(sharedSchema.policyProfiles, eq(sharedSchema.policyProfiles.id, sharedSchema.policyVersions.policyProfileId))
      .orderBy(asc(sharedSchema.policyProfiles.code), desc(sharedSchema.policyVersions.version));
  }

  private async findDefaultInstitutionId(): Promise<string | null> {
    const [row] = await this.db
      .select({ id: baseSchema.institutions.id })
      .from(baseSchema.institutions)
      .orderBy(asc(baseSchema.institutions.createdAt), asc(baseSchema.institutions.id))
      .limit(1);
    return row?.id ?? null;
  }

  private async departmentExists(departmentId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: baseSchema.departments.id })
      .from(baseSchema.departments)
      .where(eq(baseSchema.departments.id, departmentId))
      .limit(1);
    return row !== undefined;
  }

  private async departmentsExist(departmentIds: readonly string[]): Promise<boolean> {
    if (departmentIds.length === 0) return true;
    const uniqueIds = [...new Set(departmentIds)];
    const rows = await this.db
      .select({ id: baseSchema.departments.id })
      .from(baseSchema.departments)
      .where(inArray(baseSchema.departments.id, uniqueIds));
    return rows.length === uniqueIds.length;
  }

  private async termExists(termId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: sharedSchema.academicTerms.id })
      .from(sharedSchema.academicTerms)
      .where(eq(sharedSchema.academicTerms.id, termId))
      .limit(1);
    return row !== undefined;
  }

  private async findDepartmentScope(departmentId: string): Promise<{ id: string; institutionId: string } | null> {
    const [row] = await this.db
      .select({
        id: baseSchema.departments.id,
        institutionId: baseSchema.departments.institutionId,
      })
      .from(baseSchema.departments)
      .where(eq(baseSchema.departments.id, departmentId))
      .limit(1);
    return row ?? null;
  }

  private async findTermScope(termId: string): Promise<{
    id: string;
    institutionId: string;
    startsAt: string;
    endsAt: string;
  } | null> {
    const [row] = await this.db
      .select({
        id: sharedSchema.academicTerms.id,
        institutionId: sharedSchema.academicTerms.institutionId,
        startsAt: sharedSchema.academicTerms.startsAt,
        endsAt: sharedSchema.academicTerms.endsAt,
      })
      .from(sharedSchema.academicTerms)
      .where(eq(sharedSchema.academicTerms.id, termId))
      .limit(1);
    return row ?? null;
  }

  private async findPolicyVersionScope(policyVersionId: string): Promise<{
    id: string;
    departmentId: string;
    effectiveFrom: string;
    effectiveTo: string | null;
  } | null> {
    const [row] = await this.db
      .select({
        id: sharedSchema.policyVersions.id,
        departmentId: sharedSchema.policyProfiles.departmentId,
        effectiveFrom: sharedSchema.policyVersions.effectiveFrom,
        effectiveTo: sharedSchema.policyVersions.effectiveTo,
      })
      .from(sharedSchema.policyVersions)
      .innerJoin(sharedSchema.policyProfiles, eq(sharedSchema.policyProfiles.id, sharedSchema.policyVersions.policyProfileId))
      .where(eq(sharedSchema.policyVersions.id, policyVersionId))
      .limit(1);
    return row ?? null;
  }

  private async findKnowledgeVersionScope(versionId: string): Promise<{
    versionId: string;
    status: KnowledgeVersionStatus;
    institutionId: string;
    departmentId: string | null;
  } | null> {
    const [row] = await this.db
      .select({
        versionId: sharedSchema.knowledgeVersions.id,
        status: sharedSchema.knowledgeVersions.status,
        institutionId: sharedSchema.knowledgeDocuments.institutionId,
        departmentId: sharedSchema.knowledgeDocuments.departmentId,
      })
      .from(sharedSchema.knowledgeVersions)
      .innerJoin(
        sharedSchema.knowledgeDocuments,
        eq(sharedSchema.knowledgeDocuments.id, sharedSchema.knowledgeVersions.knowledgeDocumentId),
      )
      .where(eq(sharedSchema.knowledgeVersions.id, versionId))
      .limit(1);
    return row ?? null;
  }

  // --- Knowledge Documents & Versions ---

  private async listPublicEffectiveDocuments(query: {
    todayIstanbul: string;
    departmentId?: string;
    termId?: string;
    docType?: string;
    limit: number;
    cursorId?: string;
    cursorCreatedAt?: string;
  }): Promise<{
    items: Array<{ document: StoredKnowledgeDocument; currentVersion: StoredKnowledgeVersion }>;
    hasMore: boolean;
  }> {
    const conditions = [
      eq(sharedSchema.knowledgeVersions.status, "published"),
      lte(sharedSchema.knowledgeVersions.effectiveFrom, query.todayIstanbul),
      or(
        isNull(sharedSchema.knowledgeVersions.effectiveTo),
        sql`${sharedSchema.knowledgeVersions.effectiveTo} >= ${query.todayIstanbul}`,
      ),
    ];
    if (query.departmentId !== undefined) {
      conditions.push(or(isNull(sharedSchema.knowledgeDocuments.departmentId), eq(sharedSchema.knowledgeDocuments.departmentId, query.departmentId)));
    }
    if (query.termId !== undefined) {
      conditions.push(or(isNull(sharedSchema.knowledgeDocuments.termId), eq(sharedSchema.knowledgeDocuments.termId, query.termId)));
    }
    if (query.docType !== undefined) {
      conditions.push(eq(sharedSchema.knowledgeDocuments.docType, query.docType));
    }
    if (query.cursorCreatedAt !== undefined && query.cursorId !== undefined) {
      conditions.push(sql`(${sharedSchema.knowledgeDocuments.createdAt}, ${sharedSchema.knowledgeDocuments.id}) < (${query.cursorCreatedAt}::timestamptz, ${query.cursorId}::uuid)`);
    }

    const rows = await this.db
      .select({
        docId: sharedSchema.knowledgeDocuments.id,
        institutionId: sharedSchema.knowledgeDocuments.institutionId,
        departmentId: sharedSchema.knowledgeDocuments.departmentId,
        termId: sharedSchema.knowledgeDocuments.termId,
        docType: sharedSchema.knowledgeDocuments.docType,
        title: sharedSchema.knowledgeDocuments.title,
        docCreatedAtMicro: sql<string>`to_char(${sharedSchema.knowledgeDocuments.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        versionId: sharedSchema.knowledgeVersions.id,
        version: sharedSchema.knowledgeVersions.version,
        revision: sharedSchema.knowledgeVersions.revision,
        status: sharedSchema.knowledgeVersions.status,
        effectiveFrom: sharedSchema.knowledgeVersions.effectiveFrom,
        effectiveTo: sharedSchema.knowledgeVersions.effectiveTo,
        sourceRef: sharedSchema.knowledgeVersions.sourceRef,
        isInstitutionVerified: sharedSchema.knowledgeVersions.isInstitutionVerified,
        versionCreatedAt: sharedSchema.knowledgeVersions.createdAt,
      })
      .from(sharedSchema.knowledgeDocuments)
      .innerJoin(
        sharedSchema.knowledgeVersions,
        eq(sharedSchema.knowledgeVersions.knowledgeDocumentId, sharedSchema.knowledgeDocuments.id),
      )
      .where(and(...conditions))
      .orderBy(
        desc(sharedSchema.knowledgeDocuments.createdAt),
        desc(sharedSchema.knowledgeDocuments.id),
        desc(sharedSchema.knowledgeVersions.version),
      );

    // Her belge için bugün yürürlükte olan en yüksek published sürümü seçilir.
    const latestByDoc = new Map<string, { document: StoredKnowledgeDocument; currentVersion: StoredKnowledgeVersion }>();
    for (const row of rows) {
      if (latestByDoc.has(row.docId)) continue;
      latestByDoc.set(row.docId, {
        document: {
          id: row.docId,
          institutionId: row.institutionId,
          departmentId: row.departmentId,
          termId: row.termId,
          docType: row.docType,
          title: row.title,
          createdAt: row.docCreatedAtMicro,
        },
        currentVersion: {
          versionId: row.versionId,
          knowledgeDocumentId: row.docId,
          version: row.version,
          revision: row.revision,
          status: row.status,
          effectiveFrom: row.effectiveFrom,
          effectiveTo: row.effectiveTo,
          sourceRef: row.sourceRef,
          isInstitutionVerified: row.isInstitutionVerified,
          createdAt: row.versionCreatedAt.toISOString(),
          sections: [],
        },
      });
    }

    const ordered = [...latestByDoc.values()];
    const hasMore = ordered.length > query.limit;
    return { items: ordered.slice(0, query.limit), hasMore };
  }

  private async findDocumentWithVersions(knowledgeDocId: string): Promise<StoredKnowledgeDocumentWithVersions | null> {
    const [doc] = await this.db
      .select()
      .from(sharedSchema.knowledgeDocuments)
      .where(eq(sharedSchema.knowledgeDocuments.id, knowledgeDocId))
      .limit(1);
    if (doc === undefined) return null;

    const versions = await this.db
      .select()
      .from(sharedSchema.knowledgeVersions)
      .where(eq(sharedSchema.knowledgeVersions.knowledgeDocumentId, knowledgeDocId))
      .orderBy(desc(sharedSchema.knowledgeVersions.version));

    const versionIds = versions.map((item) => item.id);
    const chunks = versionIds.length === 0
      ? []
      : await this.db
          .select()
          .from(sharedSchema.knowledgeChunks)
          .where(inArray(sharedSchema.knowledgeChunks.knowledgeVersionId, versionIds))
          .orderBy(asc(sharedSchema.knowledgeChunks.position));

    const sectionsByVersion = new Map<string, KnowledgeSection[]>();
    for (const chunk of chunks) {
      const list = sectionsByVersion.get(chunk.knowledgeVersionId) ?? [];
      list.push({ position: chunk.position, pageOrSectionRef: chunk.pageOrSectionRef, contentText: chunk.contentText });
      sectionsByVersion.set(chunk.knowledgeVersionId, list);
    }

    return {
      id: doc.id,
      institutionId: doc.institutionId,
      departmentId: doc.departmentId,
      termId: doc.termId,
      docType: doc.docType,
      title: doc.title,
      createdAt: doc.createdAt.toISOString(),
      versions: versions.map((item) => ({
        versionId: item.id,
        knowledgeDocumentId: item.knowledgeDocumentId,
        version: item.version,
        revision: item.revision,
        status: item.status,
        effectiveFrom: item.effectiveFrom,
        effectiveTo: item.effectiveTo,
        sourceRef: item.sourceRef,
        isInstitutionVerified: item.isInstitutionVerified,
        createdAt: item.createdAt.toISOString(),
        sections: sectionsByVersion.get(item.id) ?? [],
      })),
    };
  }

  private async findVersionWithSections(knowledgeDocId: string, versionId: string): Promise<{
    document: StoredKnowledgeDocument;
    version: StoredKnowledgeVersion;
  } | null> {
    const [row] = await this.db
      .select({
        doc: sharedSchema.knowledgeDocuments,
        version: sharedSchema.knowledgeVersions,
      })
      .from(sharedSchema.knowledgeVersions)
      .innerJoin(
        sharedSchema.knowledgeDocuments,
        eq(sharedSchema.knowledgeDocuments.id, sharedSchema.knowledgeVersions.knowledgeDocumentId),
      )
      .where(and(
        eq(sharedSchema.knowledgeVersions.knowledgeDocumentId, knowledgeDocId),
        eq(sharedSchema.knowledgeVersions.id, versionId),
      ))
      .limit(1);

    if (row === undefined) return null;

    const chunks = await this.db
      .select()
      .from(sharedSchema.knowledgeChunks)
      .where(eq(sharedSchema.knowledgeChunks.knowledgeVersionId, versionId))
      .orderBy(asc(sharedSchema.knowledgeChunks.position));

    return {
      document: {
        id: row.doc.id,
        institutionId: row.doc.institutionId,
        departmentId: row.doc.departmentId,
        termId: row.doc.termId,
        docType: row.doc.docType,
        title: row.doc.title,
        createdAt: row.doc.createdAt.toISOString(),
      },
      version: {
        versionId: row.version.id,
        knowledgeDocumentId: row.version.knowledgeDocumentId,
        version: row.version.version,
        revision: row.version.revision,
        status: row.version.status,
        effectiveFrom: row.version.effectiveFrom,
        effectiveTo: row.version.effectiveTo,
        sourceRef: row.version.sourceRef,
        isInstitutionVerified: row.version.isInstitutionVerified,
        createdAt: row.version.createdAt.toISOString(),
        sections: chunks.map((chunk) => ({
          position: chunk.position,
          pageOrSectionRef: chunk.pageOrSectionRef,
          contentText: chunk.contentText,
        })),
      },
    };
  }

  private async listAdminDocuments(query: {
    departmentId?: string;
    termId?: string;
    docType?: string;
    status?: KnowledgeVersionStatus;
    limit: number;
    cursorId?: string;
    cursorCreatedAt?: string;
  }): Promise<{ items: AdminKnowledgeDocument[]; hasMore: boolean }> {
    const docConditions = [];
    if (query.departmentId !== undefined) docConditions.push(eq(sharedSchema.knowledgeDocuments.departmentId, query.departmentId));
    if (query.termId !== undefined) docConditions.push(eq(sharedSchema.knowledgeDocuments.termId, query.termId));
    if (query.docType !== undefined) docConditions.push(eq(sharedSchema.knowledgeDocuments.docType, query.docType));
    if (query.cursorCreatedAt !== undefined && query.cursorId !== undefined) {
      docConditions.push(sql`(${sharedSchema.knowledgeDocuments.createdAt}, ${sharedSchema.knowledgeDocuments.id}) < (${query.cursorCreatedAt}::timestamptz, ${query.cursorId}::uuid)`);
    }

    const docs = await this.db
      .select({
        id: sharedSchema.knowledgeDocuments.id,
        docType: sharedSchema.knowledgeDocuments.docType,
        title: sharedSchema.knowledgeDocuments.title,
        departmentId: sharedSchema.knowledgeDocuments.departmentId,
        termId: sharedSchema.knowledgeDocuments.termId,
        createdAtMicro: sql<string>`to_char(${sharedSchema.knowledgeDocuments.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(sharedSchema.knowledgeDocuments)
      .where(docConditions.length === 0 ? undefined : and(...docConditions))
      .orderBy(desc(sharedSchema.knowledgeDocuments.createdAt), desc(sharedSchema.knowledgeDocuments.id));

    if (docs.length === 0) return { items: [], hasMore: false };

    const docIds = docs.map((doc) => doc.id);
    const versions = await this.db
      .select()
      .from(sharedSchema.knowledgeVersions)
      .where(and(
        inArray(sharedSchema.knowledgeVersions.knowledgeDocumentId, docIds),
        ...(query.status === undefined ? [] : [eq(sharedSchema.knowledgeVersions.status, query.status)]),
      ))
      .orderBy(desc(sharedSchema.knowledgeVersions.version));

    const versionIds = versions.map((item) => item.id);
    const chunkCounts = versionIds.length === 0
      ? []
      : await this.db
          .select({
            knowledgeVersionId: sharedSchema.knowledgeChunks.knowledgeVersionId,
            count: sql<number>`count(*)::int`,
          })
          .from(sharedSchema.knowledgeChunks)
          .where(inArray(sharedSchema.knowledgeChunks.knowledgeVersionId, versionIds))
          .groupBy(sharedSchema.knowledgeChunks.knowledgeVersionId);

    const countByVersion = new Map(chunkCounts.map((row) => [row.knowledgeVersionId, row.count]));
    const versionsByDoc = new Map<string, AdminKnowledgeDocument["versions"]>();
    for (const version of versions) {
      const list = versionsByDoc.get(version.knowledgeDocumentId) ?? [];
      list.push({
        versionId: version.id,
        version: version.version,
        revision: version.revision,
        status: version.status,
        effectiveFrom: version.effectiveFrom,
        effectiveTo: version.effectiveTo,
        sourceRef: version.sourceRef,
        isInstitutionVerified: version.isInstitutionVerified,
        sectionCount: countByVersion.get(version.id) ?? 0,
        createdAt: version.createdAt.toISOString(),
      });
      versionsByDoc.set(version.knowledgeDocumentId, list);
    }

    const mapped: AdminKnowledgeDocument[] = docs
      .map((doc) => ({
        id: doc.id,
        docType: doc.docType,
        title: doc.title,
        departmentId: doc.departmentId,
        termId: doc.termId,
        createdAt: doc.createdAtMicro,
        versions: versionsByDoc.get(doc.id) ?? [],
      }))
      .filter((doc) => query.status === undefined || doc.versions.length > 0);

    const hasMore = mapped.length > query.limit;
    return { items: mapped.slice(0, query.limit), hasMore };
  }

  private async createDocumentOrVersion(input: {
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
    sections: Array<{ pageOrSectionRef: string; contentText: string }>;
    audit: AuditRecordInput;
  }) {
    try {
      return await this.db.transaction(async (tx) => {
        if (input.storageObject !== undefined) {
          await tx.execute(sql`INSERT INTO storage_objects(id,bucket,storage_key,checksum,byte_size)
            VALUES(${input.storageObject.id}::uuid,${input.storageObject.bucket},${input.storageObject.key},${input.storageObject.checksum},${input.storageObject.byteSize})`);
        }
        let docId: string;
        let auditDepartmentId = input.departmentId;
        let nextVersion = 1;

        if (input.knowledgeDocId !== undefined) {
          const docLock = await tx.execute<{ id: string; department_id: string | null }>(sql`
            SELECT id, department_id FROM knowledge_documents WHERE id = ${input.knowledgeDocId}::uuid FOR UPDATE
          `);
          const existingDoc = docLock.rows[0];
          if (existingDoc === undefined) {
            throw notFound("Bilgi belgesi bulunamadı.");
          }
          docId = existingDoc.id;
          auditDepartmentId = existingDoc.department_id;
          const versionResult = await tx.execute<{ next_version: number }>(sql`
            SELECT (COALESCE(MAX(version), 0) + 1)::int AS next_version
            FROM knowledge_versions
            WHERE knowledge_document_id = ${docId}::uuid
          `);
          nextVersion = versionResult.rows[0]?.next_version ?? 1;
        } else {
          docId = randomUUID();
          await tx.insert(sharedSchema.knowledgeDocuments).values({
            id: docId,
            institutionId: input.institutionId!,
            departmentId: input.departmentId,
            termId: input.termId,
            docType: input.docType!,
            title: input.title!,
          });
        }

        const versionId = randomUUID();
        // Önce draft olarak açıp parçaları ekleriz, ardından aynı transaction içinde published'a çekeriz.
        await tx.insert(sharedSchema.knowledgeVersions).values({
          id: versionId,
          knowledgeDocumentId: docId,
          version: nextVersion,
          status: "draft",
          effectiveFrom: input.effectiveFrom,
          effectiveTo: input.effectiveTo,
          sourceRef: input.sourceRef,
          isInstitutionVerified: false,
          revision: 1,
        });
        if (input.storageObject !== undefined) {
          await tx.execute(sql`UPDATE knowledge_versions SET storage_object_id=${input.storageObject.id}::uuid WHERE id=${versionId}::uuid`);
        }

        await tx.insert(sharedSchema.knowledgeChunks).values(
          input.sections.map((section, index) => ({
            id: randomUUID(),
            knowledgeVersionId: versionId,
            position: index + 1,
            pageOrSectionRef: section.pageOrSectionRef,
            contentText: section.contentText,
          })),
        );

        if (input.status === "published") {
          await tx
            .update(sharedSchema.knowledgeVersions)
            .set({ status: "published" })
            .where(eq(sharedSchema.knowledgeVersions.id, versionId));
        }

        await insertAudit(tx, {
          ...input.audit,
          targetId: versionId,
          departmentId: auditDepartmentId,
          metadata: {
            ...input.audit.metadata,
            knowledgeDocId: docId,
            version: nextVersion,
            revision: 1,
          },
        });

        return {
          knowledgeDocId: docId,
          versionId,
          version: nextVersion,
          revision: 1,
          status: input.status,
          effectiveFrom: input.effectiveFrom,
          effectiveTo: input.effectiveTo,
          sourceRef: input.sourceRef,
          isInstitutionVerified: false,
        };
      });
    } catch (error) {
      mapPgError(error, "Belge sürümü oluşturulurken çakışma oluştu.");
    }
  }

  private async updateVersion(input: {
    knowledgeDocId: string;
    versionId: string;
    status: KnowledgeVersionStatus;
    effectiveFrom?: string;
    effectiveTo?: string | null;
    expectedRevision: number;
    audit: AuditRecordInput;
  }) {
    try {
      return await this.db.transaction(async (tx) => {
        const locked = await tx.execute<{
          id: string;
          knowledge_document_id: string;
          version: number;
          revision: number;
          status: KnowledgeVersionStatus;
          effective_from: string;
          effective_to: string | null;
          source_ref: string;
          is_institution_verified: boolean;
          department_id: string | null;
        }>(sql`
          SELECT kv.id, kv.knowledge_document_id, kv.version, kv.revision, kv.status,
                 kv.effective_from::text, kv.effective_to::text, kv.source_ref,
                 kv.is_institution_verified, kd.department_id
          FROM knowledge_versions kv
          INNER JOIN knowledge_documents kd ON kd.id = kv.knowledge_document_id
          WHERE kv.id = ${input.versionId}::uuid
            AND kv.knowledge_document_id = ${input.knowledgeDocId}::uuid
          FOR UPDATE OF kv
        `);
        const current = locked.rows[0];
        if (current === undefined) {
          throw notFound("Bilgi sürümü bulunamadı.");
        }
        if (current.revision !== input.expectedRevision) {
          throw conflict("Bilgi sürümü siz düzenlerken güncellendi.", "VERSION_CONFLICT");
        }

        const effectiveFromChanged = input.effectiveFrom !== undefined && input.effectiveFrom !== current.effective_from;
        const effectiveToChanged = input.effectiveTo !== undefined && input.effectiveTo !== current.effective_to;

        if (current.status === "draft") {
          if (input.status === "archived") {
            throw conflict("Taslak sürüm yayımlanmadan arşivlenemez.", "INVALID_STATE_TRANSITION");
          }
        } else if (current.status === "published") {
          if (effectiveFromChanged || effectiveToChanged) {
            throw unprocessable("Yayımlanmış sürümün içeriği ve yürürlük tarihleri değiştirilemez.", "IMMUTABLE_VERSION");
          }
          if (input.status === "draft") {
            throw conflict("Yayımlanmış sürüm taslağa geri alınamaz.", "INVALID_STATE_TRANSITION");
          }
        } else if (current.status === "archived") {
          if (effectiveFromChanged || effectiveToChanged) {
            throw unprocessable("Arşivlenmiş sürümün içeriği değiştirilemez.", "IMMUTABLE_VERSION");
          }
          if (input.status !== "archived") {
            throw conflict("Arşivlenmiş sürümün durumu değiştirilemez.", "INVALID_STATE_TRANSITION");
          }
        }

        const nextEffectiveFrom = current.status === "draft" ? (input.effectiveFrom ?? current.effective_from) : current.effective_from;
        const nextEffectiveTo = current.status === "draft"
          ? (input.effectiveTo === undefined ? current.effective_to : input.effectiveTo)
          : current.effective_to;

        if (nextEffectiveTo !== null && nextEffectiveTo < nextEffectiveFrom) {
          throw unprocessable("Bitiş tarihi başlangıç tarihinden önce olamaz.", "INVALID_DATE_RANGE");
        }

        const nextRevision = current.revision + 1;
        const [updated] = await tx
          .update(sharedSchema.knowledgeVersions)
          .set({
            status: input.status,
            effectiveFrom: nextEffectiveFrom,
            effectiveTo: nextEffectiveTo,
            revision: nextRevision,
          })
          .where(and(
            eq(sharedSchema.knowledgeVersions.id, current.id),
            eq(sharedSchema.knowledgeVersions.revision, current.revision),
          ))
          .returning();

        if (updated === undefined) {
          throw conflict("Bilgi sürümü siz düzenlerken güncellendi.", "VERSION_CONFLICT");
        }

        await insertAudit(tx, {
          ...input.audit,
          departmentId: current.department_id,
          metadata: {
            ...input.audit.metadata,
            version: current.version,
            fromStatus: current.status,
            toStatus: input.status,
            revision: nextRevision,
          },
        });

        return {
          knowledgeDocId: updated.knowledgeDocumentId,
          versionId: updated.id,
          version: updated.version,
          revision: updated.revision,
          status: updated.status,
          effectiveFrom: updated.effectiveFrom,
          effectiveTo: updated.effectiveTo,
          sourceRef: updated.sourceRef,
          isInstitutionVerified: updated.isInstitutionVerified,
          previousStatus: current.status,
        };
      });
    } catch (error) {
      mapPgError(error, "Bilgi sürümü güncellenirken çakışma oluştu.");
    }
  }

  // --- Academic Calendar ---

  private async findCalendar(departmentId: string, termId: string): Promise<StoredCalendar> {
    const [calendar] = await this.db
      .select()
      .from(sharedSchema.academicCalendars)
      .where(and(
        eq(sharedSchema.academicCalendars.departmentId, departmentId),
        eq(sharedSchema.academicCalendars.termId, termId),
      ))
      .limit(1);

    if (calendar === undefined) {
      return { calendarId: null, departmentId, termId, version: 0, items: [] };
    }

    const events = await this.db
      .select()
      .from(sharedSchema.academicCalendarEvents)
      .where(eq(sharedSchema.academicCalendarEvents.calendarId, calendar.id))
      .orderBy(asc(sharedSchema.academicCalendarEvents.eventType), asc(sharedSchema.academicCalendarEvents.id));

    return {
      calendarId: calendar.id,
      departmentId: calendar.departmentId,
      termId: calendar.termId,
      version: calendar.version,
      items: events.map((event) => ({
        eventId: event.id,
        eventType: event.eventType,
        label: event.label,
        eventDate: event.eventDate,
        isPublished: event.isPublished,
        publishedAt: event.publishedAt === null ? null : event.publishedAt.toISOString(),
        sourceRef: event.sourceRef,
      })),
    };
  }

  private async replaceCalendar(input: {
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
  }): Promise<StoredCalendar> {
    try {
      return await this.db.transaction(async (tx) => {
        const locked = await tx.execute<{ id: string; version: number }>(sql`
          SELECT id, version
          FROM academic_calendars
          WHERE department_id = ${input.departmentId}::uuid
            AND term_id = ${input.termId}::uuid
          FOR UPDATE
        `);
        const existing = locked.rows[0];
        let calendarId: string;
        let nextVersion: number;
        const previousPublishedAt = new Map<string, Date>();

        if (existing !== undefined) {
          if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
            throw conflict("Takvim siz düzenlerken güncellendi.", "VERSION_CONFLICT");
          }
          calendarId = existing.id;
          nextVersion = existing.version + 1;

          const existingEvents = await tx
            .select({
              eventType: sharedSchema.academicCalendarEvents.eventType,
              publishedAt: sharedSchema.academicCalendarEvents.publishedAt,
            })
            .from(sharedSchema.academicCalendarEvents)
            .where(eq(sharedSchema.academicCalendarEvents.calendarId, calendarId));

          for (const event of existingEvents) {
            if (event.publishedAt !== null) {
              previousPublishedAt.set(event.eventType, event.publishedAt);
            }
          }

          await tx
            .update(sharedSchema.academicCalendars)
            .set({ version: nextVersion })
            .where(eq(sharedSchema.academicCalendars.id, calendarId));

          await tx
            .delete(sharedSchema.academicCalendarEvents)
            .where(eq(sharedSchema.academicCalendarEvents.calendarId, calendarId));
        } else {
          if (input.expectedVersion !== undefined && input.expectedVersion !== 0) {
            throw conflict("Takvim siz düzenlerken güncellendi.", "VERSION_CONFLICT");
          }
          calendarId = randomUUID();
          nextVersion = 1;
          await tx.insert(sharedSchema.academicCalendars).values({
            id: calendarId,
            departmentId: input.departmentId,
            termId: input.termId,
            version: nextVersion,
          });
        }

        const insertedEvents = input.items.map((item) => ({
          id: randomUUID(),
          calendarId,
          eventType: item.eventType,
          label: item.label,
          eventDate: item.eventDate,
          isPublished: item.isPublished,
          publishedAt: item.isPublished ? (previousPublishedAt.get(item.eventType) ?? input.now) : null,
          sourceRef: item.sourceRef,
        }));

        if (insertedEvents.length > 0) {
          await tx.insert(sharedSchema.academicCalendarEvents).values(insertedEvents);
        }

        await insertAudit(tx, {
          ...input.audit,
          targetId: calendarId,
          metadata: {
            ...input.audit.metadata,
            version: nextVersion,
          },
        });

        const sorted = [...insertedEvents].sort((left, right) => left.eventType.localeCompare(right.eventType));
        return {
          calendarId,
          departmentId: input.departmentId,
          termId: input.termId,
          version: nextVersion,
          items: sorted.map((event) => ({
            eventId: event.id,
            eventType: event.eventType,
            label: event.label,
            eventDate: event.eventDate,
            isPublished: event.isPublished,
            publishedAt: event.publishedAt === null ? null : event.publishedAt.toISOString(),
            sourceRef: event.sourceRef,
          })),
        };
      });
    } catch (error) {
      mapPgError(error, "Takvim kaydedilirken eşzamanlı çakışma oluştu.");
    }
  }

  // --- FAQ Corrections ---

  private async listFaqCorrections(query: {
    departmentIds?: readonly string[];
    status?: FaqCorrectionStatus;
    limit: number;
    cursorId?: string;
    cursorUpdatedAt?: string;
  }): Promise<{ items: FaqCorrection[]; hasMore: boolean }> {
    const conditions = [];
    if (query.departmentIds !== undefined) {
      if (query.departmentIds.length === 0) return { items: [], hasMore: false };
      conditions.push(inArray(knowledgeSchema.faqCorrections.departmentId, [...query.departmentIds]));
    }
    if (query.status !== undefined) {
      conditions.push(eq(knowledgeSchema.faqCorrections.status, query.status));
    }
    if (query.cursorUpdatedAt !== undefined && query.cursorId !== undefined) {
      conditions.push(sql`(${knowledgeSchema.faqCorrections.updatedAt}, ${knowledgeSchema.faqCorrections.id}) < (${query.cursorUpdatedAt}::timestamptz, ${query.cursorId}::uuid)`);
    }

    const rows = await this.db
      .select({
        id: knowledgeSchema.faqCorrections.id,
        departmentId: knowledgeSchema.faqCorrections.departmentId,
        questionNormalized: knowledgeSchema.faqCorrections.questionNormalized,
        correctedAnswer: knowledgeSchema.faqCorrections.correctedAnswer,
        sourceKnowledgeVersionId: knowledgeSchema.faqCorrections.sourceKnowledgeVersionId,
        piiScrubbed: knowledgeSchema.faqCorrections.piiScrubbed,
        status: knowledgeSchema.faqCorrections.status,
        approvedByUserId: knowledgeSchema.faqCorrections.approvedByUserId,
        version: knowledgeSchema.faqCorrections.version,
        updatedAtMicro: sql<string>`to_char(${knowledgeSchema.faqCorrections.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(knowledgeSchema.faqCorrections)
      .where(conditions.length === 0 ? undefined : and(...conditions))
      .orderBy(desc(knowledgeSchema.faqCorrections.updatedAt), desc(knowledgeSchema.faqCorrections.id))
      .limit(query.limit + 1);

    const hasMore = rows.length > query.limit;
    const sliced = rows.slice(0, query.limit);
    return {
      items: sliced.map((row) => ({
        id: row.id,
        departmentId: row.departmentId,
        questionNormalized: row.questionNormalized,
        correctedAnswer: row.correctedAnswer,
        sourceKnowledgeVersionId: row.sourceKnowledgeVersionId,
        piiScrubbed: row.piiScrubbed,
        status: row.status,
        approvedByUserId: row.approvedByUserId,
        version: row.version,
        updatedAt: row.updatedAtMicro,
      })),
      hasMore,
    };
  }

  private async findFaqCorrectionById(correctionId: string): Promise<FaqCorrection | null> {
    const [row] = await this.db
      .select()
      .from(knowledgeSchema.faqCorrections)
      .where(eq(knowledgeSchema.faqCorrections.id, correctionId))
      .limit(1);
    if (row === undefined) return null;
    return {
      id: row.id,
      departmentId: row.departmentId,
      questionNormalized: row.questionNormalized,
      correctedAnswer: row.correctedAnswer,
      sourceKnowledgeVersionId: row.sourceKnowledgeVersionId,
      piiScrubbed: row.piiScrubbed,
      status: row.status,
      approvedByUserId: row.approvedByUserId,
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async createFaqCorrection(input: {
    departmentId: string;
    questionNormalized: string;
    correctedAnswer: string;
    sourceKnowledgeVersionId: string | null;
    piiScrubbed: boolean;
    status: FaqCorrectionStatus;
    approvedByUserId: string | null;
    now: Date;
    audit: AuditRecordInput;
  }): Promise<FaqCorrection> {
    try {
      return await this.db.transaction(async (tx) => {
        const id = randomUUID();
        const [created] = await tx
          .insert(knowledgeSchema.faqCorrections)
          .values({
            id,
            departmentId: input.departmentId,
            questionNormalized: input.questionNormalized,
            correctedAnswer: input.correctedAnswer,
            sourceKnowledgeVersionId: input.sourceKnowledgeVersionId,
            piiScrubbed: input.piiScrubbed,
            status: input.status,
            approvedByUserId: input.approvedByUserId,
            version: 1,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .returning();

        if (created === undefined) throw new Error("Cevap düzeltmesi oluşturulamadı.");

        await insertAudit(tx, { ...input.audit, targetId: id });

        return {
          id: created.id,
          departmentId: created.departmentId,
          questionNormalized: created.questionNormalized,
          correctedAnswer: created.correctedAnswer,
          sourceKnowledgeVersionId: created.sourceKnowledgeVersionId,
          piiScrubbed: created.piiScrubbed,
          status: created.status,
          approvedByUserId: created.approvedByUserId,
          version: created.version,
          updatedAt: created.updatedAt.toISOString(),
        };
      });
    } catch (error) {
      mapPgError(error);
    }
  }

  private async updateFaqCorrection(input: {
    correctionId: string;
    correctedAnswer?: string;
    sourceKnowledgeVersionId?: string | null;
    piiScrubbed?: boolean;
    status?: FaqCorrectionStatus;
    approvedByUserId?: string | null;
    expectedVersion: number;
    now: Date;
    audit: AuditRecordInput;
  }): Promise<FaqCorrection> {
    try {
      return await this.db.transaction(async (tx) => {
        const locked = await tx.execute<{ id: string; version: number }>(sql`
          SELECT id, version FROM faq_corrections WHERE id = ${input.correctionId}::uuid FOR UPDATE
        `);
        const current = locked.rows[0];
        if (current === undefined) throw notFound("Cevap düzeltme kaydı bulunamadı.");
        if (current.version !== input.expectedVersion) {
          throw conflict("Cevap düzeltme kaydı siz düzenlerken güncellendi.", "VERSION_CONFLICT");
        }

        const nextVersion = current.version + 1;
        const [updated] = await tx
          .update(knowledgeSchema.faqCorrections)
          .set({
            ...(input.correctedAnswer === undefined ? {} : { correctedAnswer: input.correctedAnswer }),
            ...(input.sourceKnowledgeVersionId === undefined ? {} : { sourceKnowledgeVersionId: input.sourceKnowledgeVersionId }),
            ...(input.piiScrubbed === undefined ? {} : { piiScrubbed: input.piiScrubbed }),
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(input.approvedByUserId === undefined ? {} : { approvedByUserId: input.approvedByUserId }),
            version: nextVersion,
            updatedAt: input.now,
          })
          .where(and(
            eq(knowledgeSchema.faqCorrections.id, current.id),
            eq(knowledgeSchema.faqCorrections.version, current.version),
          ))
          .returning();

        if (updated === undefined) {
          throw conflict("Cevap düzeltme kaydı siz düzenlerken güncellendi.", "VERSION_CONFLICT");
        }

        await insertAudit(tx, {
          ...input.audit,
          metadata: {
            ...input.audit.metadata,
            version: nextVersion,
          },
        });

        return {
          id: updated.id,
          departmentId: updated.departmentId,
          questionNormalized: updated.questionNormalized,
          correctedAnswer: updated.correctedAnswer,
          sourceKnowledgeVersionId: updated.sourceKnowledgeVersionId,
          piiScrubbed: updated.piiScrubbed,
          status: updated.status,
          approvedByUserId: updated.approvedByUserId,
          version: updated.version,
          updatedAt: updated.updatedAt.toISOString(),
        };
      });
    } catch (error) {
      mapPgError(error);
    }
  }

  // --- Rule Profiles ---

  private async listRuleProfiles(query: {
    departmentId?: string;
    termId?: string;
    internshipType?: string;
    status?: RuleProfileStatus;
  }): Promise<RuleProfile[]> {
    const conditions = [];
    if (query.departmentId !== undefined) conditions.push(eq(sharedSchema.ruleSetVersions.departmentId, query.departmentId));
    if (query.termId !== undefined) conditions.push(eq(sharedSchema.ruleSetVersions.termId, query.termId));
    if (query.internshipType !== undefined) conditions.push(eq(sharedSchema.ruleSetVersions.internshipType, query.internshipType));
    if (query.status !== undefined) conditions.push(eq(sharedSchema.ruleSetVersions.status, query.status));

    const profiles = await this.db
      .select()
      .from(sharedSchema.ruleSetVersions)
      .where(conditions.length === 0 ? undefined : and(...conditions))
      .orderBy(
        asc(sharedSchema.ruleSetVersions.departmentId),
        asc(sharedSchema.ruleSetVersions.termId),
        asc(sharedSchema.ruleSetVersions.internshipType),
        desc(sharedSchema.ruleSetVersions.version),
      );

    if (profiles.length === 0) return [];

    const profileIds = profiles.map((item) => item.id);
    const rules = await this.db
      .select()
      .from(sharedSchema.calendarRules)
      .where(inArray(sharedSchema.calendarRules.ruleSetVersionId, profileIds))
      .orderBy(asc(sharedSchema.calendarRules.parameterKey));

    const rulesByProfile = new Map<string, CalendarRuleInput[]>();
    for (const rule of rules) {
      const list = rulesByProfile.get(rule.ruleSetVersionId) ?? [];
      list.push({ parameterKey: rule.parameterKey, value: rule.value, unit: rule.unit });
      rulesByProfile.set(rule.ruleSetVersionId, list);
    }

    return profiles.map((profile) => ({
      ruleSetVersionId: profile.id,
      policyVersionId: profile.policyVersionId,
      departmentId: profile.departmentId,
      termId: profile.termId,
      internshipType: profile.internshipType,
      version: profile.version,
      revision: profile.revision,
      status: profile.status,
      isActive: profile.status === "active",
      isInstitutionVerified: profile.isInstitutionVerified,
      acceptedDocumentTypes: profile.acceptedDocumentTypes as DocumentType[],
      calendarRules: rulesByProfile.get(profile.id) ?? [],
      sourceRef: profile.sourceRef,
      createdAt: profile.createdAt.toISOString(),
    }));
  }

  private async findRuleProfileById(ruleSetVersionId: string): Promise<RuleProfile | null> {
    const [profile] = await this.db
      .select()
      .from(sharedSchema.ruleSetVersions)
      .where(eq(sharedSchema.ruleSetVersions.id, ruleSetVersionId))
      .limit(1);
    if (profile === undefined) return null;

    const rules = await this.db
      .select()
      .from(sharedSchema.calendarRules)
      .where(eq(sharedSchema.calendarRules.ruleSetVersionId, ruleSetVersionId))
      .orderBy(asc(sharedSchema.calendarRules.parameterKey));

    return {
      ruleSetVersionId: profile.id,
      policyVersionId: profile.policyVersionId,
      departmentId: profile.departmentId,
      termId: profile.termId,
      internshipType: profile.internshipType,
      version: profile.version,
      revision: profile.revision,
      status: profile.status,
      isActive: profile.status === "active",
      isInstitutionVerified: profile.isInstitutionVerified,
      acceptedDocumentTypes: profile.acceptedDocumentTypes as DocumentType[],
      calendarRules: rules.map((rule) => ({ parameterKey: rule.parameterKey, value: rule.value, unit: rule.unit })),
      sourceRef: profile.sourceRef,
      createdAt: profile.createdAt.toISOString(),
    };
  }

  private async createDraftRuleProfile(input: {
    baseRuleSetVersionId?: string;
    policyVersionId: string;
    departmentId: string;
    termId: string;
    internshipType: string;
    acceptedDocumentTypes: DocumentType[];
    calendarRules: CalendarRuleInput[];
    sourceRef: string;
    audit: AuditRecordInput;
  }): Promise<RuleProfile> {
    try {
      return await this.runInTransaction(async (tx) => {
        const scopeKey = `rsv_create:${input.departmentId}:${input.termId}:${input.internshipType}`;
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${scopeKey}))`);

        const versionRow = await tx.execute<{ next_version: number }>(sql`
          SELECT (COALESCE(MAX(version), 0) + 1)::int AS next_version
          FROM rule_set_versions
          WHERE department_id = ${input.departmentId}::uuid
            AND term_id = ${input.termId}::uuid
            AND internship_type = ${input.internshipType}
        `);
        const nextVersion = versionRow.rows[0]?.next_version ?? 1;
        const id = randomUUID();

        const [created] = await tx
          .insert(sharedSchema.ruleSetVersions)
          .values({
            id,
            policyVersionId: input.policyVersionId,
            departmentId: input.departmentId,
            termId: input.termId,
            internshipType: input.internshipType,
            version: nextVersion,
            status: "draft",
            acceptedDocumentTypes: input.acceptedDocumentTypes,
            isInstitutionVerified: false,
            sourceRef: input.sourceRef,
            revision: 1,
          })
          .returning();

        if (created === undefined) throw new Error("Kural profili oluşturulamadı.");

        if (input.baseRuleSetVersionId !== undefined) {
          await tx.execute(sql`
            INSERT INTO rule_set_document_types(rule_set_version_id, application_document_type, required, accepted_formats)
            SELECT ${id}::uuid, application_document_type, required, accepted_formats
            FROM rule_set_document_types
            WHERE rule_set_version_id = ${input.baseRuleSetVersionId}::uuid
          `);
        }

        if (input.calendarRules.length > 0) {
          await tx.insert(sharedSchema.calendarRules).values(
            input.calendarRules.map((rule) => ({
              id: randomUUID(),
              ruleSetVersionId: id,
              parameterKey: rule.parameterKey,
              value: rule.value,
              unit: rule.unit,
            })),
          );
        }

        await insertAudit(tx, {
          ...input.audit,
          targetId: id,
          metadata: {
            ...input.audit.metadata,
            version: nextVersion,
            revision: 1,
          },
        });

        return {
          ruleSetVersionId: created.id,
          policyVersionId: created.policyVersionId,
          departmentId: created.departmentId,
          termId: created.termId,
          internshipType: created.internshipType,
          version: created.version,
          revision: created.revision,
          status: created.status,
          isActive: false,
          isInstitutionVerified: created.isInstitutionVerified,
          acceptedDocumentTypes: created.acceptedDocumentTypes as DocumentType[],
          calendarRules: [...input.calendarRules].sort((left, right) => left.parameterKey.localeCompare(right.parameterKey)),
          sourceRef: created.sourceRef,
          createdAt: created.createdAt.toISOString(),
        };
      });
    } catch (error) {
      mapPgError(error, "Kural profili oluşturulurken çakışma oluştu.");
    }
  }

  private async activateRuleProfile(input: {
    ruleSetVersionId: string;
    expectedRevision: number;
    audit: AuditRecordInput;
  }) {
    try {
      return await this.runInTransaction(async (tx) => {
        const preview = await tx.execute<{
          id: string;
          department_id: string;
          term_id: string;
          internship_type: string;
        }>(sql`
          SELECT id, department_id, term_id, internship_type
          FROM rule_set_versions
          WHERE id = ${input.ruleSetVersionId}::uuid
        `);
        const scope = preview.rows[0];
        if (scope === undefined) {
          throw notFound("Kural profili bulunamadı.");
        }

        // Aynı kapsamda eşzamanlı iki etkinleştirmeden ikincisi beklemek yerine hemen 409 alır.
        const scopeKey = `rsv_activate:${scope.department_id}:${scope.term_id}:${scope.internship_type}`;
        const lockResult = await tx.execute<{ locked: boolean }>(sql`
          SELECT pg_try_advisory_xact_lock(hashtext(${scopeKey})) AS locked
        `);
        if (lockResult.rows[0]?.locked !== true) {
          throw conflict("Bu kapsamda başka bir kural profili etkinleştirme işlemi sürüyor.", "CONCURRENT_ACTIVATION");
        }

        const lockedTarget = await tx.execute<{
          id: string;
          department_id: string;
          term_id: string;
          internship_type: string;
          version: number;
          revision: number;
          status: RuleProfileStatus;
          is_institution_verified: boolean;
        }>(sql`
          SELECT id, department_id, term_id, internship_type, version, revision, status, is_institution_verified
          FROM rule_set_versions
          WHERE id = ${input.ruleSetVersionId}::uuid
          FOR UPDATE
        `);
        const target = lockedTarget.rows[0];
        if (target === undefined) {
          throw notFound("Kural profili bulunamadı.");
        }
        if (target.revision !== input.expectedRevision) {
          throw conflict("Kural profili siz işlem yaparken güncellendi.", "VERSION_CONFLICT");
        }
        if (target.status !== "draft") {
          throw conflict("Yalnızca taslak durumundaki kural profili etkinleştirilebilir.", "INVALID_STATE_TRANSITION");
        }

        const currentActive = await tx.execute<{ id: string }>(sql`
          SELECT id
          FROM rule_set_versions
          WHERE department_id = ${target.department_id}::uuid
            AND term_id = ${target.term_id}::uuid
            AND internship_type = ${target.internship_type}
            AND status = 'active'
          FOR UPDATE
        `);
        const previousActiveId = currentActive.rows[0]?.id ?? null;

        if (previousActiveId !== null) {
          await tx.execute(sql`
            UPDATE rule_set_versions
            SET status = 'archived', revision = revision + 1
            WHERE id = ${previousActiveId}::uuid AND status = 'active'
          `);
        }

        const nextRevision = target.revision + 1;
        const activated = await tx.execute<{ revision: number }>(sql`
          UPDATE rule_set_versions
          SET status = 'active', revision = ${nextRevision}
          WHERE id = ${target.id}::uuid
            AND status = 'draft'
            AND revision = ${target.revision}
          RETURNING revision
        `);
        if (activated.rows[0] === undefined) {
          throw conflict("Kural profili etkinleştirilirken çakışma oluştu.", "VERSION_CONFLICT");
        }

        await insertAudit(tx, {
          ...input.audit,
          departmentId: target.department_id,
          metadata: {
            termId: target.term_id,
            internshipType: target.internship_type,
            version: target.version,
            revision: nextRevision,
            previousActiveRuleSetVersionId: previousActiveId,
          },
        });

        return {
          ruleSetVersionId: target.id,
          departmentId: target.department_id,
          termId: target.term_id,
          internshipType: target.internship_type,
          version: target.version,
          revision: nextRevision,
          status: "active" as const,
          isActive: true as const,
          isInstitutionVerified: target.is_institution_verified,
          previousActiveRuleSetVersionId: previousActiveId,
        };
      });
    } catch (error) {
      mapPgError(error, "Kural profili etkinleştirilirken eşzamanlı çakışma oluştu.");
    }
  }

  // --- Admin Users ---

  private async listUsers(query: {
    role?: Role;
    departmentId?: string;
    limit: number;
    cursorHandle?: string;
    cursorId?: string;
  }): Promise<{ items: AdminUser[]; hasMore: boolean }> {
    const allUsers = await this.db
      .select()
      .from(baseSchema.users)
      .orderBy(asc(baseSchema.users.accountHandle), asc(baseSchema.users.id));

    if (allUsers.length === 0) return { items: [], hasMore: false };

    const assignments = await this.db
      .select({
        userId: baseSchema.roleAssignments.userId,
        role: baseSchema.roleAssignments.role,
        departmentId: baseSchema.roleAssignments.departmentId,
      })
      .from(baseSchema.roleAssignments);

    const assignmentsByUser = new Map<string, AdminUserAssignment[]>();
    for (const row of assignments) {
      const list = assignmentsByUser.get(row.userId) ?? [];
      list.push({ role: row.role, departmentId: row.departmentId });
      assignmentsByUser.set(row.userId, list);
    }

    let mapped = allUsers.map((user) => toAdminUser(user, assignmentsByUser.get(user.id) ?? []));

    if (query.role !== undefined) {
      mapped = mapped.filter((user) => user.roles.includes(query.role!));
    }
    if (query.departmentId !== undefined) {
      mapped = mapped.filter((user) => user.assignments.some((item) => item.departmentId === query.departmentId));
    }
    if (query.cursorHandle !== undefined && query.cursorId !== undefined) {
      mapped = mapped.filter((user) =>
        user.accountHandle > query.cursorHandle!
        || (user.accountHandle === query.cursorHandle! && user.id > query.cursorId!));
    }

    const hasMore = mapped.length > query.limit;
    return { items: mapped.slice(0, query.limit), hasMore };
  }

  private async findUserById(userId: string): Promise<AdminUser | null> {
    const [user] = await this.db
      .select()
      .from(baseSchema.users)
      .where(eq(baseSchema.users.id, userId))
      .limit(1);
    if (user === undefined) return null;

    const assignments = await this.db
      .select({ role: baseSchema.roleAssignments.role, departmentId: baseSchema.roleAssignments.departmentId })
      .from(baseSchema.roleAssignments)
      .where(eq(baseSchema.roleAssignments.userId, userId));

    return toAdminUser(user, assignments);
  }

  private async createSyntheticUser(input: {
    displayName: string;
    accountHandle: string;
    studentNumber?: string;
    contactEmail?: string;
    assignments: AdminUserAssignment[];
    audit: AuditRecordInput;
  }): Promise<AdminUser> {
    try {
      return await this.db.transaction(async (tx) => {
        const userId = randomUUID();
        const [created] = await tx
          .insert(baseSchema.users)
          .values({
            id: userId,
            accountHandle: input.accountHandle,
            displayName: input.displayName,
            isSynthetic: true,
            active: true,
            version: 1,
          })
          .returning();
        if (created === undefined) throw new Error("Kullanıcı oluşturulamadı.");

        await tx.insert(baseSchema.roleAssignments).values(
          input.assignments.map((assignment) => ({
            id: randomUUID(),
            userId,
            role: assignment.role,
            departmentId: assignment.departmentId,
          })),
        );

        const studentAssignment = input.assignments.find((assignment) => assignment.role === "student");
        if (studentAssignment) {
          if (!input.studentNumber || !input.contactEmail || !studentAssignment.departmentId) throw new Error("Öğrenci profili alanları eksik.");
          await tx.execute(sql`INSERT INTO student_profiles(user_id,department_id,student_number,contact_email,phone,version)
            VALUES(${userId}::uuid,${studentAssignment.departmentId}::uuid,${input.studentNumber},${input.contactEmail},NULL,1)`);
        }

        await insertAudit(tx, { ...input.audit, targetId: userId });

        return toAdminUser(created, input.assignments);
      });
    } catch (error) {
      mapPgError(error, "Bu hesap adı zaten kullanılıyor.");
    }
  }

  private async updateUserRoles(input: {
    userId: string;
    assignments: AdminUserAssignment[];
    active: boolean;
    expectedVersion: number;
    revokeSessions: boolean;
    enforceNotLastActiveAdmin: boolean;
    now: Date;
    audit: AuditRecordInput;
  }): Promise<AdminUser> {
    try {
      return await this.db.transaction(async (tx) => {
        const locked = await tx.execute<{
          id: string;
          account_handle: string;
          display_name: string;
          is_synthetic: boolean;
          active: boolean;
          version: number;
        }>(sql`
          SELECT id, account_handle, display_name, is_synthetic, active, version
          FROM users
          WHERE id = ${input.userId}::uuid
          FOR UPDATE
        `);
        const current = locked.rows[0];
        if (current === undefined) throw notFound("Kullanıcı bulunamadı.");
        if (current.version !== input.expectedVersion) {
          throw conflict("Kullanıcı kaydı siz düzenlerken güncellendi.", "VERSION_CONFLICT");
        }

        if (input.enforceNotLastActiveAdmin) {
          const activeAdmins = await tx.execute<{ id: string }>(sql`
            SELECT u.id
            FROM users u
            INNER JOIN role_assignments ra ON ra.user_id = u.id
            WHERE u.active = true AND ra.role = 'admin'
            FOR UPDATE OF u
          `);
          const distinctAdminIds = new Set(activeAdmins.rows.map((row) => row.id));
          if (distinctAdminIds.size <= 1 && distinctAdminIds.has(input.userId)) {
            throw unprocessable("Sistemdeki son etkin yönetici kaldırılamaz.", "LAST_ACTIVE_ADMIN");
          }
        }

        const nextVersion = current.version + 1;
        const [updated] = await tx
          .update(baseSchema.users)
          .set({ active: input.active, version: nextVersion })
          .where(and(eq(baseSchema.users.id, current.id), eq(baseSchema.users.version, current.version)))
          .returning();
        if (updated === undefined) {
          throw conflict("Kullanıcı kaydı siz düzenlerken güncellendi.", "VERSION_CONFLICT");
        }

        await tx.delete(baseSchema.roleAssignments).where(eq(baseSchema.roleAssignments.userId, current.id));
        await tx.insert(baseSchema.roleAssignments).values(
          input.assignments.map((assignment) => ({
            id: randomUUID(),
            userId: current.id,
            role: assignment.role,
            departmentId: assignment.departmentId,
          })),
        );

        if (input.revokeSessions) {
          await tx
            .update(baseSchema.sessions)
            .set({ revokedAt: input.now })
            .where(and(eq(baseSchema.sessions.userId, current.id), isNull(baseSchema.sessions.revokedAt)));
        }

        await insertAudit(tx, {
          ...input.audit,
          metadata: {
            ...input.audit.metadata,
            version: nextVersion,
          },
        });

        return toAdminUser(updated, input.assignments);
      });
    } catch (error) {
      mapPgError(error);
    }
  }

  // --- System Settings ---

  private async listSettings(departmentId?: string): Promise<SystemSetting[]> {
    const rows = await this.db
      .select()
      .from(knowledgeSchema.systemSettings)
      .where(departmentId === undefined ? undefined : or(
        isNull(knowledgeSchema.systemSettings.departmentId),
        eq(knowledgeSchema.systemSettings.departmentId, departmentId),
      ))
      .orderBy(asc(knowledgeSchema.systemSettings.settingKey), asc(knowledgeSchema.systemSettings.departmentId));

    return rows.map((row) => ({
      settingKey: row.settingKey as SystemSettingKey,
      departmentId: row.departmentId,
      valueJson: row.valueJson,
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  private async findEffectiveSettingValue(settingKey: SystemSettingKey, departmentId?: string): Promise<unknown | undefined> {
    if (departmentId !== undefined) {
      const result = await this.db.execute<{ value_json: unknown }>(sql`
        SELECT value_json
        FROM system_settings
        WHERE setting_key = ${settingKey}
          AND (department_id = ${departmentId}::uuid OR department_id IS NULL)
        ORDER BY department_id NULLS LAST
        LIMIT 1
      `);
      return result.rows[0]?.value_json;
    }

    const result = await this.db.execute<{ value_json: unknown }>(sql`
      SELECT value_json
      FROM system_settings
      WHERE setting_key = ${settingKey}
        AND department_id IS NULL
      LIMIT 1
    `);
    return result.rows[0]?.value_json;
  }

  private async upsertSetting(input: {
    settingKey: SystemSettingKey;
    departmentId: string | null;
    valueJson: unknown;
    expectedVersion: number;
    updatedByUserId: string;
    now: Date;
    audit: AuditRecordInput;
  }): Promise<SystemSetting> {
    try {
      return await this.db.transaction(async (tx) => {
        const locked = input.departmentId === null
          ? await tx.execute<{ id: string; version: number }>(sql`
              SELECT id, version FROM system_settings
              WHERE setting_key = ${input.settingKey} AND department_id IS NULL
              FOR UPDATE
            `)
          : await tx.execute<{ id: string; version: number }>(sql`
              SELECT id, version FROM system_settings
              WHERE setting_key = ${input.settingKey} AND department_id = ${input.departmentId}::uuid
              FOR UPDATE
            `);

        const current = locked.rows[0];
        let saved: {
          settingKey: string;
          departmentId: string | null;
          valueJson: unknown;
          version: number;
          updatedAt: Date;
        };

        if (current !== undefined) {
          if (current.version !== input.expectedVersion) {
            throw conflict("Ayar siz düzenlerken güncellendi.", "VERSION_CONFLICT");
          }
          const nextVersion = current.version + 1;
          const [updated] = await tx
            .update(knowledgeSchema.systemSettings)
            .set({
              valueJson: input.valueJson,
              version: nextVersion,
              updatedByUserId: input.updatedByUserId,
              updatedAt: input.now,
            })
            .where(and(
              eq(knowledgeSchema.systemSettings.id, current.id),
              eq(knowledgeSchema.systemSettings.version, current.version),
            ))
            .returning();
          if (updated === undefined) {
            throw conflict("Ayar siz düzenlerken güncellendi.", "VERSION_CONFLICT");
          }
          saved = updated;
        } else {
          if (input.expectedVersion !== 0) {
            throw conflict("Ayar siz düzenlerken güncellendi.", "VERSION_CONFLICT");
          }
          const [inserted] = await tx
            .insert(knowledgeSchema.systemSettings)
            .values({
              id: randomUUID(),
              settingKey: input.settingKey,
              departmentId: input.departmentId,
              valueJson: input.valueJson,
              version: 1,
              updatedByUserId: input.updatedByUserId,
              updatedAt: input.now,
            })
            .returning();
          if (inserted === undefined) throw new Error("Ayar kaydedilemedi.");
          saved = inserted;
        }

        await insertAudit(tx, {
          ...input.audit,
          metadata: {
            ...input.audit.metadata,
            version: saved.version,
          },
        });

        return {
          settingKey: saved.settingKey as SystemSettingKey,
          departmentId: saved.departmentId,
          valueJson: saved.valueJson,
          version: saved.version,
          updatedAt: saved.updatedAt.toISOString(),
        };
      });
    } catch (error) {
      mapPgError(error, "Ayar kaydedilirken çakışma oluştu.");
    }
  }

  // --- Audit Events ---

  private async listAuditEvents(query: {
    actorUserId?: string;
    action?: string;
    targetType?: string;
    limit: number;
    cursorCreatedAt?: string;
    cursorId?: string;
  }): Promise<{ items: AuditEventItem[]; hasMore: boolean }> {
    const conditions = [];
    if (query.actorUserId !== undefined) conditions.push(eq(baseSchema.auditEvents.actorUserId, query.actorUserId));
    if (query.action !== undefined) conditions.push(eq(baseSchema.auditEvents.action, query.action));
    if (query.targetType !== undefined) conditions.push(eq(baseSchema.auditEvents.targetType, query.targetType));
    if (query.cursorCreatedAt !== undefined && query.cursorId !== undefined) {
      conditions.push(sql`(${baseSchema.auditEvents.createdAt}, ${baseSchema.auditEvents.id}) < (${query.cursorCreatedAt}::timestamptz, ${query.cursorId}::uuid)`);
    }

    const rows = await this.db
      .select({
        id: baseSchema.auditEvents.id,
        actorUserId: baseSchema.auditEvents.actorUserId,
        actorRole: baseSchema.auditEvents.actorRole,
        action: baseSchema.auditEvents.action,
        targetType: baseSchema.auditEvents.targetType,
        targetId: baseSchema.auditEvents.targetId,
        departmentId: baseSchema.auditEvents.departmentId,
        requestId: baseSchema.auditEvents.requestId,
        createdAtMicro: sql<string>`to_char(${baseSchema.auditEvents.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(baseSchema.auditEvents)
      .where(conditions.length === 0 ? undefined : and(...conditions))
      .orderBy(desc(baseSchema.auditEvents.createdAt), desc(baseSchema.auditEvents.id))
      .limit(query.limit + 1);

    const hasMore = rows.length > query.limit;
    return {
      items: rows.slice(0, query.limit).map((row) => ({
        id: row.id,
        actorUserId: row.actorUserId,
        actorRole: row.actorRole,
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId,
        departmentId: row.departmentId,
        requestId: row.requestId,
        createdAt: row.createdAtMicro,
      })),
      hasMore,
    };
  }
}
