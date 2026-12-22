import { createHash } from "node:crypto";
import { createDatabase, PostgresIdentityRepository } from "@stajz/postgres";
import { authorizeField, authorizeRecord, requireRole, ScenarioIdentityProvider } from "@stajz/identity";
import { describe, expect, it } from "vitest";
import { buildApiApp } from "./app.js";
import type { ApiConfig } from "./config.js";
import type { ActorContext } from "@stajz/identity";

const databaseUrl = process.env.G06_TEST_DATABASE_URL;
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
      expect(dbName.rows[0]?.name.startsWith("stajz_g06_")).toBe(true);
      const accounts = await app.inject({ method: "GET", url: "/api/v1/auth/scenario-accounts" });
      expect(accounts.statusCode).toBe(200);
      expect(accounts.json().items).toHaveLength(5);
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
});
