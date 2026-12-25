import { describe, expect, it } from "vitest";
import { verifyDocument } from "@stajz/documents";
import { buildSyntheticPdf } from "../../../packages/adapters/documents/src/test-helpers.js";
import { installNetworkGuard } from "../../../packages/testkit/src/mocks/network-guard.js";
import { makeRuleContext } from "../../../packages/testkit/src/fixtures/rule-fixtures.js";
import { createWorkerAiConfig } from "./ai-config.js";

describe("worker provider mode", () => {
  it("defaults to disabled and supplies no AI ports", () => {
    const config = createWorkerAiConfig({});
    expect(config.mode).toBe("disabled");
    expect(config.verificationAi).toMatchObject({ disabled: true });
    expect(config.verificationAi).not.toHaveProperty("ocr");
    expect(config.configuredExecution).toMatchObject({
      mode: "disabled",
      isMock: false,
      providerId: null,
      modelId: null,
      modelVersion: null,
    });
  });

  it("uses only the labelled mock ports when mock is explicit", () => {
    const config = createWorkerAiConfig({ AI_PROVIDER_MODE: "mock", AI_CHAT_MODEL_ID: "test-mock" });
    expect(config.mode).toBe("mock");
    expect(config.verificationAi).toHaveProperty("ocr");
    expect(config.configuredExecution).toMatchObject({
      mode: "mock",
      isMock: true,
      providerId: "stajz-mock",
      modelId: "test-mock",
      taskProfileVersion: "1",
    });
    expect(createWorkerAiConfig({}, "2").configuredExecution.taskProfileVersion).toBe("2");
  });

  it("[GR-020] makes no external network requests in mock or disabled analysis mode", async () => {
    const guard = installNetworkGuard();
    try {
      const bytes = buildSyntheticPdf({ pages: [[{ text: "student.email=ogrenci@example.test", x: 40, y: 700 }]] });
      const ruleContext = makeRuleContext({ id: "GR-020", ruleId: "EK1-21", expected: "pass" });
      for (const mode of ["mock", "disabled"] as const) {
        const workerConfig = createWorkerAiConfig({ AI_PROVIDER_MODE: mode });
        const result = await verifyDocument({
          bytes,
          document: { id: `gr020-${mode}`, type: "pdf", version: 1 },
          filename: "synthetic.pdf",
          declaredMimeType: "application/pdf",
          uploadedAt: "2026-07-09",
          ruleContext,
          ai: workerConfig.verificationAi,
        });
        expect(result.outcome).not.toBe("rejected");
      }
      expect(guard.getAttempts()).toEqual([]);
    } finally {
      guard.restore();
    }
  });
});
