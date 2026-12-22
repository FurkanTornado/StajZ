import { describe, it } from "vitest";
import { ACCEPTANCE_SCENARIOS, formatScenarioSkipTitle } from "../scenarios/ac-scenarios.js";

const securityScenarios = ACCEPTANCE_SCENARIOS.filter((entry) => entry.layer === "security");

describe("security acceptance scenarios (skipped until target phases land)", () => {
  for (const scenario of securityScenarios) {
    it.skip(formatScenarioSkipTitle(scenario), () => {
      throw new Error(`Placeholder skipped until activated by: ${scenario.activationPhases.join(", ")}`);
    });
  }
});
