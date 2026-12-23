import { Writable } from "node:stream";
import { Value } from "@sinclair/typebox/value";
import { ApiErrorResponseSchema } from "@stajz/contracts";
import { describe, expect, it } from "vitest";
import { buildApiApp } from "./app.js";
import type { ApiConfig } from "./config.js";
import type { IdentityProviderPort, IdentityRepository, SessionInsert, SessionRevocation } from "@stajz/identity";
import type { IdentityPrincipal, ScenarioIdentity, StoredSession } from "@stajz/identity";

const departmentA = "synthetic-department-a";
const identityA: IdentityPrincipal = {
  id: "synthetic-student-a",
  accountHandle: "student-a",
  displayName: "Sentetik Öğrenci A",
  isSynthetic: true,
  active: true,
  assignments: [{ role: "student", departmentId: departmentA, departmentCode: "SYN-A" }],
};
const scenarios: ScenarioIdentity[] = [
  { ...identityA, label: "Bölüm A" },
  {
    id: "synthetic-commission-a", accountHandle: "commission-a", displayName: "Sentetik Komisyon A", isSynthetic: true, active: true,
    assignments: [{ role: "commission", departmentId: departmentA, departmentCode: "SYN-A" }], label: "Bölüm A",
  },
  {
    id: "synthetic-admin", accountHandle: "demo-admin", displayName: "Sentetik Yönetici", isSynthetic: true, active: true,
    assignments: [{ role: "admin", departmentId: null, departmentCode: null }], label: "Yönetim hesabı",
  },
];

class MemoryIdentityRepository implements IdentityRepository {
  readonly sessions = new Map<string, StoredSession>();

  async listScenarioIdentities(): Promise<ScenarioIdentity[]> {
    return scenarios;
  }

  async findScenarioIdentity(accountHandle: string): Promise<IdentityPrincipal | null> {
    const identity = scenarios.find((scenario) => scenario.accountHandle === accountHandle);
    return identity ?? null;
  }

  async createSession(input: SessionInsert): Promise<void> {
    const user = scenarios.find((scenario) => scenario.id === input.userId);
    if (user === undefined) throw new Error("fixture identity missing");
    this.sessions.set(input.tokenHash, {
      id: input.id,
      userId: input.userId,
      csrfTokenHash: input.csrfTokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null,
      user,
    });
  }

  async findSessionByTokenHash(tokenHash: string): Promise<StoredSession | null> {
    return this.sessions.get(tokenHash) ?? null;
  }

  async revokeSession(input: SessionRevocation): Promise<void> {
    for (const [hash, session] of this.sessions) {
      if (session.id === input.sessionId) this.sessions.set(hash, { ...session, revokedAt: input.revokedAt });
    }
  }
}

function makeConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 3001,
    appOrigin: "http://127.0.0.1:5173",
    demoScenariosEnabled: true,
    sessionCookieName: "stajz_session",
    sessionCookieSecure: false,
    sessionTtlSeconds: 60,
    logLevel: "silent",
    ...overrides,
  };
}

function providerFor(repository: IdentityRepository): IdentityProviderPort {
  return {
    listScenarioAccounts: () => repository.listScenarioIdentities(),
    authenticateScenarioAccount: (accountHandle) => repository.findScenarioIdentity(accountHandle),
  };
}

function setCookieValues(headers: Record<string, unknown>): string[] {
  const value = headers["set-cookie"];
  if (Array.isArray(value)) return value.filter((cookieValue): cookieValue is string => typeof cookieValue === "string");
  return typeof value === "string" ? value.split(/,(?=\s*stajz_)/) : [];
}

function cookieFrom(headers: Record<string, unknown>, name = "stajz_session"): string {
  const setCookie = setCookieValues(headers).find((value) => value.startsWith(`${name}=`));
  if (setCookie === undefined) throw new Error(`${name} cookie missing`);
  return setCookie.split(";", 1)[0] ?? "";
}

async function loginWithCsrf(app: ReturnType<typeof buildApiApp>, payload: Record<string, unknown>) {
  const csrf = await app.inject({ method: "GET", url: "/api/v1/auth/csrf" });
  const csrfToken = csrf.json().csrfToken as string;
  return await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: { cookie: cookieFrom(csrf.headers, "stajz_login_csrf"), "x-csrf-token": csrfToken },
    payload,
  });
}

describe("G06 identity HTTP foundation", () => {
  it("returns a private session snapshot or an anonymous state without an error", async () => {
    const repository = new MemoryIdentityRepository();
    const app = buildApiApp({ config: makeConfig(), identityRepository: repository, identityProvider: providerFor(repository) });
    try {
      const anonymous = await app.inject({ method:"GET",url:"/api/v1/auth/session" });
      expect(anonymous.statusCode).toBe(200);
      expect(anonymous.headers["cache-control"]).toBe("no-store");
      expect(anonymous.json()).toEqual({session:null});
      const login = await loginWithCsrf(app,{accountHandle:"student-a"});
      const session = await app.inject({method:"GET",url:"/api/v1/auth/session",headers:{cookie:cookieFrom(login.headers)}});
      expect(session.json().session).toMatchObject({user:{id:identityA.id},csrfToken:expect.any(String)});
    } finally { await app.close(); }
  });
  it("keeps scenario listing and login closed by default", async () => {
    const repository = new MemoryIdentityRepository();
    const app = buildApiApp({ config: makeConfig({ demoScenariosEnabled: false }), identityRepository: repository, identityProvider: providerFor(repository) });
    const list = await app.inject({ method: "GET", url: "/api/v1/auth/scenario-accounts" });
    const login = await loginWithCsrf(app, { accountHandle: "student-a" });
    expect(list.statusCode).toBe(404);
    expect(list.json().error.code).toBe("NOT_FOUND");
    expect(login.statusCode).toBe(401);
    expect(login.json().error.code).toBe("UNAUTHENTICATED");
    expect(repository.sessions.size).toBe(0);
    await app.close();
  });

  it("requires an anonymous CSRF cookie and matching header before login", async () => {
    const repository = new MemoryIdentityRepository();
    const app = buildApiApp({ config: makeConfig(), identityRepository: repository, identityProvider: providerFor(repository) });
    const missing = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { accountHandle: "student-a" } });
    expect(missing.statusCode).toBe(403);
    expect(missing.json().error.code).toBe("CSRF_FAILED");

    const csrf = await app.inject({ method: "GET", url: "/api/v1/auth/csrf" });
    const token = csrf.json().csrfToken as string;
    const mismatch = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { cookie: cookieFrom(csrf.headers, "stajz_login_csrf"), "x-csrf-token": `${token}x` },
      payload: { accountHandle: "student-a" },
    });
    expect(mismatch.statusCode).toBe(403);
    expect(repository.sessions.size).toBe(0);
    await app.close();
  });

  it("validates requests and returns a requestId in the common API envelope", async () => {
    const repository = new MemoryIdentityRepository();
    const app = buildApiApp({ config: makeConfig(), identityRepository: repository, identityProvider: providerFor(repository) });
    const response = await loginWithCsrf(app, { accountHandle: "student-a", role: "admin" });
    const body = response.json();
    expect(response.statusCode).toBe(400);
    expect(Value.Check(ApiErrorResponseSchema, body)).toBe(true);
    expect(body.error.code).toBe("INVALID_INPUT");
    expect(body.error.requestId).toBe(response.headers["x-request-id"]);
    expect(JSON.stringify(body)).not.toContain("student-a");
    await app.close();
  });

  it("uses the common error envelope for unknown routes and malformed JSON", async () => {
    const repository = new MemoryIdentityRepository();
    const app = buildApiApp({ config: makeConfig(), identityRepository: repository, identityProvider: providerFor(repository) });
    const missing = await app.inject({ method: "GET", url: "/api/v1/unknown" });
    const malformed = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { "content-type": "application/json" },
      payload: "{",
    });

    expect(missing.statusCode).toBe(404);
    expect(Value.Check(ApiErrorResponseSchema, missing.json())).toBe(true);
    expect(missing.json().error.code).toBe("NOT_FOUND");
    expect(malformed.statusCode).toBe(400);
    expect(Value.Check(ApiErrorResponseSchema, malformed.json())).toBe(true);
    expect(malformed.json().error.code).toBe("INVALID_INPUT");
    await app.close();
  });

  it("sets an HttpOnly SameSite cookie and rejects missing CSRF before revocation", async () => {
    const repository = new MemoryIdentityRepository();
    const app = buildApiApp({ config: makeConfig(), identityRepository: repository, identityProvider: providerFor(repository) });
    const login = await loginWithCsrf(app, { accountHandle: "student-a" });
    const cookie = cookieFrom(login.headers);
    const session = login.json();
    const setCookieHeaders = setCookieValues(login.headers).join(" ");
    expect(login.statusCode).toBe(200);
    expect(login.headers["cache-control"]).toBe("no-store");
    expect(setCookieHeaders).toContain("HttpOnly");
    expect(setCookieHeaders).toContain("SameSite=Lax");
    expect(setCookieHeaders).not.toContain("Secure");

    const denied = await app.inject({ method: "POST", url: "/api/v1/auth/logout", headers: { cookie } });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe("CSRF_FAILED");
    const stillValid = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie } });
    expect(stillValid.statusCode).toBe(200);
    expect(stillValid.json().csrfToken).toBe(session.csrfToken);
    await app.close();
  });

  it("rejects expired, revoked, and modified session cookies", async () => {
    const repository = new MemoryIdentityRepository();
    let now = new Date("2026-12-22T12:00:00.000Z");
    const app = buildApiApp({ config: makeConfig({ sessionTtlSeconds: 2 }), identityRepository: repository, identityProvider: providerFor(repository), now: () => now });

    const expiredLogin = await loginWithCsrf(app, { accountHandle: "student-a" });
    const expiredCookie = cookieFrom(expiredLogin.headers);
    now = new Date(now.getTime() + 2_001);
    const expired = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie: expiredCookie } });
    expect(expired.statusCode).toBe(401);

    now = new Date("2026-12-22T12:05:00.000Z");
    const activeLogin = await loginWithCsrf(app, { accountHandle: "student-a" });
    const activeCookie = cookieFrom(activeLogin.headers);
    const token = activeCookie.split("=", 2)[1] ?? "";
    const changedToken = `${token[0] === "a" ? "b" : "a"}${token.slice(1)}`;
    const modified = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie: `stajz_session=${changedToken}` } });
    expect(modified.statusCode).toBe(401);

    const logout = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { cookie: activeCookie, "x-csrf-token": activeLogin.json().csrfToken },
    });
    const revoked = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie: activeCookie } });
    expect(logout.statusCode).toBe(204);
    expect(revoked.statusCode).toBe(401);
    await app.close();
  });

  it("logs only request metadata and never logs handles or cookie values", async () => {
    const repository = new MemoryIdentityRepository();
    const lines: string[] = [];
    const stream = new Writable({ write(chunk, _encoding, callback) { lines.push(Buffer.from(chunk).toString("utf8")); callback(); } });
    const app = buildApiApp({ config: makeConfig({ logLevel: "info" }), identityRepository: repository, identityProvider: providerFor(repository), logStream: stream });
    const login = await loginWithCsrf(app, { accountHandle: "student-a" });
    await app.close();
    const output = lines.join("");
    expect(login.statusCode).toBe(200);
    expect(output).toContain("/api/v1/auth/login");
    expect(output).not.toContain("student-a");
    expect(output).not.toContain(cookieFrom(login.headers).split("=", 2)[1]);
  });

  it("rejects NUL bytes in body (including nested objects/arrays), query, and params with 400 INVALID_INPUT without altering auth or CSRF", async () => {
    const repository = new MemoryIdentityRepository();
    const app = buildApiApp({
      config: makeConfig(),
      identityRepository: repository,
      identityProvider: providerFor(repository),
      routeModules: [
        (scope) => {
          scope.post("/api/v1/test-nul/:itemId", async () => ({ ok: true }));
          scope.get("/api/v1/test-nul/:itemId", async () => ({ ok: true }));
        },
      ],
    });
    try {
      const loginNul = await loginWithCsrf(app, { accountHandle: "student-a\u0000" });
      expect(loginNul.statusCode).toBe(400);
      expect(Value.Check(ApiErrorResponseSchema, loginNul.json())).toBe(true);
      expect(loginNul.json().error.code).toBe("INVALID_INPUT");

      const nestedObj = await app.inject({
        method: "POST",
        url: "/api/v1/test-nul/ok",
        payload: { outer: { inner: "abc\u0000def" } },
      });
      expect(nestedObj.statusCode).toBe(400);
      expect(nestedObj.json().error.code).toBe("INVALID_INPUT");

      const nestedArr = await app.inject({
        method: "POST",
        url: "/api/v1/test-nul/ok",
        payload: { list: ["clean", { text: "bad\u0000text" }] },
      });
      expect(nestedArr.statusCode).toBe(400);
      expect(nestedArr.json().error.code).toBe("INVALID_INPUT");

      const queryNul = await app.inject({
        method: "GET",
        url: "/api/v1/test-nul/ok?filter=abc%00def",
      });
      expect(queryNul.statusCode).toBe(400);
      expect(queryNul.json().error.code).toBe("INVALID_INPUT");

      const paramNul = await app.inject({
        method: "GET",
        url: "/api/v1/test-nul/item%00id",
      });
      expect(paramNul.statusCode).toBe(400);
      expect(paramNul.json().error.code).toBe("INVALID_INPUT");

      // Normal auth and CSRF behavior remains intact
      const missingCsrf = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { accountHandle: "student-a" } });
      expect(missingCsrf.statusCode).toBe(403);
      expect(missingCsrf.json().error.code).toBe("CSRF_FAILED");

      const unauth = await app.inject({ method: "GET", url: "/api/v1/auth/me" });
      expect(unauth.statusCode).toBe(401);
      expect(unauth.json().error.code).toBe("UNAUTHENTICATED");
    } finally {
      await app.close();
    }
  });
});
