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
import { badRequest, forbidden, notFound, unprocessable } from "./errors.js";
import { decodeCursor, encodeCursor, normalizePageLimit } from "./pagination.js";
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
    const limit = normalizePageLimit(query.limit);
    const decoded = decodeCursor(query.cursor);
    const cursorUpdatedAt = typeof decoded?.updatedAt === "string" ? decoded.updatedAt : undefined;
    const cursorId = typeof decoded?.id === "string" ? decoded.id : undefined;
    if (decoded !== null && (cursorUpdatedAt === undefined || cursorId === undefined)) {
      throw badRequest("Sayfalama imleci geçersiz.");
    }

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
    if (sourceKnowledgeVersionId !== null && !(await this.ports.scopes.knowledgeVersionExists(sourceKnowledgeVersionId))) {
      throw unprocessable("Bağlanan kaynak sürümü bulunamadı.");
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
      if (!(await this.ports.scopes.knowledgeVersionExists(input.sourceKnowledgeVersionId))) {
        throw unprocessable("Bağlanan kaynak sürümü bulunamadı.");
      }
    }

    const nextPiiScrubbed = input.piiScrubbed ?? existing.piiScrubbed;
    const nextStatus = input.status ?? existing.status;
    if (nextStatus === "published" && !nextPiiScrubbed) {
      throw unprocessable("Kişisel verilerden arındırıldığı onaylanmadan yanıt yayımlanamaz.", "PII_SCRUB_REQUIRED");
    }

    const action = nextStatus === "published" && existing.status !== "published"
      ? "faq_correction.published"
      : nextStatus === "archived" && existing.status !== "archived"
        ? "faq_correction.archived"
        : "faq_correction.updated";

    const updated = await this.ports.faqCorrections.updateFaqCorrection({
      correctionId,
      ...(correctedAnswer === undefined ? {} : { correctedAnswer }),
      ...(input.sourceKnowledgeVersionId === undefined ? {} : { sourceKnowledgeVersionId: input.sourceKnowledgeVersionId }),
      ...(input.piiScrubbed === undefined ? {} : { piiScrubbed: input.piiScrubbed }),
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
