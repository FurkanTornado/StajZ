import type { Role, ScenarioAccount, SessionUser } from "@stajz/contracts";

export type RoleAssignment = {
  role: Role;
  departmentId: string | null;
  departmentCode: string | null;
};

export type IdentityPrincipal = {
  id: string;
  accountHandle: string;
  displayName: string;
  isSynthetic: boolean;
  active: boolean;
  assignments: RoleAssignment[];
};

export type ActorContext = {
  userId: string;
  roles: Role[];
  /** Departments where this user has a commission assignment; student assignments do not grant commission scope. */
  assignedDepartmentIds: string[];
};

export type StoredSession = {
  id: string;
  userId: string;
  csrfTokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  user: IdentityPrincipal;
};

export type AuthenticatedSession = {
  id: string;
  user: SessionUser;
  actor: ActorContext;
  csrfToken: string;
  expiresAt: Date;
};

export type ScenarioIdentity = IdentityPrincipal & {
  label: string;
};

export function toActorContext(identity: IdentityPrincipal): ActorContext {
  return {
    userId: identity.id,
    roles: [...new Set(identity.assignments.map((assignment) => assignment.role))],
    assignedDepartmentIds: [...new Set(identity.assignments.flatMap((assignment) =>
      assignment.role === "commission" && assignment.departmentId !== null ? [assignment.departmentId] : []))],
  };
}

export function toSessionUser(identity: IdentityPrincipal): SessionUser {
  const actor = toActorContext(identity);
  const primaryDepartmentId = identity.assignments.find((assignment) =>
    assignment.role === "student" && assignment.departmentId !== null)?.departmentId ?? undefined;

  return {
    id: identity.id,
    displayName: identity.displayName,
    roles: actor.roles,
    assignedDepartmentIds: actor.assignedDepartmentIds,
    ...(primaryDepartmentId ? { departmentId: primaryDepartmentId } : {}),
    isSynthetic: identity.isSynthetic,
    capabilities: actor.roles.map((role) => `${role}.home`),
  };
}

export function toScenarioAccount(identity: ScenarioIdentity): ScenarioAccount {
  const assignment = identity.assignments[0];
  if (assignment === undefined) throw new Error("Scenario account must have a role assignment.");
  return {
    accountHandle: identity.accountHandle,
    displayLabel: identity.label,
    role: assignment.role,
    departmentCode: assignment.departmentCode,
    isSynthetic: true,
  };
}
