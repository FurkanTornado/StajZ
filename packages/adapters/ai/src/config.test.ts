import { describe, expect, it } from "vitest";
import { createAppChatProviderFromEnv, readAppAiConfig } from "./config.js";

describe("application AI mode configuration", () => {
  it("defaults to disabled and uses the same explicit mode rule for the app provider", () => {
    expect(readAppAiConfig({}).mode).toBe("disabled");
    const provider = createAppChatProviderFromEnv({});
    expect(provider.mode).toBe("disabled");
    expect(provider.chatPort).toBeUndefined();
    expect(provider.taskProfile.allowExternalProcessing).toBe(false);
  });

  it("enables only the labelled deterministic mock when mock mode is selected", () => {
    const provider = createAppChatProviderFromEnv({ AI_PROVIDER_MODE: "mock" });
    expect(provider.mode).toBe("mock");
    expect(provider.chatPort).toBeDefined();
    expect(provider.taskProfile.providerId).toBe("stajz-mock");
    expect(provider.taskProfile.allowExternalProcessing).toBe(false);
  });

  it("rejects unsupported provider modes rather than silently selecting a provider", () => {
    expect(() => readAppAiConfig({ AI_PROVIDER_MODE: "hosted" })).toThrow("AI_PROVIDER_MODE");
  });
});
