import { readAppAiConfig } from "@stajz/adapter-ai";
import type { AiExecution } from "@stajz/contracts";
import {
  createMockAiTaskProfiles,
  createMockOcrPort,
  createMockStructuredExtractionPort,
  createMockVisionReviewPort,
} from "@stajz/documents";

export function createWorkerAiConfig(environment: NodeJS.ProcessEnv = process.env, profileVersion = "1") {
  const config = readAppAiConfig(environment);
  const profiles = createMockAiTaskProfiles(profileVersion);
  const verificationAi = config.mode === "disabled"
    ? { disabled: true, profiles }
    : {
        profiles,
        ocr: createMockOcrPort(),
        extraction: createMockStructuredExtractionPort(),
        vision: createMockVisionReviewPort(),
      };
  const configuredExecution: AiExecution = config.mode === "disabled"
    ? {
        mode: "disabled",
        isMock: false,
        providerId: null,
        modelId: null,
        modelVersion: null,
        taskProfileId: "document-analysis",
        taskProfileVersion: profileVersion,
      }
    : {
        mode: "mock",
        isMock: true,
        providerId: "stajz-mock",
        modelId: config.modelId,
        modelVersion: "mock-1.0",
        taskProfileId: "document-analysis",
        taskProfileVersion: profileVersion,
      };

  return { mode: config.mode, verificationAi, configuredExecution };
}
