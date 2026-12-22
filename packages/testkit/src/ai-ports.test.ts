import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { AiPortError, CapabilityDeclarationSchema, supportsTask, TaskProfileSchema } from "@stajz/ai-core";
import { createMockAiPorts, makeTaskProfile, portContractCases } from "./index.js";

describe("AI port mock contract", () => {
  for (const portCase of portContractCases) {
    describe(portCase.name, () => {
      for (const behavior of ["success", "uncertain", "timeout", "technical_error"] as const) {
        it(`keeps the ${behavior} outcome distinct`, async () => {
          const ports = createMockAiPorts(behavior);
          const profile = makeTaskProfile(portCase.taskType);
          expect(supportsTask(profile, ports[portCase.portKey].capabilities)).toBe(true);
          if (behavior === "timeout" || behavior === "technical_error") {
            const expectedCode = behavior === "timeout" ? "timeout" : "unavailable";
            await expect(portCase.invoke(ports, profile)).rejects.toMatchObject({
              error: { code: expectedCode },
            });
            await expect(portCase.invoke(ports, profile)).rejects.toBeInstanceOf(AiPortError);
            return;
          }
          const result = await portCase.invoke(ports, profile);
          const status = portCase.outcomeStatus(result);
          if (behavior === "success" && portCase.name === "OcrPort") expect(status).toBe("pass");
          else expect(status).toBe(behavior === "success" ? "pass" : "uncertain");
        });
      }
    });
  }

  it("declares data class and task profile without provider identity", () => {
    const profile = makeTaskProfile("structured_extraction", "personal");
    expect(profile).toMatchObject({ taskType: "structured_extraction", dataClass: "personal", allowExternalProcessing: false });
    expect(profile).toMatchObject({ providerId: "mock", modelId: "mock-model", endpointProfileId: "mock-endpoint", version: "1" });
    expect(Value.Check(TaskProfileSchema, profile)).toBe(true);
    expect(Value.Check(CapabilityDeclarationSchema, createMockAiPorts().chat.capabilities)).toBe(true);
    expect("provider" in profile).toBe(false);
    expect("model" in profile).toBe(false);
  });

  it("uses AiPortError as the sole technical failure path", async () => {
    await expect(portContractCases[0]!.invoke(createMockAiPorts("technical_error"), makeTaskProfile("chat"))).rejects.toBeInstanceOf(AiPortError);
  });
});
