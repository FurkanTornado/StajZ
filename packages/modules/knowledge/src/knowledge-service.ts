import type {
  AdminKnowledgeDocumentListResponse,
  CreateAdminKnowledgeDocumentBody,
  CreateAdminKnowledgeDocumentResponse,
  KnowledgeDocumentDetailResponse,
  KnowledgeDocumentListResponse,
  KnowledgeVersionDetail,
  KnowledgeVersionStatus,
  UpdateAdminKnowledgeVersionBody,
  UpdateAdminKnowledgeVersionResponse,
} from "@stajz/contracts";
import type { ActorContext } from "@stajz/identity";
import { isEffectiveOnDate, isValidIsoDate, toIstanbulDateString } from "./date-utils.js";
import { forbidden, notFound, unprocessable, unsupportedMedia } from "./errors.js";
import { DEFAULT_PAGE_LIMIT, encodeCursor, normalizePageLimit, parseTimestampIdCursor } from "./pagination.js";
import type { KnowledgeModulePorts, MutationContext } from "./ports.js";

function assertAdmin(actor: ActorContext): void {
  if (!actor.roles.includes("admin")) {
    throw forbidden("Bu işlem yalnızca yöneticilere açıktır.");
  }
}

export class KnowledgeService {
  constructor(private readonly ports: KnowledgeModulePorts) {}

  async listPublicScopes() {
    const [departments, terms] = await Promise.all([
      this.ports.scopes.listDepartments(),
      this.ports.scopes.listAcademicTerms(),
    ]);
    return { departments, terms };
  }

  async listAdminScopes(actor: ActorContext) {
    assertAdmin(actor);
    const [departments, terms, policyVersions] = await Promise.all([
      this.ports.scopes.listDepartments(),
      this.ports.scopes.listAcademicTerms(),
      this.ports.scopes.listPolicyVersions(),
    ]);
    return { departments, terms, policyVersions };
  }

  private async resolveDefaultPageSize(departmentId?: string): Promise<number> {
    const raw = await this.ports.systemSettings.findEffectiveSettingValue("knowledge.default_page_size", departmentId);
    if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 100) {
      return raw;
    }
    return DEFAULT_PAGE_LIMIT;
  }

  async listPublicDocuments(
    query: {
      departmentId?: string;
      termId?: string;
      docType?: string;
      limit?: number;
      cursor?: string;
    },
    now: Date,
  ): Promise<KnowledgeDocumentListResponse> {
    const defaultLimit = query.limit === undefined ? await this.resolveDefaultPageSize(query.departmentId) : DEFAULT_PAGE_LIMIT;
    const limit = normalizePageLimit(query.limit, defaultLimit);
    const parsedCursor = parseTimestampIdCursor(query.cursor, "createdAt");
    const cursorCreatedAt = parsedCursor?.timestamp;
    const cursorId = parsedCursor?.id;

    const todayIstanbul = toIstanbulDateString(now);
    const result = await this.ports.knowledge.listPublicEffectiveDocuments({
      todayIstanbul,
      ...(query.departmentId === undefined ? {} : { departmentId: query.departmentId }),
      ...(query.termId === undefined ? {} : { termId: query.termId }),
      ...(query.docType === undefined ? {} : { docType: query.docType }),
      limit,
      ...(cursorCreatedAt === undefined ? {} : { cursorCreatedAt }),
      ...(cursorId === undefined ? {} : { cursorId }),
    });

    const items = result.items.map(({ document, currentVersion }) => ({
      id: document.id,
      docType: document.docType,
      title: document.title,
      departmentId: document.departmentId,
      termId: document.termId,
      currentVersion: {
        versionId: currentVersion.versionId,
        version: currentVersion.version,
        revision: currentVersion.revision,
        effectiveFrom: currentVersion.effectiveFrom,
        effectiveTo: currentVersion.effectiveTo,
        sourceRef: currentVersion.sourceRef,
        isInstitutionVerified: currentVersion.isInstitutionVerified,
      },
    }));

    const last = result.items.at(-1);
    const nextCursor = result.hasMore && last !== undefined
      ? encodeCursor({ createdAt: last.document.createdAt, id: last.document.id })
      : null;

    return { items, nextCursor, hasMore: result.hasMore };
  }

  async getPublicDocumentDetail(knowledgeDocId: string, now: Date): Promise<KnowledgeDocumentDetailResponse> {
    const doc = await this.ports.knowledge.findDocumentWithVersions(knowledgeDocId);
    if (doc === null) throw notFound("Belge bulunamadı.");

    const todayIstanbul = toIstanbulDateString(now);
    // Taslak ve yürürlük başlangıcı bugünden ileri olan hiçbir sürüm (durumu ne olursa olsun) açık uçta görünmez.
    const visibleVersions = doc.versions
      .filter((version) => {
        if (version.status === "draft") return false;
        if (version.effectiveFrom > todayIstanbul) return false;
        return true;
      })
      .sort((left, right) => right.version - left.version);

    if (visibleVersions.length === 0) {
      throw notFound("Belge bulunamadı.");
    }

    const currentCandidate = visibleVersions.find(
      (version) => version.status === "published" && isEffectiveOnDate(version.effectiveFrom, version.effectiveTo, todayIstanbul),
    );

    const versions: KnowledgeVersionDetail[] = visibleVersions.map((version) => {
      const isEffectiveNow = currentCandidate !== undefined && version.versionId === currentCandidate.versionId;
      const publicStatus: "published" | "archived" = version.status === "published" ? "published" : "archived";
      return {
        versionId: version.versionId,
        version: version.version,
        revision: version.revision,
        status: publicStatus,
        effectiveFrom: version.effectiveFrom,
        effectiveTo: version.effectiveTo,
        isEffectiveNow,
        effectiveLabel: isEffectiveNow ? "Yürürlükte" : "Yürürlükte değil",
        sourceRef: version.sourceRef,
        isInstitutionVerified: version.isInstitutionVerified,
        downloadPath: isEffectiveNow
          ? `/api/v1/knowledge/documents/${doc.id}/versions/${version.versionId}/download`
          : null,
        sections: version.sections,
      };
    });

    const currentVersion = versions.find((version) => version.isEffectiveNow) ?? null;

    return {
      id: doc.id,
      docType: doc.docType,
      title: doc.title,
      departmentId: doc.departmentId,
      termId: doc.termId,
      currentVersion,
      versions,
    };
  }

  async downloadPublicVersionText(
    knowledgeDocId: string,
    versionId: string,
    now: Date,
  ): Promise<{ filename: string; content: string }> {
    const found = await this.ports.knowledge.findVersionWithSections(knowledgeDocId, versionId);
    if (found === null) throw notFound("Belge sürümü bulunamadı.");

    const todayIstanbul = toIstanbulDateString(now);
    const { document, version } = found;
    if (version.status !== "published" || !isEffectiveOnDate(version.effectiveFrom, version.effectiveTo, todayIstanbul)) {
      throw notFound("Belge sürümü indirilebilir değil.");
    }

    const effectiveRange = version.effectiveTo === null
      ? `${version.effectiveFrom} itibarıyla`
      : `${version.effectiveFrom} - ${version.effectiveTo}`;

    const header = [
      document.title,
      `Sürüm: ${version.version}`,
      `Kaynak: ${version.sourceRef}`,
      `Yürürlük: ${effectiveRange}`,
      `Kurum doğrulaması: ${version.isInstitutionVerified ? "Doğrulandı" : "Bekliyor"}`,
    ].join("\n");

    const sectionsText = version.sections
      .map((section) => `[${section.pageOrSectionRef}]\n${section.contentText}`)
      .join("\n\n");

    const content = sectionsText.length > 0 ? `${header}\n\n${sectionsText}\n` : `${header}\n`;
    const filename = `belge-${document.id.slice(0, 8)}-v${version.version}.txt`;
    return { filename, content };
  }

  async listAdminDocuments(
    actor: ActorContext,
    query: {
      departmentId?: string;
      termId?: string;
      docType?: string;
      status?: KnowledgeVersionStatus;
      limit?: number;
      cursor?: string;
    },
  ): Promise<AdminKnowledgeDocumentListResponse> {
    assertAdmin(actor);
    const defaultLimit = query.limit === undefined ? await this.resolveDefaultPageSize(query.departmentId) : DEFAULT_PAGE_LIMIT;
    const limit = normalizePageLimit(query.limit, defaultLimit);
    const parsedCursor = parseTimestampIdCursor(query.cursor, "createdAt");
    const cursorCreatedAt = parsedCursor?.timestamp;
    const cursorId = parsedCursor?.id;

    const result = await this.ports.knowledge.listAdminDocuments({
      ...(query.departmentId === undefined ? {} : { departmentId: query.departmentId }),
      ...(query.termId === undefined ? {} : { termId: query.termId }),
      ...(query.docType === undefined ? {} : { docType: query.docType }),
      ...(query.status === undefined ? {} : { status: query.status }),
      limit,
      ...(cursorCreatedAt === undefined ? {} : { cursorCreatedAt }),
      ...(cursorId === undefined ? {} : { cursorId }),
    });

    const last = result.items.at(-1);
    const nextCursor = result.hasMore && last !== undefined
      ? encodeCursor({ createdAt: last.createdAt, id: last.id })
      : null;

    return { items: result.items, nextCursor, hasMore: result.hasMore };
  }

  async createDocumentOrVersion(
    ctx: MutationContext,
    input: CreateAdminKnowledgeDocumentBody,
    storageObject?: { id: string; bucket: string; key: string; checksum: string; byteSize: number },
  ): Promise<CreateAdminKnowledgeDocumentResponse> {
    assertAdmin(ctx.actor);

    if (input.file !== undefined) {
      throw unsupportedMedia("Dosya yükleme henüz etkin değil; içeriği metin bölümleri olarak gönderin.");
    }
    if (input.isInstitutionVerified === true) {
      throw unprocessable("Kurum doğrulaması yetkili kurum onayı olmadan açılamaz.", "INSTITUTION_VERIFICATION_REQUIRED");
    }
    if (!isValidIsoDate(input.effectiveFrom)) {
      throw unprocessable("Başlangıç tarihi geçerli değil.", "INVALID_DATE");
    }
    const effectiveTo = input.effectiveTo ?? null;
    if (effectiveTo !== null) {
      if (!isValidIsoDate(effectiveTo)) {
        throw unprocessable("Bitiş tarihi geçerli değil.", "INVALID_DATE");
      }
      if (effectiveTo < input.effectiveFrom) {
        throw unprocessable("Bitiş tarihi başlangıç tarihinden önce olamaz.", "INVALID_DATE_RANGE");
      }
    }

    const sourceRef = input.sourceRef.trim();
    if (sourceRef.length === 0) {
      throw unprocessable("Kaynak bilgisi boş bırakılamaz.");
    }
    const sections = input.sections.map((section) => ({
      pageOrSectionRef: section.pageOrSectionRef.trim(),
      contentText: section.contentText.trim(),
    }));
    if (sections.length === 0 || sections.some((section) => section.pageOrSectionRef.length === 0 || section.contentText.length === 0)) {
      throw unprocessable("Her metin bölümünde başlık ve içerik bulunmalıdır.");
    }

    const status = input.status ?? "draft";
    const departmentId = input.departmentId ?? null;
    const termId = input.termId ?? null;

    let institutionId: string | undefined;
    let docType: string | undefined;
    let title: string | undefined;

    if (input.knowledgeDocId === undefined) {
      docType = input.docType?.trim();
      title = input.title?.trim();
      if (docType === undefined || docType.length === 0 || title === undefined || title.length === 0) {
        throw unprocessable("Yeni belge için tür ve başlık zorunludur.");
      }
      if (departmentId !== null && !(await this.ports.scopes.departmentExists(departmentId))) {
        throw unprocessable("Seçilen bölüm bulunamadı.");
      }
      if (termId !== null && !(await this.ports.scopes.termExists(termId))) {
        throw unprocessable("Seçilen dönem bulunamadı.");
      }
      const defaultInstitution = await this.ports.scopes.findDefaultInstitutionId();
      if (defaultInstitution === null) {
        throw unprocessable("Kurum kaydı bulunamadı.");
      }
      institutionId = defaultInstitution;
    }

    return await this.ports.knowledge.createDocumentOrVersion({
      ...(storageObject === undefined ? {} : { storageObject }),
      ...(input.knowledgeDocId === undefined ? {} : { knowledgeDocId: input.knowledgeDocId }),
      ...(institutionId === undefined ? {} : { institutionId }),
      departmentId,
      termId,
      ...(docType === undefined ? {} : { docType }),
      ...(title === undefined ? {} : { title }),
      effectiveFrom: input.effectiveFrom,
      effectiveTo,
      sourceRef,
      status,
      sections,
      audit: {
        actorUserId: ctx.actor.userId,
        actorRole: "admin",
        action: input.knowledgeDocId === undefined ? "knowledge_document.created" : "knowledge_version.created",
        targetType: "knowledge_version",
        targetId: input.knowledgeDocId ?? "pending",
        departmentId,
        requestId: ctx.requestId,
        metadata: {
          status,
          sectionCount: sections.length,
          effectiveFrom: input.effectiveFrom,
          effectiveTo,
        },
      },
    });
  }

  async updateVersion(
    ctx: MutationContext,
    knowledgeDocId: string,
    versionId: string,
    input: UpdateAdminKnowledgeVersionBody,
  ): Promise<UpdateAdminKnowledgeVersionResponse> {
    assertAdmin(ctx.actor);

    if (input.effectiveFrom !== undefined && !isValidIsoDate(input.effectiveFrom)) {
      throw unprocessable("Başlangıç tarihi geçerli değil.", "INVALID_DATE");
    }
    if (input.effectiveTo !== undefined && input.effectiveTo !== null && !isValidIsoDate(input.effectiveTo)) {
      throw unprocessable("Bitiş tarihi geçerli değil.", "INVALID_DATE");
    }

    const action = input.status === "published"
      ? "knowledge_version.published"
      : input.status === "archived"
        ? "knowledge_version.archived"
        : "knowledge_version.updated";

    const updated = await this.ports.knowledge.updateVersion({
      knowledgeDocId,
      versionId,
      status: input.status,
      ...(input.effectiveFrom === undefined ? {} : { effectiveFrom: input.effectiveFrom }),
      ...(input.effectiveTo === undefined ? {} : { effectiveTo: input.effectiveTo }),
      expectedRevision: input.expectedVersion,
      audit: {
        actorUserId: ctx.actor.userId,
        actorRole: "admin",
        action,
        targetType: "knowledge_version",
        targetId: versionId,
        departmentId: null,
        requestId: ctx.requestId,
        metadata: {
          knowledgeDocId,
          toStatus: input.status,
        },
      },
    });

    const retrievalIndexUpdated = updated.previousStatus !== updated.status
      && (updated.previousStatus === "published" || updated.status === "published");

    return {
      knowledgeDocId: updated.knowledgeDocId,
      versionId: updated.versionId,
      version: updated.version,
      revision: updated.revision,
      status: updated.status,
      effectiveFrom: updated.effectiveFrom,
      effectiveTo: updated.effectiveTo,
      sourceRef: updated.sourceRef,
      isInstitutionVerified: updated.isInstitutionVerified,
      retrievalIndexUpdated,
    };
  }
}
