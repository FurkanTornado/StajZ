import type { AuditEventListResponse } from "@stajz/contracts";
import type { ActorContext } from "@stajz/identity";
import { forbidden } from "./errors.js";
import { encodeCursor, normalizePageLimit, parseTimestampIdCursor } from "./pagination.js";
import type { KnowledgeModulePorts } from "./ports.js";

function assertAdmin(actor: ActorContext): void {
  if (!actor.roles.includes("admin")) {
    throw forbidden("Bu işlem yalnızca yöneticilere açıktır.");
  }
}

export class AuditEventService {
  constructor(private readonly ports: KnowledgeModulePorts) {}

  async listAuditEvents(
    actor: ActorContext,
    query: {
      actorUserId?: string;
      action?: string;
      targetType?: string;
      limit?: number;
      cursor?: string;
    },
  ): Promise<AuditEventListResponse> {
    assertAdmin(actor);
    const limit = normalizePageLimit(query.limit);
    const parsedCursor = parseTimestampIdCursor(query.cursor, "createdAt");
    const cursorCreatedAt = parsedCursor?.timestamp;
    const cursorId = parsedCursor?.id;

    const result = await this.ports.auditEvents.listAuditEvents({
      ...(query.actorUserId === undefined ? {} : { actorUserId: query.actorUserId }),
      ...(query.action === undefined ? {} : { action: query.action }),
      ...(query.targetType === undefined ? {} : { targetType: query.targetType }),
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
}
