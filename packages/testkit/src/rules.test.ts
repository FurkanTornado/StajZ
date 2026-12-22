import { describe, expect, it } from "vitest";
import { isFinding } from "@stajz/contracts";
import { evaluateRule } from "@stajz/rules";
import { baseValues, makeRuleContext, ruleFixtures } from "./fixtures/rule-fixtures.js";

describe("EK-1 K rule fixtures", () => {
  const runnable = ruleFixtures.filter((fixture) => fixture.skipReason === undefined);
  const skipped = ruleFixtures.filter((fixture) => fixture.skipReason !== undefined);

  it(`runs ${runnable.length} fixtures and marks ${skipped.length} open-decision fixtures skipped`, () => {
    expect(runnable.length).toBeGreaterThan(0);
    expect(skipped.map((fixture) => fixture.id)).toEqual(["FX-EK1-21-A01", "FX-EK1-21-A02"]);
  });

  for (const fixture of runnable) {
    it(`${fixture.id} / ${fixture.ruleId} → ${fixture.expected}`, () => {
      const input = { values: { ...baseValues, ...fixture.overrides } };
      const finding = evaluateRule(fixture.ruleId, input, makeRuleContext(fixture));
      expect(isFinding(finding)).toBe(true);
      expect(finding.status).toBe(fixture.expected);
      expect(evaluateRule(fixture.ruleId, input, makeRuleContext(fixture))).toEqual(finding);
    });
  }

  for (const fixture of skipped) {
    it.skip(`${fixture.id} / ${fixture.ruleId} skipped: ${fixture.skipReason}`, () => {
      throw new Error("Open-decision fixture must remain skipped until policy is decided.");
    });
  }

  it("returns the same result twice for the same data and profile versions", () => {
    const fixture = ruleFixtures.find((candidate) => candidate.id === "FX-EK1-26-G01");
    expect(fixture).toBeDefined();
    const input = { values: { ...baseValues, ...fixture?.overrides } };
    const context = makeRuleContext(fixture!);
    expect(evaluateRule("EK1-26", input, context)).toEqual(evaluateRule("EK1-26", input, context));
  });
});

describe("system uncertainty fixture behavior", () => {
  it("keeps unreadable OCR fields uncertain instead of guessing", () => {
    const finding = evaluateRule("EK1-07", {
      values: { ...baseValues, uncertainFields: ["companyPhone"] },
    }, makeRuleContext({ id: "FX-SYS-01", ruleId: "EK1-07", expected: "uncertain" }));
    expect(finding.status).toBe("uncertain");
  });

  it("keeps conflicting date reads uncertain", () => {
    const finding = evaluateRule("EK1-12", {
      values: { ...baseValues, uncertainFields: ["internshipEnd"] },
    }, makeRuleContext({ id: "FX-SYS-02", ruleId: "EK1-12", expected: "uncertain" }));
    expect(finding.status).toBe("uncertain");
  });

  it("keeps a dependent calendar rule uncertain when a date read conflicts", () => {
    const finding = evaluateRule("EK1-26", {
      values: { ...baseValues, uncertainFields: ["internshipEnd"] },
    }, makeRuleContext({ id: "FX-SYS-02", ruleId: "EK1-26", expected: "uncertain" }));
    expect(finding.status).toBe("uncertain");
  });

  it("leaves unresolved profile choices as explicit parameters", () => {
    const fixture = makeRuleContext({ id: "FX-SYS-02", ruleId: "EK1-26", expected: "uncertain" });
    const invalidDependency = { values: { ...baseValues, internshipEnd: "31.09.2026" } };
    const notApplicableContext = {
      ...fixture,
      profile: { ...fixture.profile, dependentRuleInputStatus: "not_applicable" as const },
    };
    expect(evaluateRule("EK1-26", invalidDependency, notApplicableContext).status).toBe("not_applicable");

    const lowercaseInput = { values: { ...baseValues, saturdayWork: "e" } };
    expect(evaluateRule("EK1-13", lowercaseInput, fixture).status).toBe("uncertain");
    expect(evaluateRule("EK1-13", lowercaseInput, {
      ...fixture,
      profile: { ...fixture.profile, allowLowercaseYesNo: true },
    }).status).toBe("pass");
    expect(evaluateRule("EK1-13", lowercaseInput, {
      ...fixture,
      profile: { ...fixture.profile, allowLowercaseYesNo: false },
    }).status).toBe("issue");
  });
});
