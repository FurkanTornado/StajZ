import type { ChatCompletionPort, TaskProfile } from "@stajz/ai-core";
import type { AiExecution } from "@stajz/contracts";
import { MockGroundedChatAdapter } from "./mock-provider.js";

export type AppAiProviderMode = "disabled" | "mock";

export type AppAiConfig = {
  readonly mode: AppAiProviderMode;
  readonly modelId: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
};

const DEFAULT_MOCK_MODEL_ID = "stajz-mock-grounded-v1";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RETRIES = 2;

function positiveInt(env: NodeJS.ProcessEnv, key: string, fallback: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw new Error(`${key} 1 ile ${max} arasında tam sayı olmalıdır.`);
  }
  return parsed;
}

function nonNegativeInt(env: NodeJS.ProcessEnv, key: string, fallback: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > max) {
    throw new Error(`${key} 0 ile ${max} arasında tam sayı olmalıdır.`);
  }
  return parsed;
}

/**
 * Reads explicit application AI provider configuration.
 * Defaults to "disabled". Only "disabled" or "mock" are accepted in application runtime;
 * OpenAI-compatible HTTP adapters are never attached automatically.
 */
export function readAppAiConfig(environment: NodeJS.ProcessEnv = process.env): AppAiConfig {
  const rawMode = environment.AI_PROVIDER_MODE?.trim().toLowerCase();
  const mode: AppAiProviderMode =
    rawMode === undefined || rawMode.length === 0
      ? "disabled"
      : rawMode === "disabled" || rawMode === "mock"
        ? rawMode
        : (() => {
            throw new Error(
              `AI_PROVIDER_MODE yalnızca "disabled" veya "mock" olabilir (alınan: "${rawMode}").`,
            );
          })();

  const rawModelId = environment.AI_CHAT_MODEL_ID?.trim();
  const modelId = rawModelId !== undefined && rawModelId.length > 0 ? rawModelId : DEFAULT_MOCK_MODEL_ID;

  return {
    mode,
    modelId,
    timeoutMs: positiveInt(environment, "AI_CHAT_TIMEOUT_MS", DEFAULT_TIMEOUT_MS, 300_000),
    maxRetries: nonNegativeInt(environment, "AI_CHAT_MAX_RETRIES", DEFAULT_MAX_RETRIES, 5),
  };
}

/** Execution label for document analysis; queued runs and the worker must report the same mode. */
export function documentAnalysisExecution(config: AppAiConfig, profileVersion: string): AiExecution {
  const profile = { taskProfileId: "document-analysis", taskProfileVersion: profileVersion };
  return config.mode === "disabled"
    ? { mode: "disabled", isMock: false, providerId: null, modelId: null, modelVersion: null, ...profile }
    : { mode: "mock", isMock: true, providerId: "stajz-mock", modelId: config.modelId, modelVersion: "mock-1.0", ...profile };
}

export type AppChatProviderBundle = {
  readonly mode: AppAiProviderMode;
  readonly chatPort: ChatCompletionPort | undefined;
  readonly taskProfile: TaskProfile;
};

export function createAppChatProviderFromEnv(
  environment: NodeJS.ProcessEnv = process.env,
): AppChatProviderBundle {
  const config = readAppAiConfig(environment);

  if (config.mode === "disabled") {
    return {
      mode: "disabled",
      chatPort: undefined,
      taskProfile: {
        id: "chat-grounded-v1",
        version: "1",
        taskType: "chat",
        providerId: "unconfigured",
        modelId: "unconfigured",
        endpointProfileId: "disabled",
        dataClass: "internal",
        requiredCapability: "chat",
        timeoutMs: config.timeoutMs,
        maxInputTokens: 4_096,
        maxOutputTokens: 1_024,
        allowExternalProcessing: false,
      },
    };
  }

  return {
    mode: "mock",
    chatPort: new MockGroundedChatAdapter({
      providerId: "stajz-mock",
      modelId: config.modelId,
      modelVersion: "mock-1.0",
      maxRetries: config.maxRetries,
    }),
    taskProfile: {
      id: "chat-grounded-v1",
      version: "1",
      taskType: "chat",
      providerId: "stajz-mock",
      modelId: config.modelId,
      endpointProfileId: "mock-local",
      dataClass: "internal",
      requiredCapability: "chat",
      timeoutMs: config.timeoutMs,
      maxInputTokens: 4_096,
      maxOutputTokens: 1_024,
      allowExternalProcessing: false,
    },
  };
}
