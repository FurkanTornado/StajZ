import type { Role } from "@stajz/contracts";
import type { IdentityPrincipal, ScenarioIdentity, StoredSession } from "./types.js";

export type SessionInsert = {
  id: string;
  userId: string;
  tokenHash: string;
  csrfTokenHash: string;
  expiresAt: Date;
  requestId: string;
  actorRole: Role;
};

export type SessionRevocation = {
  sessionId: string;
  actorUserId: string;
  actorRole: Role;
  requestId: string;
  revokedAt: Date;
};

export interface IdentityRepository {
  listScenarioIdentities(): Promise<ScenarioIdentity[]>;
  findScenarioIdentity(accountHandle: string): Promise<IdentityPrincipal | null>;
  createSession(input: SessionInsert): Promise<void>;
  findSessionByTokenHash(tokenHash: string): Promise<StoredSession | null>;
  revokeSession(input: SessionRevocation): Promise<void>;
}

export interface IdentityProviderPort {
  listScenarioAccounts(): Promise<ScenarioIdentity[]>;
  authenticateScenarioAccount(accountHandle: string): Promise<IdentityPrincipal | null>;
}

export class ScenarioIdentityProvider implements IdentityProviderPort {
  constructor(private readonly repository: IdentityRepository) {}

  listScenarioAccounts(): Promise<ScenarioIdentity[]> {
    return this.repository.listScenarioIdentities();
  }

  authenticateScenarioAccount(accountHandle: string): Promise<IdentityPrincipal | null> {
    return this.repository.findScenarioIdentity(accountHandle);
  }
}
