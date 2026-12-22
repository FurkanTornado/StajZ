import { describe, it } from "vitest";
import { ACCEPTANCE_SCENARIOS, formatScenarioSkipTitle } from "../scenarios/ac-scenarios.js";

const integrationScenarios = ACCEPTANCE_SCENARIOS.filter((entry) => entry.layer === "integration");

describe("integration acceptance scenarios (skipped until target phases land)", () => {
  for (const scenario of integrationScenarios) {
    it.skip(formatScenarioSkipTitle(scenario), () => {
      throw new Error(`Placeholder skipped until activated by: ${scenario.activationPhases.join(", ")}`);
    });
  }
});
