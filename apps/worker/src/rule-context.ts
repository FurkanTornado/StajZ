import type { RuleContext } from "@stajz/rules";

export const REFERENCE_RULE_DEFAULTS = Object.freeze({
  studentNumberCode: "13709",
  studentNumberFirstYear: 2015,
  requiredInternshipWorkdays: 20,
  submissionLeadTimeDays: 20,
});

type CalendarRuleRow = {
  parameterKey: string;
  value: string;
  unit: string;
};

type AnalysisInputRuleData = {
  rule_set_version_id: string;
  analysis_profile_version: number | string;
  calendar_rules: unknown;
};

type CalendarYearRecord = {
  start: string;
  end?: string;
  holidays: string[];
  halfDays: string[];
};

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseCalendarYear(value: string, year: number): CalendarYearRecord | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  if (!isIsoDate(record.start) || record.start.slice(0, 4) !== String(year)) return undefined;
  if (record.end !== undefined && (!isIsoDate(record.end) || record.end.slice(0, 4) !== String(year))) return undefined;
  if (!Array.isArray(record.holidays) || !record.holidays.every((date) => isIsoDate(date) && date.slice(0, 4) === String(year))) return undefined;
  if (!Array.isArray(record.halfDays) || !record.halfDays.every((date) => isIsoDate(date) && date.slice(0, 4) === String(year))) return undefined;
  return {
    start: record.start,
    ...(record.end === undefined ? {} : { end: record.end }),
    holidays: record.holidays as string[],
    halfDays: record.halfDays as string[],
  };
}

function positiveInteger(rules: readonly CalendarRuleRow[], parameterKey: string, fallback: number): number {
  const value = rules.find((rule) => rule.parameterKey === parameterKey)?.value;
  if (value === undefined || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function createWorkerRuleContext(input: AnalysisInputRuleData, evaluationDate = new Date()): RuleContext {
  const rawRows = Array.isArray(input.calendar_rules) ? input.calendar_rules : [];
  const malformedRows = rawRows.some((row) => row === null || typeof row !== "object" ||
    typeof (row as Record<string, unknown>).parameterKey !== "string" ||
    typeof (row as Record<string, unknown>).value !== "string" ||
    typeof (row as Record<string, unknown>).unit !== "string");
  const rows = rawRows.filter((row): row is CalendarRuleRow => row !== null && typeof row === "object" &&
    typeof (row as Record<string, unknown>).parameterKey === "string" &&
    typeof (row as Record<string, unknown>).value === "string" &&
    typeof (row as Record<string, unknown>).unit === "string") as CalendarRuleRow[];
  const codeValue = rows.find((rule) => rule.parameterKey === "EK1-01:student_number_code")?.value;
  const studentNumberCode = codeValue !== undefined && /^\d{5}$/.test(codeValue)
    ? codeValue
    : REFERENCE_RULE_DEFAULTS.studentNumberCode;
  const windows = [] as Array<{ year: number; start: string; end?: string }>;
  const holidays: string[] = [];
  const halfDayHolidays: string[] = [];
  let calendarIsComplete = !malformedRows && rows.some((rule) => rule.parameterKey.startsWith("EK1-26:calendar:"));
  const seenYears = new Set<number>();

  for (const rule of rows) {
    if (!rule.parameterKey.startsWith("EK1-26:calendar:")) continue;
    const yearText = rule.parameterKey.slice("EK1-26:calendar:".length);
    const year = Number(yearText);
    if (!/^\d{4}$/.test(yearText) || !Number.isInteger(year) || seenYears.has(year) || rule.unit !== "calendar_json") {
      calendarIsComplete = false;
      continue;
    }
    seenYears.add(year);
    const record = parseCalendarYear(rule.value, year);
    if (record === undefined) {
      calendarIsComplete = false;
      continue;
    }
    windows.push({ year, start: record.start, ...(record.end === undefined ? {} : { end: record.end }) });
    holidays.push(...record.holidays);
    halfDayHolidays.push(...record.halfDays);
  }

  return {
    profile: {
      id: input.rule_set_version_id,
      version: String(input.analysis_profile_version),
      studentNumberCode,
      studentNumberFirstYear: positiveInteger(rows, "EK1-01:student_number_first_year", REFERENCE_RULE_DEFAULTS.studentNumberFirstYear),
      requiredInternshipWorkdays: positiveInteger(rows, "EK1-26", REFERENCE_RULE_DEFAULTS.requiredInternshipWorkdays),
      submissionLeadTimeDays: positiveInteger(rows, "EK1-21", REFERENCE_RULE_DEFAULTS.submissionLeadTimeDays),
      dependentRuleInputStatus: "uncertain",
    },
    calendar: { internshipWindows: windows, halfDayHolidays, isComplete: calendarIsComplete },
    holidays,
    evaluationDate: evaluationDate.toISOString().slice(0, 10),
  };
}
