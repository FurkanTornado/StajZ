import { requireRole, type AuthenticatedSession } from "@stajz/identity";
import { ChatDomainError } from "./errors.js";

export type KnowledgeRetrievalScope = {
  readonly institutionId: string;
  readonly departmentId: string;
  readonly termId: string;
  readonly effectiveDate: string;
};

export type KnowledgeRetrievalQuery = KnowledgeRetrievalScope & {
  readonly query: string;
  readonly limit: number;
};

export type RetrievedKnowledgeChunk = {
  readonly chunkId: string;
  readonly knowledgeVersionId: string;
  readonly title: string;
  readonly version: number;
  readonly pageOrSectionRef: string;
  readonly contentText: string;
  readonly score: number;
};

export interface KnowledgeRetrievalPort {
  retrieve(query: KnowledgeRetrievalQuery): Promise<readonly RetrievedKnowledgeChunk[]>;
}

const ISTANBUL_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Istanbul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Formats a timestamp as YYYY-MM-DD in the Europe/Istanbul calendar day.
 */
export function toIstanbulDateString(date: Date): string {
  const parts = ISTANBUL_DATE_FORMATTER.formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error("Europe/Istanbul tarihi biçimlendirilemedi.");
  }
  return `${year}-${month}-${day}`;
}

export function assertChatAccess(session: AuthenticatedSession): void {
  const decision = requireRole(session.actor, ["student", "commission"]);
  if (!decision.allowed) {
    throw new ChatDomainError(403, decision.error);
  }
}

export function authorizedDepartmentIdsForSession(session: AuthenticatedSession): readonly string[] {
  const ids = new Set<string>();
  if (session.actor.roles.includes("student") && session.user.departmentId !== undefined) {
    ids.add(session.user.departmentId);
  }
  if (session.actor.roles.includes("commission")) {
    for (const departmentId of session.actor.assignedDepartmentIds) {
      ids.add(departmentId);
    }
  }
  return [...ids];
}

export function resolveDefaultDepartmentIdForSession(session: AuthenticatedSession): string {
  assertChatAccess(session);
  if (session.actor.roles.includes("student") && session.user.departmentId !== undefined) {
    return session.user.departmentId;
  }
  const commissionDepartment = session.actor.assignedDepartmentIds[0];
  if (commissionDepartment !== undefined) {
    return commissionDepartment;
  }
  throw new ChatDomainError(403, {
    code: "forbidden",
    message: "Sohbet kapsamı için yetkili bölüm bulunamadı.",
    retryable: false,
  });
}

/**
 * Builds retrieval scope strictly from the verified server session and server-owned context.
 * Question text or model output can never override institution, department, or user scope.
 */
export function buildRetrievalScopeFromSession(
  session: AuthenticatedSession,
  serverContext: {
    readonly institutionId: string;
    readonly departmentId: string;
    readonly termId: string;
    readonly now: Date;
  },
): KnowledgeRetrievalScope {
  assertChatAccess(session);
  const allowedDepartments = authorizedDepartmentIdsForSession(session);
  if (!allowedDepartments.includes(serverContext.departmentId)) {
    throw new ChatDomainError(403, {
      code: "forbidden",
      message: "Oturumunuz bu bölümün bilgi kaynaklarına erişim yetkisine sahip değil.",
      retryable: false,
    });
  }
  return {
    institutionId: serverContext.institutionId,
    departmentId: serverContext.departmentId,
    termId: serverContext.termId,
    effectiveDate: toIstanbulDateString(serverContext.now),
  };
}
