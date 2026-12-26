import { describe, expect, it } from "vitest";
import { evaluateRule } from "../../../packages/modules/rules/src/index.js";
import { createWorkerRuleContext, REFERENCE_RULE_DEFAULTS } from "./rule-context.js";

const calendarRow = (year: number, start: string, end?: string, holidays: string[] = []) => ({
  parameterKey: `EK1-26:calendar:${year}`,
  value: JSON.stringify({ start, ...(end === undefined ? {} : { end }), holidays, halfDays: [] }),
  unit: "calendar_json",
});

const ek126 = (context: ReturnType<typeof createWorkerRuleContext>, start: string, end: string) => evaluateRule("EK1-26", {
  values: { internshipStart: start, internshipEnd: end, saturdayWork: "H", declaredInternshipDays: "20 gün" },
}, context);

describe("worker rule context", () => {
  it("uses rule-set profile values and published calendar records", () => {
    const context = createWorkerRuleContext({
      rule_set_version_id: "rule-set-v2",
      analysis_profile_version: 2,
      calendar_rules: [
        { parameterKey: "EK1-01:student_number_first_year", value: "2015", unit: "year" },
        { parameterKey: "EK1-01:student_number_code", value: "13709", unit: "code" },
        { parameterKey: "EK1-26", value: "20", unit: "business_day" },
        calendarRow(2023, "2023-07-08", "2023-10-01"),
        calendarRow(2024, "2024-06-15", "2024-09-08"),
        calendarRow(2025, "2025-06-21", "2025-09-21"),
        calendarRow(2027, "2027-07-03", "2027-10-01", ["2027-07-15", "2027-08-30"]),
      ],
    }, new Date("2026-07-09T12:00:00.000Z"));

    expect(context.profile).toMatchObject({
      id: "rule-set-v2",
      studentNumberCode: "13709",
      studentNumberFirstYear: 2015,
      requiredInternshipWorkdays: 20,
    });
    expect(evaluateRule("EK1-01", { values: { studentNumber: "201513709045" } }, context).status).toBe("pass");
    expect(evaluateRule("EK1-01", { values: { studentNumber: "201413709045" } }, context).status).toBe("issue");
    expect(ek126(context, "03.08.2026", "28.08.2026").status).toBe("uncertain");
    expect(ek126(context, "05.07.2027", "02.08.2027").status).toBe("pass");
    expect(ek126(context, "06.09.2027", "01.10.2027").status).toBe("pass");
    expect(ek126(context, "07.09.2027", "04.10.2027").status).toBe("issue");
  });

  it("uses one reference default for older rule sets without student profile values", () => {
    const context = createWorkerRuleContext({
      rule_set_version_id: "old-rule-set",
      analysis_profile_version: 1,
      calendar_rules: [],
    });
    expect(context.profile).toMatchObject(REFERENCE_RULE_DEFAULTS);
    expect(context.calendar.isComplete).toBe(false);
  });

  it("keeps EK1-26 uncertain when its calendar record is missing or malformed", () => {
    const base = {
      rule_set_version_id: "bad-calendar",
      analysis_profile_version: 1,
      calendar_rules: [{ parameterKey: "EK1-26", value: "20", unit: "business_day" }],
    };
    expect(ek126(createWorkerRuleContext(base), "03.08.2026", "28.08.2026").status).toBe("uncertain");
    expect(ek126(createWorkerRuleContext({
      ...base,
      calendar_rules: [...base.calendar_rules, { parameterKey: "EK1-26:calendar:2026", value: "not-json", unit: "calendar_json" }],
    }), "03.08.2026", "28.08.2026").status).toBe("uncertain");
    expect(ek126(createWorkerRuleContext({ ...base, calendar_rules: [null] }), "03.08.2026", "28.08.2026").status).toBe("uncertain");
  });

  it("treats 29 October as a full holiday and leaves half-day-dependent counts uncertain", () => {
    const calendarRecord = (holidays: string[], halfDays: string[] = []) => ({
      parameterKey: "EK1-26:calendar:2024",
      value: JSON.stringify({ start: "2024-10-01", end: "2024-10-31", holidays, halfDays }),
      unit: "calendar_json",
    });
    const contextWithRepublicDay = createWorkerRuleContext({
      rule_set_version_id: "october-test",
      analysis_profile_version: 1,
      calendar_rules: [calendarRecord(["2024-10-29"])],
    });
    const contextWithoutRepublicDay = createWorkerRuleContext({
      rule_set_version_id: "october-test",
      analysis_profile_version: 1,
      calendar_rules: [calendarRecord([])],
    });
    const halfDayDependentContext = createWorkerRuleContext({
      rule_set_version_id: "october-test",
      analysis_profile_version: 1,
      calendar_rules: [calendarRecord(["2024-10-29"], ["2024-10-28"])],
    });

    expect(ek126(contextWithRepublicDay, "04.10.2024", "31.10.2024").status).toBe("issue");
    expect(ek126(contextWithoutRepublicDay, "04.10.2024", "31.10.2024").status).toBe("pass");
    expect(ek126(halfDayDependentContext, "02.10.2024", "31.10.2024").status).toBe("uncertain");
  });
});
