import type {
  AdminCalendarResponse,
  KnowledgeCalendarResponse,
  PutAdminCalendarBody,
} from "@stajz/contracts";
import type { ActorContext } from "@stajz/identity";
import { isValidIsoDate } from "./date-utils.js";
import { forbidden, notFound, unprocessable } from "./errors.js";
import type { KnowledgeModulePorts, MutationContext } from "./ports.js";

function assertAdmin(actor: ActorContext): void {
  if (!actor.roles.includes("admin")) {
    throw forbidden("Bu işlem yalnızca yöneticilere açıktır.");
  }
}

export class CalendarService {
  constructor(private readonly ports: KnowledgeModulePorts) {}

  async getPublicCalendar(query: { departmentId?: string; termId?: string }): Promise<KnowledgeCalendarResponse> {
    const [departments, terms] = await Promise.all([
      this.ports.scopes.listDepartments(),
      this.ports.scopes.listAcademicTerms(),
    ]);

    const departmentId = query.departmentId ?? departments[0]?.id;
    if (departmentId === undefined || !departments.some((department) => department.id === departmentId)) {
      throw notFound("Bölüm bulunamadı.");
    }

    const activeTerm = terms.find((term) => term.active) ?? terms[0];
    const termId = query.termId ?? activeTerm?.id;
    if (termId === undefined || !terms.some((term) => term.id === termId)) {
      throw notFound("Akademik dönem bulunamadı.");
    }

    const [calendar, noticeRaw] = await Promise.all([
      this.ports.calendars.findCalendar(departmentId, termId),
      this.ports.systemSettings.findEffectiveSettingValue("calendar.unpublished_notice", departmentId),
    ]);
    const unpublishedNotice = typeof noticeRaw === "string" && noticeRaw.trim().length > 0
      ? noticeRaw.trim()
      : "Takvim tarihi henüz açıklanmadı.";

    // Yayımlanmamış takvim tarihleri açık yanıtlarda kesinlikle gizlenir (GR-005).
    return {
      departmentId: calendar.departmentId,
      termId: calendar.termId,
      isInstitutionVerified: false,
      unpublishedNotice,
      items: calendar.items.map((item) => ({
        eventId: item.eventId,
        eventType: item.eventType,
        label: item.label,
        eventDate: item.isPublished ? item.eventDate : null,
        isPublished: item.isPublished,
        publishedAt: item.isPublished ? item.publishedAt : null,
        sourceRef: item.isPublished ? item.sourceRef : null,
        isInstitutionVerified: false,
      })),
    };
  }

  async getAdminCalendar(actor: ActorContext, departmentId: string, termId: string): Promise<AdminCalendarResponse> {
    assertAdmin(actor);
    const [departmentOk, termOk] = await Promise.all([
      this.ports.scopes.departmentExists(departmentId),
      this.ports.scopes.termExists(termId),
    ]);
    if (!departmentOk || !termOk) {
      throw notFound("Bölüm veya akademik dönem bulunamadı.");
    }

    const calendar = await this.ports.calendars.findCalendar(departmentId, termId);
    return {
      departmentId: calendar.departmentId,
      termId: calendar.termId,
      version: calendar.version,
      isInstitutionVerified: false,
      items: calendar.items.map((item) => ({
        eventId: item.eventId,
        eventType: item.eventType,
        label: item.label,
        eventDate: item.eventDate,
        isPublished: item.isPublished,
        publishedAt: item.publishedAt,
        sourceRef: item.sourceRef,
        isInstitutionVerified: false,
      })),
    };
  }

  async replaceAdminCalendar(
    ctx: MutationContext,
    departmentId: string,
    termId: string,
    input: PutAdminCalendarBody,
  ): Promise<AdminCalendarResponse> {
    assertAdmin(ctx.actor);

    const [departmentOk, termOk] = await Promise.all([
      this.ports.scopes.departmentExists(departmentId),
      this.ports.scopes.termExists(termId),
    ]);
    if (!departmentOk || !termOk) {
      throw notFound("Bölüm veya akademik dönem bulunamadı.");
    }

    const seenTypes = new Set<string>();
    const normalizedItems = input.items.map((item) => {
      const eventType = item.eventType.trim();
      const label = item.label.trim();
      if (eventType.length === 0 || label.length === 0) {
        throw unprocessable("Takvim maddesi kodu ve etiketi boş bırakılamaz.");
      }
      if (seenTypes.has(eventType)) {
        throw unprocessable("Aynı takvim maddesi birden fazla kez eklenemez.", "DUPLICATE_EVENT_TYPE");
      }
      seenTypes.add(eventType);

      if (item.eventDate !== null && !isValidIsoDate(item.eventDate)) {
        throw unprocessable("Takvim tarihi geçerli değil.", "INVALID_DATE");
      }
      if (item.isPublished && item.eventDate === null) {
        throw unprocessable("Yayımlanan takvim maddesinde tarih boş bırakılamaz.", "PUBLISHED_DATE_REQUIRED");
      }

      const trimmedSource = item.sourceRef?.trim() ?? "";
      return {
        eventType,
        label,
        eventDate: item.eventDate,
        isPublished: item.isPublished,
        sourceRef: trimmedSource.length > 0 ? trimmedSource : null,
      };
    });

    const publishedCount = normalizedItems.filter((item) => item.isPublished).length;
    const saved = await this.ports.calendars.replaceCalendar({
      departmentId,
      termId,
      ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
      now: ctx.now,
      items: normalizedItems,
      audit: {
        actorUserId: ctx.actor.userId,
        actorRole: "admin",
        action: "calendar.updated",
        targetType: "academic_calendar",
        targetId: `${departmentId}:${termId}`,
        departmentId,
        requestId: ctx.requestId,
        metadata: {
          termId,
          itemCount: normalizedItems.length,
          publishedCount,
        },
      },
    });

    return {
      departmentId: saved.departmentId,
      termId: saved.termId,
      version: saved.version,
      isInstitutionVerified: false,
      items: saved.items.map((item) => ({
        eventId: item.eventId,
        eventType: item.eventType,
        label: item.label,
        eventDate: item.eventDate,
        isPublished: item.isPublished,
        publishedAt: item.publishedAt,
        sourceRef: item.sourceRef,
        isInstitutionVerified: false,
      })),
    };
  }
}
