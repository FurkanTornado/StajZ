import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { IdentityRepository, SessionInsert, SessionRevocation } from "@stajz/identity";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema.js";
import type { IdentityPrincipal, RoleAssignment, ScenarioIdentity, StoredSession } from "@stajz/identity";

type Database = NodePgDatabase<typeof schema>;

type IdentityRow = {
  userId: string;
  accountHandle: string;
  displayName: string;
  isSynthetic: boolean;
  active: boolean;
  role: "student" | "commission" | "admin";
  departmentId: string | null;
  departmentCode: string | null;
};

export class PostgresIdentityRepository implements IdentityRepository {
  constructor(private readonly db: Database) {}

  async listScenarioIdentities(): Promise<ScenarioIdentity[]> {
    const rows = await this.selectIdentityRows();
    return this.groupIdentities(rows).map((identity) => ({
      ...identity,
      label: this.scenarioLabel(identity),
    }));
  }

  async findScenarioIdentity(accountHandle: string): Promise<IdentityPrincipal | null> {
    const rows = await this.selectIdentityRows(accountHandle);
    return this.groupIdentities(rows)[0] ?? null;
  }

  async createSession(input: SessionInsert): Promise<void> {
    await this.db.transaction(async (transaction) => {
      await transaction.insert(schema.sessions).values({
        id: input.id,
        userId: input.userId,
        tokenHash: input.tokenHash,
        csrfTokenHash: input.csrfTokenHash,
        expiresAt: input.expiresAt,
      });
      await transaction.insert(schema.auditEvents).values({
        id: randomUUID(),
        actorUserId: input.userId,
        actorRole: input.actorRole,
        action: "session.created",
        targetType: "session",
        targetId: input.id,
        requestId: input.requestId,
        metadata: { authenticationMethod: "scenario" },
      });
    });
  }

  async findSessionByTokenHash(tokenHash: string): Promise<StoredSession | null> {
    const [session] = await this.db.select({
      id: schema.sessions.id,
      userId: schema.sessions.userId,
      csrfTokenHash: schema.sessions.csrfTokenHash,
      expiresAt: schema.sessions.expiresAt,
      revokedAt: schema.sessions.revokedAt,
    }).from(schema.sessions).where(eq(schema.sessions.tokenHash, tokenHash)).limit(1);
    if (session === undefined) return null;
    const identityRows = await this.selectIdentityRows(undefined, session.userId);
    const user = this.groupIdentities(identityRows)[0];
    if (user === undefined) return null;
    return { ...session, user };
  }

  async revokeSession(input: SessionRevocation): Promise<void> {
    await this.db.transaction(async (transaction) => {
      const [revoked] = await transaction.update(schema.sessions).set({ revokedAt: input.revokedAt })
        .where(and(eq(schema.sessions.id, input.sessionId), eq(schema.sessions.userId, input.actorUserId), isNull(schema.sessions.revokedAt)))
        .returning({ id: schema.sessions.id });
      if (revoked === undefined) return;
      await transaction.insert(schema.auditEvents).values({
        id: randomUUID(),
        actorUserId: input.actorUserId,
        actorRole: input.actorRole,
        action: "session.revoked",
        targetType: "session",
        targetId: input.sessionId,
        requestId: input.requestId,
        metadata: { reason: "logout" },
      });
    });
  }

  private async selectIdentityRows(accountHandle?: string, userId?: string): Promise<IdentityRow[]> {
    const rows = await this.db.select({
      userId: schema.users.id,
      accountHandle: schema.users.accountHandle,
      displayName: schema.users.displayName,
      isSynthetic: schema.users.isSynthetic,
      active: schema.users.active,
      role: schema.roleAssignments.role,
      departmentId: schema.roleAssignments.departmentId,
      departmentCode: schema.departments.code,
    }).from(schema.users)
      .innerJoin(schema.roleAssignments, eq(schema.roleAssignments.userId, schema.users.id))
      .leftJoin(schema.departments, eq(schema.departments.id, schema.roleAssignments.departmentId))
      .where(and(
        eq(schema.users.isSynthetic, true),
        ...(accountHandle === undefined ? [] : [eq(schema.users.accountHandle, accountHandle)]),
        ...(userId === undefined ? [] : [eq(schema.users.id, userId)]),
      ))
      .orderBy(asc(schema.users.accountHandle), asc(schema.roleAssignments.role), asc(schema.roleAssignments.departmentId));
    return rows;
  }

  private groupIdentities(rows: IdentityRow[]): IdentityPrincipal[] {
    const grouped = new Map<string, IdentityPrincipal>();
    for (const row of rows) {
      let identity = grouped.get(row.userId);
      if (identity === undefined) {
        identity = {
          id: row.userId,
          accountHandle: row.accountHandle,
          displayName: row.displayName,
          isSynthetic: row.isSynthetic,
          active: row.active,
          assignments: [],
        };
        grouped.set(row.userId, identity);
      }
      const assignment: RoleAssignment = { role: row.role, departmentId: row.departmentId, departmentCode: row.departmentCode };
      identity.assignments.push(assignment);
    }
    return [...grouped.values()];
  }

  private scenarioLabel(identity: IdentityPrincipal): string {
    const assignment = identity.assignments[0];
    if (assignment === undefined) return "Demo hesabı";
    if (assignment.role === "admin") return "Yönetim hesabı";
    const departmentLabel = assignment.departmentCode?.replace(/^SYN-/, "") ?? "";
    return departmentLabel.length > 0 ? `Bölüm ${departmentLabel}` : "Bölüm hesabı";
  }
}
