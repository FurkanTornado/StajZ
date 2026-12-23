import type {
  CreateFaqCorrectionBody,
  CreateFaqCorrectionResponse,
  FaqCorrectionListResponse,
  FaqCorrectionStatus,
  Role,
  UpdateFaqCorrectionBody,
  UpdateFaqCorrectionResponse,
} from "@stajz/contracts";
import type { ActorContext } from "@stajz/identity";
import { forbidden, notFound, unprocessable } from "./errors.js";
import { DEFAULT_PAGE_LIMIT, encodeCursor, normalizePageLimit, parseTimestampIdCursor } from "./pagination.js";
import type { KnowledgeModulePorts, MutationContext } from "./ports.js";

function assertCommissionOrAdmin(actor: ActorContext): { isAdmin: boolean; auditRole: Role } {
  const isAdmin = actor.roles.includes("admin");
  const isCommission = actor.roles.includes("commission");
  if (!isAdmin && !isCommission) {
    throw forbidden("Bu alan yalnızca komisyon üyelerine ve yöneticilere açıktır.");
  }
  return { isAdmin, auditRole: isAdmin ? "admin" : "commission" };
}

export class FaqCorrectionService {
  constructor(private readonly ports: KnowledgeModulePorts) {}

  private async resolveDefaultPageSize(departmentId?: string): Promise<number> {
    const raw = await this.ports.systemSettings.findEffectiveSettingValue("knowledge.default_page_size", departmentId);
    if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 100) {
      return raw;
    }
    return DEFAULT_PAGE_LIMIT;
  }

  private async assertValidSourceKnowledgeVersion(sourceKnowledgeVersionId: string, departmentId: string): Promise<void> {
    const [department, source] = await Promise.all([
      this.ports.scopes.findDepartmentScope(departmentId),
      this.ports.scopes.findKnowledgeVersionScope(sourceKnowledgeVersionId),
    ]);
    const allowed = department !== null
      && source !== null
      && source.status === "published"
      && (source.departmentId === department.id
        || (source.departmentId === null && source.institutionId === department.institutionId));
    if (!allowed) {
      // Başka bölümün kaydının varlığını belli etmeden tek tip 422 dönülür.
      throw unprocessable("Bağlanan kaynak sürümü bu bölüm için kullanılamıyor.", "INVALID_SOURCE_VERSION");
    }
  }

  async listFaqCorrections(
    actor: ActorContext,
    query: {
      status?: FaqCorrectionStatus;
      departmentId?: string;
      limit?: number;
      cursor?: string;
    },
  ): Promise<FaqCorrectionListResponse> {
    const { isAdmin } = assertCommissionOrAdmin(actor);
    const parsedCursor = parseTimestampIdCursor(query.cursor, "updatedAt");
    const cursorUpdatedAt = parsedCursor?.timestamp;
    const cursorId = parsedCursor?.id;

    let departmentIds: readonly string[] | undefined;
    if (!isAdmin) {
      if (query.departmentId !== undefined) {
        if (!actor.assignedDepartmentIds.includes(query.departmentId)) {
          throw forbidden("Atanmadığınız bölümün kayıtlarını görüntüleyemezsiniz.");
        }
        departmentIds = [query.departmentId];
      } else {
        if (actor.assignedDepartmentIds.length === 0) {
          return { items: [], nextCursor: null, hasMore: false };
        }
        departmentIds = actor.assignedDepartmentIds;
      }
    } else if (query.departmentId !== undefined) {
      departmentIds = [query.departmentId];
    }

    const settingDept = departmentIds !== undefined && departmentIds.length === 1 ? departmentIds[0] : undefined;
    const defaultLimit = query.limit === undefined ? await this.resolveDefaultPageSize(settingDept) : DEFAULT_PAGE_LIMIT;
    const limit = normalizePageLimit(query.limit, defaultLimit);

    const result = await this.ports.faqCorrections.listFaqCorrections({
      ...(departmentIds === undefined ? {} : { departmentIds }),
      ...(query.status === undefined ? {} : { status: query.status }),
      limit,
      ...(cursorUpdatedAt === undefined ? {} : { cursorUpdatedAt }),
      ...(cursorId === undefined ? {} : { cursorId }),
    });

    const last = result.items.at(-1);
    const nextCursor = result.hasMore && last !== undefined
      ? encodeCursor({ updatedAt: last.updatedAt, id: last.id })
      : null;

    return { items: result.items, nextCursor, hasMore: result.hasMore };
  }

  async createFaqCorrection(
    ctx: MutationContext,
    input: CreateFaqCorrectionBody,
  ): Promise<CreateFaqCorrectionResponse> {
    const { isAdmin, auditRole } = assertCommissionOrAdmin(ctx.actor);
    if (!isAdmin && !ctx.actor.assignedDepartmentIds.includes(input.departmentId)) {
      throw forbidden("Yalnızca atandığınız bölüm için cevap düzeltmesi ekleyebilirsiniz.");
    }

    const questionNormalized = input.questionNormalized.trim();
    const correctedAnswer = input.correctedAnswer.trim();
    if (questionNormalized.length === 0 || correctedAnswer.length === 0) {
      throw unprocessable("Soru ve düzeltilmiş yanıt boş bırakılamaz.");
    }

    const publish = input.publish === true;
    if (publish && !input.piiScrubbed) {
      throw unprocessable("Kişisel verilerden arındırıldığı onaylanmadan yanıt yayımlanamaz.", "PII_SCRUB_REQUIRED");
    }

    if (!(await this.ports.scopes.departmentExists(input.departmentId))) {
      throw unprocessable("Seçilen bölüm bulunamadı.");
    }
    const sourceKnowledgeVersionId = input.sourceKnowledgeVersionId ?? null;
    if (sourceKnowledgeVersionId !== null) {
      await this.assertValidSourceKnowledgeVersion(sourceKnowledgeVersionId, input.departmentId);
    }

    const status: FaqCorrectionStatus = publish ? "published" : "draft";
    const created = await this.ports.faqCorrections.createFaqCorrection({
      departmentId: input.departmentId,
      questionNormalized,
      correctedAnswer,
      sourceKnowledgeVersionId,
      piiScrubbed: input.piiScrubbed,
      status,
      approvedByUserId: publish ? ctx.actor.userId : null,
      now: ctx.now,
      audit: {
        actorUserId: ctx.actor.userId,
        actorRole: auditRole,
        action: publish ? "faq_correction.published" : "faq_correction.created",
        targetType: "faq_correction",
        targetId: "pending",
        departmentId: input.departmentId,
        requestId: ctx.requestId,
        metadata: {
          status,
          piiScrubbed: input.piiScrubbed,
          hasSourceVersion: sourceKnowledgeVersionId !== null,
        },
      },
    });

    return {
      ...created,
      retrievalIndexUpdated: status === "published",
    };
  }

  async updateFaqCorrection(
    ctx: MutationContext,
    correctionId: string,
    input: UpdateFaqCorrectionBody,
  ): Promise<UpdateFaqCorrectionResponse> {
    const { isAdmin, auditRole } = assertCommissionOrAdmin(ctx.actor);

    const existing = await this.ports.faqCorrections.findFaqCorrectionById(correctionId);
    if (existing === null) {
      throw notFound("Cevap düzeltme kaydı bulunamadı.");
    }
    if (!isAdmin && !ctx.actor.assignedDepartmentIds.includes(existing.departmentId)) {
      // Başka bölümün tekil kaydı komisyona varlık sızdırmadan 404 döner (AC-06).
      throw notFound("Cevap düzeltme kaydı bulunamadı.");
    }

    let correctedAnswer: string | undefined;
    if (input.correctedAnswer !== undefined) {
      correctedAnswer = input.correctedAnswer.trim();
      if (correctedAnswer.length === 0) {
        throw unprocessable("Düzeltilmiş yanıt boş bırakılamaz.");
      }
    }

    if (input.sourceKnowledgeVersionId !== undefined && input.sourceKnowledgeVersionId !== null) {
      await this.assertValidSourceKnowledgeVersion(input.sourceKnowledgeVersionId, existing.departmentId);
    }

    const answerChanged = correctedAnswer !== undefined && correctedAnswer !== existing.correctedAnswer;
    const nextStatus = input.status ?? existing.status;
    // Metin değiştiyse eski kişisel veri temizlik onayı düşer; yayımda kalıyor veya yayımlanıyorsa aynı istekte piiScrubbed: true zorunludur.
    const nextPiiScrubbed = answerChanged
      ? input.piiScrubbed === true
      : (input.piiScrubbed ?? existing.piiScrubbed);

    if (nextStatus === "published" && !nextPiiScrubbed) {
      throw unprocessable(
        answerChanged
          ? "Yanıt metni değiştirildiğinde kişisel veri temizliği yeniden onaylanmalıdır."
          : "Kişisel verilerden arındırıldığı onaylanmadan yanıt yayımlanamaz.",
        "PII_SCRUB_REQUIRED",
      );
    }

    const action = nextStatus === "published" && existing.status !== "published"
      ? "faq_correction.published"
      : nextStatus === "archived" && existing.status !== "archived"
        ? "faq_correction.archived"
        : "faq_correction.updated";

    const piiScrubbedUpdate = answerChanged || input.piiScrubbed !== undefined ? nextPiiScrubbed : undefined;
    const updated = await this.ports.faqCorrections.updateFaqCorrection({
      correctionId,
      ...(correctedAnswer === undefined ? {} : { correctedAnswer }),
      ...(input.sourceKnowledgeVersionId === undefined ? {} : { sourceKnowledgeVersionId: input.sourceKnowledgeVersionId }),
      ...(piiScrubbedUpdate === undefined ? {} : { piiScrubbed: piiScrubbedUpdate }),
      ...(input.status === undefined ? {} : { status: input.status }),
      approvedByUserId: nextStatus === "published" ? ctx.actor.userId : existing.approvedByUserId,
      expectedVersion: input.expectedVersion,
      now: ctx.now,
      audit: {
        actorUserId: ctx.actor.userId,
        actorRole: auditRole,
        action,
        targetType: "faq_correction",
        targetId: correctionId,
        departmentId: existing.departmentId,
        requestId: ctx.requestId,
        metadata: {
          fromStatus: existing.status,
          toStatus: nextStatus,
          piiScrubbed: nextPiiScrubbed,
        },
      },
    });

    const retrievalIndexUpdated = existing.status === "published" || updated.status === "published";
    return {
      ...updated,
      retrievalIndexUpdated,
    };
  }
}
