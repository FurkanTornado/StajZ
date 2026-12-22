import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { InternalError, Role } from "@stajz/contracts";
import type { IdentityProviderPort, IdentityRepository } from "./ports.js";
import type { AuthenticatedSession, IdentityPrincipal } from "./types.js";
import { toActorContext, toScenarioAccount, toSessionUser } from "./types.js";

export class IdentityFailure extends Error {
  constructor(
    readonly statusCode: 401 | 403,
    readonly internalError: InternalError,
  ) {
    super(internalError.message);
    this.name = "IdentityFailure";
  }
}

const unauthenticated = (): IdentityFailure => new IdentityFailure(401, {
  code: "unauthenticated",
  message: "Oturum doğrulanamadı. Yeniden giriş yapın.",
  retryable: false,
});

const csrfFailure = (): IdentityFailure => new IdentityFailure(403, {
  code: "csrf_failed",
  message: "İstek güvenlik doğrulamasından geçmedi.",
  retryable: false,
});

export type SessionServiceOptions = {
  identityProvider: IdentityProviderPort;
  repository: IdentityRepository;
  demoScenariosEnabled: boolean;
  ttlSeconds: number;
};

export class SessionService {
  constructor(private readonly options: SessionServiceOptions) {}

  async listScenarioAccounts(): Promise<ReturnType<typeof toScenarioAccount>[]> {
    if (!this.options.demoScenariosEnabled) throw new IdentityFailure(401, {
      code: "unauthenticated",
      message: "Senaryo girişi kullanılamıyor.",
      retryable: false,
    });
    const identities = await this.options.identityProvider.listScenarioAccounts();
    return identities.map(toScenarioAccount);
  }

  async startScenarioSession(accountHandle: string, requestId: string, now = new Date()): Promise<{
    cookieToken: string;
    session: AuthenticatedSession;
  }> {
    if (!this.options.demoScenariosEnabled) throw unauthenticated();
    const identity = await this.options.identityProvider.authenticateScenarioAccount(accountHandle);
    if (identity === null || !identity.active || !identity.isSynthetic) throw unauthenticated();

    const cookieToken = randomBytes(32).toString("base64url");
    const csrfToken = this.deriveCsrfToken(cookieToken);
    const expiresAt = new Date(now.getTime() + this.options.ttlSeconds * 1000);
    const actorRole = this.auditRole(identity);
    const id = randomUUID();
    await this.options.repository.createSession({
      id,
      userId: identity.id,
      tokenHash: this.sha256(cookieToken),
      csrfTokenHash: this.sha256(csrfToken),
      expiresAt,
      requestId,
      actorRole,
    });

    return {
      cookieToken,
      session: {
        id,
        user: toSessionUser(identity),
        actor: toActorContext(identity),
        csrfToken,
        expiresAt,
      },
    };
  }

  async authenticate(cookieToken: string | undefined, now = new Date()): Promise<AuthenticatedSession> {
    if (cookieToken === undefined || !/^[A-Za-z0-9_-]{43}$/.test(cookieToken)) throw unauthenticated();
    const stored = await this.options.repository.findSessionByTokenHash(this.sha256(cookieToken));
    if (stored === null || stored.revokedAt !== null || stored.expiresAt.getTime() <= now.getTime() || !stored.user.active) throw unauthenticated();

    const csrfToken = this.deriveCsrfToken(cookieToken);
    if (!this.constantTimeStringEqual(this.sha256(csrfToken), stored.csrfTokenHash)) throw unauthenticated();
    return {
      id: stored.id,
      user: toSessionUser(stored.user),
      actor: toActorContext(stored.user),
      csrfToken,
      expiresAt: stored.expiresAt,
    };
  }

  verifyCsrf(session: AuthenticatedSession, suppliedToken: string | undefined): void {
    if (suppliedToken === undefined || !this.constantTimeStringEqual(this.sha256(suppliedToken), this.sha256(session.csrfToken))) {
      throw csrfFailure();
    }
  }

  async revoke(session: AuthenticatedSession, requestId: string, now = new Date()): Promise<void> {
    const actorRole = session.user.roles[0];
    if (actorRole === undefined) throw unauthenticated();
    await this.options.repository.revokeSession({
      sessionId: session.id,
      actorUserId: session.user.id,
      actorRole,
      requestId,
      revokedAt: now,
    });
  }

  private auditRole(identity: IdentityPrincipal): Role {
    const role = identity.assignments[0]?.role;
    if (role === undefined) throw unauthenticated();
    return role;
  }

  private deriveCsrfToken(cookieToken: string): string {
    return createHmac("sha256", cookieToken).update("stajz-csrf-v1").digest("base64url");
  }

  private sha256(value: string): string {
    return createHash("sha256").update(value, "utf8").digest("hex");
  }

  private constantTimeStringEqual(left: string, right: string): boolean {
    const leftBytes = Buffer.from(left, "utf8");
    const rightBytes = Buffer.from(right, "utf8");
    if (leftBytes.length !== rightBytes.length) return false;
    return timingSafeEqual(leftBytes, rightBytes);
  }
}
