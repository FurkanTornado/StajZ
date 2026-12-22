import { createHash, randomUUID } from "node:crypto";
import { createDatabase, PostgresIdentityRepository } from "@stajz/postgres";
import { authorizeField, authorizeRecord, requireRole, ScenarioIdentityProvider } from "@stajz/identity";
import { describe, expect, it } from "vitest";
import { buildApiApp } from "./app.js";
import type { ApiConfig } from "./config.js";
import type { ActorContext } from "@stajz/identity";

const databaseUrl = process.env.TEST_DATABASE_URL;
const postgresSuite = describe.skipIf(databaseUrl === undefined || databaseUrl.length === 0);

function config(): ApiConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 3001,
    appOrigin: "http://127.0.0.1:5173",
    demoScenariosEnabled: true,
    sessionCookieName: "stajz_session",
    sessionCookieSecure: false,
    sessionTtlSeconds: 3_600,
    logLevel: "silent",
  };
}

function cookieFrom(headers: Record<string, unknown>, name = "stajz_session"): string {
  const rawValue = headers["set-cookie"];
  const values = Array.isArray(rawValue)
    ? rawValue.filter((value): value is string => typeof value === "string")
    : typeof rawValue === "string" ? rawValue.split(/,(?=\s*stajz_)/) : [];
  const header = values.find((value) => value.startsWith(`${name}=`));
  if (header === undefined) throw new Error(`${name} cookie missing`);
  return header.split(";", 1)[0] ?? "";
}

async function login(app: ReturnType<typeof buildApiApp>, accountHandle: string) {
  const csrf = await app.inject({ method: "GET", url: "/api/v1/auth/csrf" });
  const csrfToken = csrf.json().csrfToken as string;
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: { cookie: cookieFrom(csrf.headers, "stajz_login_csrf"), "x-csrf-token": csrfToken },
    payload: { accountHandle },
  });
  if (response.statusCode !== 200) throw new Error(`Synthetic login failed with ${response.statusCode}`);
  return { cookie: cookieFrom(response.headers), session: response.json() as { csrfToken: string; user: { id: string; roles: ActorContext["roles"]; assignedDepartmentIds: string[]; departmentId?: string } } };
}

postgresSuite("identity policy with PostgreSQL", () => {
  it("passes own/foreign student, same/foreign department commission, admin, and anonymous scenarios", async () => {
    if (databaseUrl === undefined) return;
    const { db, pool } = createDatabase(databaseUrl);
    let now = new Date("2026-12-22T12:00:00.000Z");
    const repository = new PostgresIdentityRepository(db);
    const identityProvider = new ScenarioIdentityProvider(repository);
    const app = buildApiApp({ config: config(), identityRepository: repository, identityProvider, now: () => now });

    try {
      const dbName = await pool.query<{ name: string }>("SELECT current_database() AS name");
      expect(dbName.rows[0]?.name.startsWith("stajz_test_")).toBe(true);
      const accounts = await app.inject({ method: "GET", url: "/api/v1/auth/scenario-accounts" });
      expect(accounts.statusCode).toBe(200);
      expect(accounts.json().items.map((item: { accountHandle: string }) => item.accountHandle).sort()).toEqual(expect.arrayContaining([
        "commission-a", "commission-b", "demo-admin", "student-a", "student-b",
      ]));
      expect(new Set(accounts.json().items.map((item: { departmentCode: string | null }) => item.departmentCode).filter(Boolean)).size).toBe(2);

      const studentA = await login(app, "student-a");
      const studentB = await login(app, "student-b");
      const commissionA = await login(app, "commission-a");
      const commissionB = await login(app, "commission-b");
      const admin = await login(app, "demo-admin");
      const departmentId = studentA.session.user.departmentId;
      if (departmentId === undefined) throw new Error("Student scenario requires a department.");
      const record = { ownerUserId: studentA.session.user.id, departmentId };
      const actor = (session: Awaited<ReturnType<typeof login>>): ActorContext => ({
        userId: session.session.user.id,
        roles: session.session.user.roles,
        assignedDepartmentIds: session.session.user.assignedDepartmentIds,
      });

      expect(authorizeRecord(actor(studentA), record)).toEqual({ allowed: true });
      expect(authorizeRecord(actor(studentB), record)).toMatchObject({ allowed: false, statusCode: 404, error: { code: "not_found" } });
      expect(authorizeRecord(actor(commissionA), record)).toEqual({ allowed: true });
      expect(authorizeRecord(actor(commissionB), record)).toMatchObject({ allowed: false, statusCode: 404, error: { code: "not_found" } });
      expect(authorizeRecord(actor(admin), record)).toMatchObject({ allowed: false, statusCode: 403, error: { code: "forbidden" } });
      expect(requireRole(actor(studentA), ["commission"])).toMatchObject({ allowed: false, statusCode: 403 });
      expect(authorizeField(actor(studentA), "internalNote", record)).toMatchObject({ allowed: false, statusCode: 403 });
      expect(authorizeField(actor(commissionA), "internalNote", record)).toEqual({ allowed: true });

      const anonymous = await app.inject({ method: "GET", url: "/api/v1/auth/me" });
      expect(anonymous.statusCode).toBe(401);
      expect(anonymous.json().error.code).toBe("UNAUTHENTICATED");
    } finally {
      await app.close();
      await pool.end();
    }
  });

  it("orders scenario accounts and assignments and isolates commission scope for a multi-role user", async () => {
    if (databaseUrl === undefined) return;
    const { db, pool } = createDatabase(databaseUrl);
    const repository = new PostgresIdentityRepository(db);
    const app = buildApiApp({ config: config(), identityRepository: repository, identityProvider: new ScenarioIdentityProvider(repository) });
    try {
      const departments = await pool.query<{ id: string; code: string }>(
        "SELECT id, code FROM departments WHERE code IN ($1, $2)", ["SYN-A", "SYN-B"],
      );
      const departmentA = departments.rows.find((department) => department.code === "SYN-A")?.id;
      const departmentB = departments.rows.find((department) => department.code === "SYN-B")?.id;
      if (departmentA === undefined || departmentB === undefined) throw new Error("Synthetic department fixtures are missing.");

      const userId = "00000000-0000-4000-8000-000000000626";
      await pool.query(
        "INSERT INTO users (id, account_handle, display_name, is_synthetic) VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING",
        [userId, "dual-role-review", "Sentetik çok rollü kullanıcı"],
      );
      await pool.query(
        "INSERT INTO role_assignments (id, user_id, role, department_id) VALUES ($1, $2, 'student', $3), ($4, $2, 'commission', $5) ON CONFLICT DO NOTHING",
        ["00000000-0000-4000-8000-000000000636", userId, departmentA, "00000000-0000-4000-8000-000000000637", departmentB],
      );

      const accounts = await repository.listScenarioIdentities();
      expect(accounts.map((account) => account.accountHandle)).toEqual([
        "commission-a", "commission-b", "demo-admin", "dual-role-review", "student-a", "student-b",
      ]);
      const dualRoleIdentity = await repository.findScenarioIdentity("dual-role-review");
      expect(dualRoleIdentity?.assignments.map((assignment) => assignment.role)).toEqual(["student", "commission"]);

      const dualRoleSession = await login(app, "dual-role-review");
      expect(dualRoleSession.session.user.roles).toEqual(["student", "commission"]);
      expect(dualRoleSession.session.user.assignedDepartmentIds).toEqual([departmentB]);
      const actor = {
        userId: dualRoleSession.session.user.id,
        roles: dualRoleSession.session.user.roles,
        assignedDepartmentIds: dualRoleSession.session.user.assignedDepartmentIds,
      };
      const studentDepartmentRecord = { ownerUserId: "another-student", departmentId: departmentA };
      const commissionDepartmentRecord = { ownerUserId: "another-student", departmentId: departmentB };
      expect(authorizeRecord(actor, studentDepartmentRecord)).toMatchObject({ allowed: false, statusCode: 404 });
      expect(authorizeField(actor, "internalNote", studentDepartmentRecord)).toMatchObject({ allowed: false, statusCode: 403 });
      expect(authorizeRecord(actor, commissionDepartmentRecord)).toEqual({ allowed: true });
      expect(authorizeField(actor, "internalNote", commissionDepartmentRecord)).toEqual({ allowed: true });
    } finally {
      await app.close();
      await pool.end();
    }
  });

  it("stores only session and CSRF token digests and appends PII-free audit events", async () => {
    if (databaseUrl === undefined) return;
    const { db, pool } = createDatabase(databaseUrl);
    const repository = new PostgresIdentityRepository(db);
    const app = buildApiApp({ config: config(), identityRepository: repository, identityProvider: new ScenarioIdentityProvider(repository) });
    try {
      const result = await login(app, "student-a");
      const token = result.cookie.split("=", 2)[1] ?? "";
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const stored = await pool.query<{ token_hash: string; csrf_token_hash: string }>(
        "SELECT token_hash, csrf_token_hash FROM sessions WHERE token_hash = $1",
        [tokenHash],
      );
      expect(stored.rows).toHaveLength(1);
      expect(stored.rows[0]?.token_hash).not.toBe(token);
      expect(stored.rows[0]?.csrf_token_hash).not.toBe(result.session.csrfToken);
      const audit = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
        "SELECT action, metadata FROM audit_events WHERE actor_user_id = $1 AND target_id = (SELECT id::text FROM sessions WHERE token_hash = $2)",
        [result.session.user.id, tokenHash],
      );
      expect(audit.rows).toEqual([{ action: "session.created", metadata: { authenticationMethod: "scenario" } }]);
      const oldCookie = result.cookie;
      const logout = await app.inject({ method: "POST", url: "/api/v1/auth/logout", headers: { cookie: oldCookie, "x-csrf-token": result.session.csrfToken } });
      expect(logout.statusCode).toBe(204);
      const auditAfterLogout = await pool.query<{ action: string }>(
        "SELECT action FROM audit_events WHERE actor_user_id = $1 AND target_id = (SELECT id::text FROM sessions WHERE token_hash = $2) ORDER BY action",
        [result.session.user.id, tokenHash],
      );
      expect(auditAfterLogout.rows.map((row) => row.action)).toEqual(["session.created", "session.revoked"]);
    } finally {
      await app.close();
      await pool.end();
    }
  });

  it("rejects expired, altered, and revoked cookies and missing CSRF against PostgreSQL", async () => {
    if (databaseUrl === undefined) return;
    const { db, pool } = createDatabase(databaseUrl);
    let now = new Date("2026-12-22T13:00:00.000Z");
    const repository = new PostgresIdentityRepository(db);
    const app = buildApiApp({ config: config(), identityRepository: repository, identityProvider: new ScenarioIdentityProvider(repository), now: () => now });
    try {
      const result = await login(app, "student-a");
      const deniedCsrf = await app.inject({ method: "POST", url: "/api/v1/auth/logout", headers: { cookie: result.cookie } });
      expect(deniedCsrf.statusCode).toBe(403);
      const token = result.cookie.split("=", 2)[1] ?? "";
      const altered = `${token[0] === "a" ? "b" : "a"}${token.slice(1)}`;
      expect((await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie: `stajz_session=${altered}` } })).statusCode).toBe(401);

      const expiredLogin = await login(app, "student-b");
      now = new Date(now.getTime() + 3_601_000);
      expect((await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie: expiredLogin.cookie } })).statusCode).toBe(401);

      now = new Date("2026-12-22T14:00:00.000Z");
      const revokedLogin = await login(app, "student-b");
      const logout = await app.inject({ method: "POST", url: "/api/v1/auth/logout", headers: { cookie: revokedLogin.cookie, "x-csrf-token": revokedLogin.session.csrfToken } });
      const revoked = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie: revokedLogin.cookie } });
      expect(logout.statusCode).toBe(204);
      expect(revoked.statusCode).toBe(401);
    } finally {
      await app.close();
      await pool.end();
    }
  });

  it("restricts deletion of audit actors and departments and blocks TRUNCATE", async () => {
    if (databaseUrl === undefined) return;
    const { db, pool } = createDatabase(databaseUrl);
    const repository = new PostgresIdentityRepository(db);
    const app = buildApiApp({ config: config(), identityRepository: repository, identityProvider: new ScenarioIdentityProvider(repository) });
    const client = await pool.connect();
    try {
      const user = await pool.query<{ id: string }>("SELECT id FROM users WHERE account_handle = $1", ["commission-a"]);
      const institution = await pool.query<{ id: string }>("SELECT id FROM institutions WHERE code = $1", ["STAJZ-SYNTHETIC"]);
      if (user.rows[0] === undefined || institution.rows[0] === undefined) throw new Error("Synthetic PostgreSQL fixtures are missing.");
      const departmentId = randomUUID();
      await pool.query("INSERT INTO departments (id, institution_id, code, name) VALUES ($1, $2, $3, $4)", [
        departmentId, institution.rows[0].id, `AUDIT-${departmentId.slice(0, 8)}`, "Sentetik denetim bölümü",
      ]);
      await pool.query(
        "INSERT INTO audit_events (id, actor_user_id, actor_role, action, target_type, target_id, department_id, request_id) VALUES ($1, $2, 'commission', 'test.restrict', 'department', $3::text, $3::uuid, $4)",
        [randomUUID(), user.rows[0].id, departmentId, randomUUID()],
      );

      await client.query("BEGIN");
      const expectRejected = async (query: string, values: unknown[] = []) => {
        await client.query("SAVEPOINT expect_restrict");
        try {
          await expect(client.query(query, values)).rejects.toThrow();
        } finally {
          await client.query("ROLLBACK TO SAVEPOINT expect_restrict");
          await client.query("RELEASE SAVEPOINT expect_restrict");
        }
      };
      try {
        await expectRejected("DELETE FROM users WHERE id = $1", [user.rows[0].id]);
        await expectRejected("DELETE FROM departments WHERE id = $1", [departmentId]);
        await expectRejected("TRUNCATE audit_events");
      } finally {
        await client.query("ROLLBACK");
      }
    } finally {
      await client.release();
      await app.close();
      await pool.end();
    }
  });
});
