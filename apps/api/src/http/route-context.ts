import type { AuthenticatedSession, SessionService } from "@stajz/identity";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ApiConfig } from "../config.js";
import { HttpFailure } from "./failure.js";

export type RouteContext = {
  /** Oturum yoksa 401 üretir. */
  authenticate(request: FastifyRequest): Promise<AuthenticatedSession>;
  /** Oturuma ek olarak istek kaynağını ve X-CSRF-Token başlığını doğrular. */
  authenticateMutation(request: FastifyRequest): Promise<AuthenticatedSession>;
  now(): Date;
};

export type RouteModule = (app: FastifyInstance, context: RouteContext) => void;

export function createRouteContext(config: ApiConfig, sessionService: SessionService, now: () => Date): RouteContext {
  const authenticate = (request: FastifyRequest) =>
    sessionService.authenticate(request.cookies[config.sessionCookieName], now());

  return {
    authenticate,
    async authenticateMutation(request) {
      verifyRequestOrigin(request.headers.origin, request.headers["sec-fetch-site"], config.appOrigin);
      const session = await authenticate(request);
      const csrfHeader = request.headers["x-csrf-token"];
      sessionService.verifyCsrf(session, Array.isArray(csrfHeader) ? csrfHeader[0] : csrfHeader);
      return session;
    },
    now,
  };
}

export function verifyRequestOrigin(origin: string | undefined, fetchSite: string | undefined, appOrigin: string): void {
  if (origin !== undefined && origin !== appOrigin) {
    throw new HttpFailure(403, { code: "forbidden", message: "İstek kaynağı doğrulanamadı.", retryable: false }, "CSRF_FAILED");
  }
  if (origin === undefined && fetchSite === "cross-site") {
    throw new HttpFailure(403, { code: "forbidden", message: "İstek kaynağı doğrulanamadı.", retryable: false }, "CSRF_FAILED");
  }
}
