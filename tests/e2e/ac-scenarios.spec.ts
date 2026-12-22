import { test } from "@playwright/test";
import { ACCEPTANCE_SCENARIOS, formatScenarioSkipTitle } from "../scenarios/ac-scenarios.js";

const e2eScenarios = ACCEPTANCE_SCENARIOS.filter((entry) => entry.hasE2e);

test.describe("StajZ E2E acceptance scenarios (skipped until UI/API phases land)", () => {
  for (const scenario of e2eScenarios) {
    test.skip(formatScenarioSkipTitle(scenario), async () => {
      throw new Error(`Placeholder skipped until activated by: ${scenario.activationPhases.join(", ")}`);
    });
  }
});
