import type {
  AdminUser,
  AdminUserAssignment,
  AdminUserListResponse,
  CreateAdminUserBody,
  Role,
  UpdateAdminUserRolesBody,
} from "@stajz/contracts";
import type { ActorContext } from "@stajz/identity";
import { forbidden, notFound, unprocessable } from "./errors.js";
import { encodeCursor, normalizePageLimit, parseHandleIdCursor } from "./pagination.js";
import type { KnowledgeModulePorts, MutationContext } from "./ports.js";

function assertAdmin(actor: ActorContext): void {
  if (!actor.roles.includes("admin")) {
    throw forbidden("Bu işlem yalnızca yöneticilere açıktır.");
  }
}

function buildAssignments(
  rolesInput: readonly Role[],
  assignedDepartmentIdsInput: readonly string[],
  departmentIdInput: string | null | undefined,
): { assignments: AdminUserAssignment[]; roles: Role[]; referencedDepartmentIds: string[] } {
  const roles = [...new Set(rolesInput)];
  if (roles.length === 0) {
    throw unprocessable("En az bir rol seçilmelidir.");
  }
  const assignedDepartmentIds = [...new Set(assignedDepartmentIdsInput)];
  const assignments: AdminUserAssignment[] = [];
  const referencedDepartmentIds = new Set<string>();

  if (roles.includes("admin")) {
    if (roles.length === 1 && (assignedDepartmentIds.length > 0 || (departmentIdInput !== undefined && departmentIdInput !== null))) {
      throw unprocessable("Yönetici rolüne bölüm ataması yapılmaz.", "ADMIN_NO_DEPARTMENT_SCOPE");
    }
    assignments.push({ role: "admin", departmentId: null });
  }

  if (roles.includes("commission")) {
    if (assignedDepartmentIds.length === 0) {
      throw unprocessable("Komisyon rolü için en az bir bölüm atanmalıdır.", "COMMISSION_DEPARTMENT_REQUIRED");
    }
    for (const departmentId of assignedDepartmentIds) {
      assignments.push({ role: "commission", departmentId });
      referencedDepartmentIds.add(departmentId);
    }
  }

  if (roles.includes("student")) {
    const resolvedStudentDepartment = departmentIdInput !== undefined && departmentIdInput !== null
      ? departmentIdInput
      : !roles.includes("commission") && assignedDepartmentIds.length === 1
        ? assignedDepartmentIds[0]
        : undefined;
    if (resolvedStudentDepartment === undefined) {
      throw unprocessable("Öğrenci rolü için tek bir bölüm seçilmelidir.", "STUDENT_DEPARTMENT_REQUIRED");
    }
    assignments.push({ role: "student", departmentId: resolvedStudentDepartment });
    referencedDepartmentIds.add(resolvedStudentDepartment);
  }

  return { assignments, roles, referencedDepartmentIds: [...referencedDepartmentIds] };
}

function assignmentsKey(assignments: readonly AdminUserAssignment[]): string {
  return [...assignments]
    .map((item) => `${item.role}:${item.departmentId ?? ""}`)
    .sort()
    .join("|");
}

export class AdminUserService {
  constructor(private readonly ports: KnowledgeModulePorts) {}

  async listUsers(
    actor: ActorContext,
    query: {
      role?: Role;
      departmentId?: string;
      limit?: number;
      cursor?: string;
    },
  ): Promise<AdminUserListResponse> {
    assertAdmin(actor);
    const limit = normalizePageLimit(query.limit);
    const parsedCursor = parseHandleIdCursor(query.cursor);
    const cursorHandle = parsedCursor?.accountHandle;
    const cursorId = parsedCursor?.id;

    const result = await this.ports.adminUsers.listUsers({
      ...(query.role === undefined ? {} : { role: query.role }),
      ...(query.departmentId === undefined ? {} : { departmentId: query.departmentId }),
      limit,
      ...(cursorHandle === undefined ? {} : { cursorHandle }),
      ...(cursorId === undefined ? {} : { cursorId }),
    });

    const last = result.items.at(-1);
    const nextCursor = result.hasMore && last !== undefined
      ? encodeCursor({ accountHandle: last.accountHandle, id: last.id })
      : null;

    return { items: result.items, nextCursor, hasMore: result.hasMore };
  }

  async createUser(ctx: MutationContext, input: CreateAdminUserBody): Promise<AdminUser> {
    assertAdmin(ctx.actor);

    if (input.isSynthetic !== true) {
      throw unprocessable("Bu ortamda yalnızca sentetik hesap oluşturulabilir.", "SYNTHETIC_ONLY");
    }
    const displayName = input.displayName.trim();
    const accountHandle = input.accountHandle.trim();
    if (displayName.length === 0 || accountHandle.length < 2) {
      throw unprocessable("Hesap adı ve görünen ad boş bırakılamaz.");
    }

    const { assignments, roles, referencedDepartmentIds } = buildAssignments(
      input.roles,
      input.assignedDepartmentIds,
      input.departmentId,
    );

    const studentNumber = input.studentNumber?.trim();
    const contactEmail = input.contactEmail?.trim();
    if (roles.includes("student") && (!studentNumber || !contactEmail)) {
      throw unprocessable("Öğrenci hesabı için öğrenci numarası ve iletişim e-postası gereklidir.", "STUDENT_PROFILE_REQUIRED");
    }

    if (referencedDepartmentIds.length > 0 && !(await this.ports.scopes.departmentsExist(referencedDepartmentIds))) {
      throw unprocessable("Seçilen bölümlerden en az biri bulunamadı.");
    }

    return await this.ports.adminUsers.createSyntheticUser({
      displayName,
      accountHandle,
      ...(studentNumber ? { studentNumber } : {}),
      ...(contactEmail ? { contactEmail } : {}),
      assignments,
      audit: {
        actorUserId: ctx.actor.userId,
        actorRole: "admin",
        action: "user.created",
        targetType: "user",
        targetId: "pending",
        departmentId: null,
        requestId: ctx.requestId,
        metadata: {
          isSynthetic: true,
          roleCount: roles.length,
          assignedDepartmentCount: referencedDepartmentIds.length,
        },
      },
    });
  }

  async updateUserRoles(
    ctx: MutationContext,
    userId: string,
    input: UpdateAdminUserRolesBody,
  ): Promise<AdminUser> {
    assertAdmin(ctx.actor);

    const existing = await this.ports.adminUsers.findUserById(userId);
    if (existing === null) {
      throw notFound("Kullanıcı bulunamadı.");
    }

    const { assignments, roles, referencedDepartmentIds } = buildAssignments(
      input.roles,
      input.assignedDepartmentIds,
      input.departmentId,
    );

    if (referencedDepartmentIds.length > 0 && !(await this.ports.scopes.departmentsExist(referencedDepartmentIds))) {
      throw unprocessable("Seçilen bölümlerden en az biri bulunamadı.");
    }

    const nextActive = input.active ?? existing.active;
    if (userId === ctx.actor.userId && (!roles.includes("admin") || !nextActive)) {
      throw unprocessable("Kendi yönetim yetkinizi veya hesabınızı kaldıramazsınız.", "CANNOT_REMOVE_OWN_ADMIN");
    }

    const removingAdminCapability = existing.active
      && existing.roles.includes("admin")
      && (!nextActive || !roles.includes("admin"));

    const assignmentsChanged = assignmentsKey(existing.assignments) !== assignmentsKey(assignments);
    const revokeSessions = !nextActive || (userId !== ctx.actor.userId && assignmentsChanged);

    return await this.ports.adminUsers.updateUserRoles({
      userId,
      assignments,
      active: nextActive,
      expectedVersion: input.expectedVersion,
      revokeSessions,
      enforceNotLastActiveAdmin: removingAdminCapability,
      now: ctx.now,
      audit: {
        actorUserId: ctx.actor.userId,
        actorRole: "admin",
        action: "user.roles_updated",
        targetType: "user",
        targetId: userId,
        departmentId: null,
        requestId: ctx.requestId,
        metadata: {
          active: nextActive,
          roleCount: roles.length,
          assignedDepartmentCount: referencedDepartmentIds.length,
          sessionsRevoked: revokeSessions,
        },
      },
    });
  }
}
