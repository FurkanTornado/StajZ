import { describe, expect, it } from "vitest";
import { isFinding } from "@stajz/contracts";
import { evaluateRule, K_RULE_IDS } from "@stajz/rules";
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

  it("[AC-03-S1] returns the same result twice for the same data and profile versions", () => {
    const workdayFixture = ruleFixtures.find((candidate) => candidate.id === "FX-EK1-26-G01");
    const leadTimeFixture = ruleFixtures.find((candidate) => candidate.id === "FX-EK1-21-G01");
    expect(workdayFixture).toBeDefined();
    expect(leadTimeFixture).toBeDefined();
    const workdayInput = { values: { ...baseValues, ...workdayFixture?.overrides } };
    const leadTimeInput = { values: { ...baseValues, ...leadTimeFixture?.overrides } };
    const context = makeRuleContext(workdayFixture!);
    expect(context.profile).toMatchObject({ requiredInternshipWorkdays: 20, submissionLeadTimeDays: 20 });
    expect(evaluateRule("EK1-26", workdayInput, context)).toEqual(evaluateRule("EK1-26", workdayInput, context));
    expect(evaluateRule("EK1-21", leadTimeInput, makeRuleContext(leadTimeFixture!)))
      .toEqual(evaluateRule("EK1-21", leadTimeInput, makeRuleContext(leadTimeFixture!)));
    expect(K_RULE_IDS).toContain("EK1-26");
    expect(K_RULE_IDS).toContain("EK1-21");
    expect(K_RULE_IDS).not.toContain("EK1-23");
    expect(K_RULE_IDS).not.toContain("EK1-24");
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

describe("second rule correction regressions and source examples", () => {
  const context = makeRuleContext({ id: "regression", ruleId: "EK1-03", expected: "pass" });
  it("accepts a valid foreign identity with adjacent nationality and rejects an empty suffix", () => {
    expect(evaluateRule("EK1-03", { values: { ...baseValues, nationalId: "99000000042 / Suriye", nationality: "" } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-03", { values: { ...baseValues, nationalId: "99000000042 / .", nationality: "" } }, context).status).toBe("issue");
  });
  it("accepts the written 20-workday phrase and propagates uncertainty in that field", () => {
    expect(evaluateRule("EK1-26", { values: { ...baseValues, declaredInternshipDays: "Yaz stajı, 20 iş günü" } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-26", { values: { ...baseValues, uncertainFields: ["declaredInternshipDays"] } }, context).status).toBe("uncertain");
  });
  it("normalizes decomposed Unicode before removing titles", () => {
    const name = "Doç. Dr. Çağrı Işık";
    expect(evaluateRule("EK1-15", { values: { ...baseValues, authorityName: name } }, context).status).toBe("pass");
  });
  it("reads system upload dates only as ISO dates/timestamps and uses the evaluation day when absent", () => {
    for (const uploadedAt of ["2026-07-09", "2026-07-09T10:15:00.000Z", undefined]) {
      const { uploadedAt: _baseUpload, ...withoutUpload } = baseValues;
      const values = uploadedAt === undefined ? withoutUpload : { ...baseValues, uploadedAt };
      expect(evaluateRule("EK1-21", { values }, context).status).toBe("pass");
    }
    expect(evaluateRule("EK1-21", { values: { ...baseValues, uploadedAt: "bad-system-date" } }, context).status).toBe("uncertain");
    expect(evaluateRule("EK1-12", { values: { ...baseValues, internshipStart: "2026-08-17" } }, context).status).toBe("issue");
  });
  it("ignores uncertainty in alternatives that cannot change the result", () => {
    expect(evaluateRule("EK1-07", { values: { ...baseValues, companyPhone: "0200 000 00 00", uncertainFields: ["companyStampPhone"] } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-03", { values: { ...baseValues, nationalId: "10000000146", uncertainFields: ["nationality"] } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-18", { values: { ...baseValues, authorityPhone: "0500 000 00 01", uncertainFields: ["companyPhone"] } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-18", { values: { ...baseValues, authorityPhone: "10116", companyPhone: "", companyStampPhone: "", uncertainFields: ["companyPhone"] } }, context).status).toBe("uncertain");
    expect(evaluateRule("EK1-05", { values: { ...baseValues, companyName: "Örnek Şirket", uncertainFields: ["companyStampName"] } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-06", { values: { ...baseValues, activityArea: "Yazılım", uncertainFields: ["companyStampActivityArea"] } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-08", { values: { ...baseValues, companyEmail: "firma@example.test", uncertainFields: ["companyStampEmail"] } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-15", { values: { ...baseValues, authorityName: "Örnek Yetkili", uncertainFields: ["authorityStampName"] } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-16", { values: { ...baseValues, authorityTitle: "Müdür", uncertainFields: ["authorityStampTitle"] } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-17", { values: { ...baseValues, authorityEmail: "yetkili@example.test", uncertainFields: ["authorityStampEmail"] } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-18", { values: { ...baseValues, authorityPhone: "0500 000 00 01", uncertainFields: ["authorityStampPhone"] } }, context).status).toBe("pass");
  });
  it("covers representative source correct/incorrect examples", () => {
    expect(evaluateRule("EK1-01", { values: { ...baseValues, studentNumber: "202313709045" } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-01", { values: { ...baseValues, studentNumber: "201213709045" } }, context).status).toBe("issue");
    expect(evaluateRule("EK1-07", { values: { ...baseValues, companyPhone: "0850 222 07 24 / 612 1400" } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-07", { values: { ...baseValues, companyPhone: "612 1400" } }, context).status).toBe("issue");
    for (const phone of ["0850 222 07 24", "+90 216 234 3410", "444 1 234"]) {
      expect(evaluateRule("EK1-07", { values: { ...baseValues, companyPhone: phone } }, context).status).toBe("pass");
    }
    expect(evaluateRule("EK1-18", { values: { ...baseValues, authorityPhone: "10116", companyPhone: "0200 000 00 00" } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-18", { values: { ...baseValues, authorityPhone: "10116", companyPhone: "", companyStampPhone: "" } }, context).status).toBe("issue");
    expect(evaluateRule("EK1-26", { values: { ...baseValues, internshipStart: "03.08.2026", internshipEnd: "28.08.2026", declaredInternshipDays: "Yaz stajı, 20 gün" } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-26", { values: { ...baseValues, internshipStart: "20.07.2026", internshipEnd: "21.08.2026", declaredInternshipDays: "Yaz stajı, 20 gün" } }, context).status).toBe("issue");
  });
  it("keeps spaced phone separators distinct from hyphens inside a phone number", () => {
    for (const companyPhone of ["0216 234 34 10 - 0216 234 34 11", "0216-234-34-10", "0216 234 34 - 10"]) {
      expect(evaluateRule("EK1-07", { values: { ...baseValues, companyPhone } }, context).status).toBe("pass");
    }
  });
});

describe("three review regressions", () => {
  const context = makeRuleContext({ id: "three-review-regressions", ruleId: "EK1-03", expected: "pass" });
  it("returns uncertain when a 99 identity depends on unreadable nationality", () => {
    expect(evaluateRule("EK1-03", { values: { ...baseValues, nationalId: "99000000042", nationality: "", uncertainFields: ["nationality"] } }, context).status).toBe("uncertain");
    expect(evaluateRule("EK1-03", { values: { ...baseValues, nationalId: "10000000146", nationality: "", uncertainFields: ["nationality"] } }, context).status).toBe("pass");
  });
  it("does not trust a phone value marked uncertain to validate an extension", () => {
    expect(evaluateRule("EK1-18", { values: { ...baseValues, authorityPhone: "10116", companyPhone: "0200 000 00 00", companyStampPhone: "", uncertainFields: ["companyPhone"] } }, context).status).toBe("uncertain");
    expect(evaluateRule("EK1-18", { values: { ...baseValues, authorityPhone: "10116", companyPhone: "", companyStampPhone: "0200 000 00 00", uncertainFields: ["companyPhone"] } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-18", { values: { ...baseValues, authorityPhone: "10116", companyPhone: "", companyStampPhone: "0200 000 00 00", uncertainFields: ["companyStampPhone"] } }, context).status).toBe("uncertain");
  });
  it("normalizes Unicode before checking name word length", () => {
    const name = "Ö Şen".normalize("NFD");
    expect(evaluateRule("EK1-02", { values: { ...baseValues, studentName: name } }, context).status).toBe("issue");
    expect(evaluateRule("EK1-15", { values: { ...baseValues, authorityName: name } }, context).status).toBe("issue");
  });
});
