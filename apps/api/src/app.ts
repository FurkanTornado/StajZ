import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import { ApiErrorResponseSchema, CsrfTokenResponseSchema, ScenarioAccountListSchema, SessionResponseSchema, type InternalError } from "@stajz/contracts";
import type { IdentityProviderPort, IdentityRepository } from "@stajz/identity";
import Fastify, { LogController } from "fastify";
import type { FastifyError } from "fastify";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Type } from "@sinclair/typebox";
import type { ApiConfig } from "./config.js";
import { HttpFailure } from "./http/failure.js";
import { createRouteContext, verifyRequestOrigin } from "./http/route-context.js";
import type { RouteModule } from "./http/route-context.js";
import { IdentityFailure, SessionService } from "@stajz/identity";

const LOGIN_CSRF_COOKIE_NAME = "stajz_login_csrf";

export { HttpFailure };

export type ApiDependencies = {
  config: ApiConfig;
  identityProvider: IdentityProviderPort;
  identityRepository: IdentityRepository;
  logStream?: NodeJS.WritableStream;
  now?: () => Date;
  routeModules?: readonly RouteModule[];
  onRouteRegistered?: (route: { method: string | readonly string[]; url: string }) => void;
};

const loginBodySchema = Type.Object({
  accountHandle: Type.String({ minLength: 1, maxLength: 100, pattern: "^[a-z0-9-]+$" }),
}, { additionalProperties: false });

export function buildApiApp(dependencies: ApiDependencies) {
  const { config } = dependencies;
  const sessionService = new SessionService({
    identityProvider: dependencies.identityProvider,
    repository: dependencies.identityRepository,
    demoScenariosEnabled: config.demoScenariosEnabled,
    ttlSeconds: config.sessionTtlSeconds,
  });

  const app = Fastify({
    logger: {
      level: config.logLevel,
      ...(dependencies.logStream === undefined ? {} : { stream: dependencies.logStream }),
      redact: ["req.headers", "headers", "body", "password", "token", "cookie", "authorization"],
    },
    logController: new LogController({ disableRequestLogging: true }),
    ajv: { customOptions: { removeAdditional: false } },
    genReqId: () => randomUUID(),
  });
  if (dependencies.onRouteRegistered) app.addHook("onRoute", dependencies.onRouteRegistered);

  void app.register(cookie);
  void app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 10, parts: 12 } });

  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-request-id", request.id);
  });

  app.addHook("onResponse", async (request, reply) => {
    request.log.info({
      requestId: request.id,
      method: request.method,
      route: request.routeOptions.url ?? "unmatched",
      statusCode: reply.statusCode,
    }, "http_response");
  });

  app.addHook("preValidation", async (request) => {
    if (
      containsNullByte(request.body) ||
      containsNullByte(request.query) ||
      containsNullByte(request.params)
    ) {
      throw new HttpFailure(
        400,
        { code: "invalid_input", message: "İstek alanları geçersiz.", retryable: false },
        "INVALID_INPUT",
      );
    }
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof HttpFailure || error instanceof IdentityFailure) {
      const code = error instanceof HttpFailure && error.publicCode !== undefined
        ? error.publicCode
        : error.internalError.code.toUpperCase();
      const response = {
        error: {
          code,
          message: error.internalError.message,
          requestId: request.id,
          retryable: error.internalError.retryable,
        },
      };
      reply.code(error.statusCode).type("application/json").send(response);
      return;
    }

    if (error.validation !== undefined) {
      reply.code(400).type("application/json").send({
        error: {
          code: "INVALID_INPUT",
          message: "İstek alanları geçersiz.",
          requestId: request.id,
          retryable: false,
          details: error.validation.map((issue) => ({
            ...(issue.instancePath.length > 0 ? { field: issue.instancePath.slice(1).replaceAll("/", ".") } : {}),
            reason: issue.keyword,
          })),
        },
      });
      return;
    }

    if (error.statusCode === 400) {
      reply.code(400).type("application/json").send({
        error: {
          code: "INVALID_INPUT",
          message: "İstek biçimi geçersiz.",
          requestId: request.id,
          retryable: false,
        },
      });
      return;
    }

    const statusCode = error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500
      ? error.statusCode
      : 500;
    const internalError: InternalError = statusCode === 404
      ? { code: "not_found", message: "İstenen kaynak bulunamadı.", retryable: false }
      : statusCode === 413
        ? { code: "file_too_large", message: "İstek izin verilen boyutu aşıyor.", retryable: false }
        : statusCode === 415
          ? { code: "unsupported_file", message: "İstek biçimi desteklenmiyor.", retryable: false }
          : { code: "internal_error", message: "İşlem tamamlanamadı.", retryable: statusCode >= 500 };
    if (statusCode >= 500) request.log.error({ requestId: request.id, route: request.routeOptions.url ?? "unmatched" }, "request_failed");
    reply.code(statusCode).type("application/json").send({
      error: {
        code: internalError.code.toUpperCase(),
        message: internalError.message,
        requestId: request.id,
        retryable: internalError.retryable,
      },
    });
  });

  app.setNotFoundHandler((request, reply) => {
    reply.code(404).type("application/json").send({
      error: {
        code: "NOT_FOUND",
        message: "İstenen kaynak bulunamadı.",
        requestId: request.id,
        retryable: false,
      },
    });
  });

  app.get("/api/v1/auth/scenario-accounts", {
    schema: { response: { 200: ScenarioAccountListSchema, 404: ApiErrorResponseSchema } },
  }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    if (!config.demoScenariosEnabled) {
      throw new HttpFailure(404, { code: "not_found", message: "Kaynak bulunamadı.", retryable: false });
    }
    return { items: await sessionService.listScenarioAccounts() };
  });

  app.get("/api/v1/auth/csrf", {
    schema: { response: { 200: CsrfTokenResponseSchema } },
  }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    const csrfToken = randomBytes(32).toString("base64url");
    reply.setCookie(LOGIN_CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: true,
      secure: config.sessionCookieSecure,
      sameSite: "strict",
      path: "/",
      maxAge: 300,
    });
    return { csrfToken };
  });

  app.post<{ Body: { accountHandle: string } }>("/api/v1/auth/login", {
    schema: { body: loginBodySchema, response: { 200: SessionResponseSchema, 400: ApiErrorResponseSchema, 401: ApiErrorResponseSchema, 403: ApiErrorResponseSchema } },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    verifyRequestOrigin(request.headers.origin, request.headers["sec-fetch-site"], config.appOrigin);
    const csrfHeader = request.headers["x-csrf-token"];
    verifyAnonymousCsrf(request.cookies[LOGIN_CSRF_COOKIE_NAME], Array.isArray(csrfHeader) ? csrfHeader[0] : csrfHeader);
    const started = await sessionService.startScenarioSession(request.body.accountHandle, request.id, currentTime(dependencies));
    reply.clearCookie(LOGIN_CSRF_COOKIE_NAME, {
      httpOnly: true,
      secure: config.sessionCookieSecure,
      sameSite: "strict",
      path: "/",
    });
    reply.setCookie(config.sessionCookieName, started.cookieToken, {
      httpOnly: true,
      secure: config.sessionCookieSecure,
      sameSite: "lax",
      path: "/",
      maxAge: config.sessionTtlSeconds,
      expires: started.session.expiresAt,
    });
    return { user: started.session.user, csrfToken: started.session.csrfToken };
  });

  app.get("/api/v1/auth/session", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const session = await sessionService.authenticate(request.cookies[config.sessionCookieName], currentTime(dependencies));
      return { session: { user: session.user, csrfToken: session.csrfToken } };
    } catch (error) {
      if (error instanceof IdentityFailure && error.statusCode === 401) return { session: null };
      throw error;
    }
  });

  app.get("/api/v1/auth/me", {
    schema: { response: { 200: SessionResponseSchema, 401: ApiErrorResponseSchema } },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const session = await sessionService.authenticate(request.cookies[config.sessionCookieName], currentTime(dependencies));
    return { user: session.user, csrfToken: session.csrfToken };
  });

  app.post("/api/v1/auth/logout", {
    schema: { response: { 204: Type.Null(), 401: ApiErrorResponseSchema, 403: ApiErrorResponseSchema } },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    verifyRequestOrigin(request.headers.origin, request.headers["sec-fetch-site"], config.appOrigin);
    const session = await sessionService.authenticate(request.cookies[config.sessionCookieName], currentTime(dependencies));
    const csrfHeader = request.headers["x-csrf-token"];
    sessionService.verifyCsrf(session, Array.isArray(csrfHeader) ? csrfHeader[0] : csrfHeader);
    await sessionService.revoke(session, request.id, currentTime(dependencies));
    reply.clearCookie(config.sessionCookieName, {
      httpOnly: true,
      secure: config.sessionCookieSecure,
      sameSite: "lax",
      path: "/",
    });
    return reply.code(204).send();
  });

  const routeContext = createRouteContext(config, sessionService, () => currentTime(dependencies));
  for (const registerRoutes of dependencies.routeModules ?? []) {
    void app.register(async (scope) => { registerRoutes(scope, routeContext); });
  }

  return app;
}

function verifyAnonymousCsrf(cookieToken: string | undefined, headerToken: string | undefined): void {
  if (cookieToken === undefined || headerToken === undefined || !/^[A-Za-z0-9_-]{43}$/.test(cookieToken) || !/^[A-Za-z0-9_-]{43}$/.test(headerToken)) {
    throw new HttpFailure(403, { code: "csrf_failed", message: "İstek güvenlik doğrulamasından geçmedi.", retryable: false });
  }
  const cookieBytes = Buffer.from(cookieToken, "utf8");
  const headerBytes = Buffer.from(headerToken, "utf8");
  if (cookieBytes.length !== headerBytes.length || !timingSafeEqual(cookieBytes, headerBytes)) {
    throw new HttpFailure(403, { code: "csrf_failed", message: "İstek güvenlik doğrulamasından geçmedi.", retryable: false });
  }
}

function containsNullByte(value: unknown): boolean {
  if (typeof value === "string") return value.includes("\u0000");
  if (Buffer.isBuffer(value)) return value.includes(0);
  if (Array.isArray(value)) return value.some(containsNullByte);
  if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      if (key.includes("\u0000") || containsNullByte(nested)) return true;
    }
  }
  return false;
}

function currentTime(dependencies: ApiDependencies): Date {
  return dependencies.now?.() ?? new Date();
}
