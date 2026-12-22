import type { CommonError } from "@stajz/contracts";
import type { ActorContext } from "./types.js";

export type PolicyDecision =
  | { allowed: true }
  | { allowed: false; error: CommonError; statusCode: 403 | 404 };

const allow: PolicyDecision = { allowed: true };

function deny(code: CommonError["code"], statusCode: 403 | 404, message: string): PolicyDecision {
  return { allowed: false, statusCode, error: { code, message, retryable: false } };
}

export function requireRole(actor: ActorContext, allowedRoles: readonly string[]): PolicyDecision {
  return actor.roles.some((role) => allowedRoles.includes(role))
    ? allow
    : deny("forbidden", 403, "Bu işlem için rolünüz yeterli değil.");
}

export function authorizeRecord(
  actor: ActorContext,
  record: { ownerUserId?: string | null; departmentId?: string | null },
): PolicyDecision {
  const hasStudentRole = actor.roles.includes("student");
  const hasCommissionRole = actor.roles.includes("commission");

  if (!hasStudentRole && !hasCommissionRole) {
    return deny("forbidden", 403, "Bu kayıt türü rolünüz için kapalı.");
  }
  if (hasStudentRole && record.ownerUserId === actor.userId) return allow;
  if (hasCommissionRole && record.departmentId !== null && record.departmentId !== undefined && actor.assignedDepartmentIds.includes(record.departmentId)) return allow;

  return deny("not_found", 404, "Kayıt bulunamadı.");
}

export function authorizeField(
  actor: ActorContext,
  field: string,
  record: { departmentId?: string | null },
): PolicyDecision {
  if (field !== "internalNote") return allow;
  if (actor.roles.includes("commission") && record.departmentId !== null && record.departmentId !== undefined && actor.assignedDepartmentIds.includes(record.departmentId)) {
    return allow;
  }
  return deny("forbidden", 403, "Bu alan rolünüz için kapalı.");
}
