import { documentAnalysisExecution, readAppAiConfig } from "@stajz/adapter-ai";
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
  const configuredExecution = documentAnalysisExecution(config, profileVersion);

  return { mode: config.mode, verificationAi, configuredExecution };
}
