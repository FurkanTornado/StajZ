import { MockGroundedChatAdapter } from "@stajz/adapter-ai";
import type { TaskProfile } from "@stajz/ai-core";
import { ScenarioIdentityProvider } from "@stajz/identity";
import { createDatabase, PostgresIdentityRepository } from "@stajz/postgres";
import { buildApiApp } from "../../app.js";
import type { ApiConfig } from "../../config.js";
import { createChatRoutes } from "../chat.js";

const databaseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl.length === 0) {
  throw new Error("TEST_DATABASE_URL is required");
}

const delayMs = Number(process.env.TEST_CHAT_DELAY_MS ?? "0");
const turnLockTtlMs = Number(process.env.TEST_TURN_LOCK_TTL_MS ?? "500");

const database = createDatabase(databaseUrl);
const identityRepo = new PostgresIdentityRepository(database.db);

const config: ApiConfig = {
  nodeEnv: "test",
  host: "127.0.0.1",
  port: 0,
  appOrigin: "http://127.0.0.1:5210",
  demoScenariosEnabled: true,
  sessionCookieName: "stajz_session",
  sessionCookieSecure: false,
  sessionTtlSeconds: 3_600,
  logLevel: "silent",
};

const profile: TaskProfile = {
  id: "chat-multiproc-v1",
  version: "1",
  taskType: "chat",
  providerId: "stajz-mock",
  modelId: "stajz-mock-grounded-v1",
  endpointProfileId: "mock-local",
  dataClass: "internal",
  requiredCapability: "chat",
  timeoutMs: 10_000,
  allowExternalProcessing: false,
};

const chatPort = new MockGroundedChatAdapter({
  onAttempt: async () => {
    if (delayMs > 0) {
      return { kind: "delay", delayMs };
    }
    return { kind: "default" };
  },
});

const app = buildApiApp({
  config,
  identityRepository: identityRepo,
  identityProvider: new ScenarioIdentityProvider(identityRepo),
  routeModules: [
    createChatRoutes(database, {
      chatPort,
      taskProfile: profile,
      turnLockTtlMs,
    }),
  ],
});

const address = await app.listen({ host: "127.0.0.1", port: 0 });
process.stdout.write(`READY ${address} ${process.pid}\n`);

process.once("SIGTERM", async () => {
  await app.close();
  await database.pool.end();
  process.exit(0);
});
