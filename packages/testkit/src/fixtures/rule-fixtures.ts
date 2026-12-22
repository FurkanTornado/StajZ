import type { ResultStatus } from "@stajz/contracts";
import type { RuleContext, RuleValues, KRuleId } from "@stajz/rules";

export interface RuleFixture {
  readonly id: string;
  readonly ruleId: KRuleId;
  readonly expected: ResultStatus | "open_decision";
  readonly overrides?: Partial<RuleValues>;
  readonly evaluationDate?: string;
  readonly skipReason?: string;
}

export const baseValues: RuleValues = {
  studentNumber: "202313709999",
  studentName: "Deneme Öğrenci",
  nationalId: "10000000146",
  studentEmail: "ogrenci@example.test",
  studentPhone: "0500 000 00 00",
  companyName: "Örnek Kurgu Yazılım",
  activityArea: "Yazılım geliştirme",
  companyPhone: "0200 000 00 00",
  companyEmail: "firma@example.test",
  abroadInternship: "H",
  internshipStart: "17.08.2026",
  internshipEnd: "11.09.2026",
  saturdayWork: "H",
  paidInternship: "H",
  authorityName: "Örnek Yetkili",
  authorityTitle: "Yazılım Müdürü",
  authorityEmail: "yetkili@example.test",
  authorityPhone: "0500 000 00 01",
  studentApprovalDate: "08.07.2026",
  uploadedAt: "09.07.2026",
  declaredInternshipDays: "Yaz stajı, 20 gün",
};

export const fixtureContext: RuleContext = {
  profile: {
    id: "synthetic-ek1-reference",
    version: "fixture-v1",
    studentNumberCode: "13709",
    studentNumberFirstYear: 2015,
    requiredInternshipWorkdays: 20,
    submissionLeadTimeDays: 20,
    dependentRuleInputStatus: "uncertain",
  },
  calendar: {
    internshipWindows: [
      { year: 2025, start: "2025-06-21", end: "2025-09-21" },
      { year: 2026, start: "2026-07-15", end: "2026-09-13" },
      { year: 2027, start: "2027-07-03" },
    ],
  },
  holidays: ["2025-07-15", "2025-08-30", "2026-07-15", "2026-08-30"],
  evaluationDate: "2026-07-09",
};

const fx = (
  id: string,
  ruleId: KRuleId,
  expected: ResultStatus | "open_decision",
  overrides?: Partial<RuleValues>,
  options?: { evaluationDate?: string; skipReason?: string },
): RuleFixture => ({
  id,
  ruleId,
  expected,
  ...(overrides === undefined ? {} : { overrides }),
  ...(options?.evaluationDate === undefined ? {} : { evaluationDate: options.evaluationDate }),
  ...(options?.skipReason === undefined ? {} : { skipReason: options.skipReason }),
});

export const ruleFixtures: readonly RuleFixture[] = [
  ...(["EK1-01", "EK1-02", "EK1-03", "EK1-04", "EK1-05", "EK1-06", "EK1-07", "EK1-08", "EK1-11", "EK1-12", "EK1-13", "EK1-14", "EK1-15", "EK1-16", "EK1-17", "EK1-18", "EK1-21", "EK1-26"] as const).map((ruleId) => fx("FX-TEMEL", ruleId, "pass")),

  fx("FX-EK1-01-G01", "EK1-01", "pass", { studentNumber: "201513709999" }, { evaluationDate: "2026-07-09" }),
  fx("FX-EK1-01-G02", "EK1-01", "pass", { studentNumber: "202613709999" }, { evaluationDate: "2026-07-09" }),
  fx("FX-EK1-01-H01", "EK1-01", "issue", { studentNumber: "201413709999" }),
  fx("FX-EK1-01-H02", "EK1-01", "issue", { studentNumber: "202713709999" }),
  fx("FX-EK1-01-H03", "EK1-01", "issue", { studentNumber: "20231370999" }),
  fx("FX-EK1-01-H04", "EK1-01", "issue", { studentNumber: "202313809999" }),

  fx("FX-EK1-02-G01", "EK1-02", "pass", { studentName: "Çağrı Işık Örnekoğlu" }),
  fx("FX-EK1-02-H01", "EK1-02", "issue", { studentName: "Deneme" }),
  fx("FX-EK1-02-H02", "EK1-02", "issue", { studentName: "Deneme Öğrenci2" }),
  fx("FX-EK1-02-H03", "EK1-02", "issue", { studentName: "D Öğrenci" }),
  fx("FX-EK1-02-H04", "EK1-02", "issue", { studentName: "Deneme Örnek-Öğrenci" }),

  fx("FX-EK1-03-G01", "EK1-03", "pass", { nationalId: "10000000146 / T.C." }),
  fx("FX-EK1-03-H01", "EK1-03", "issue", { nationalId: "10000000147" }),
  fx("FX-EK1-03-H02", "EK1-03", "issue", { nationalId: "10000000157" }),
  fx("FX-EK1-03-H03", "EK1-03", "issue", { nationalId: "1000000014" }),
  fx("FX-EK1-03-H04", "EK1-03", "issue", { nationalId: "00000000000" }),
  fx("FX-EK1-03-S01", "EK1-03", "pass", { nationalId: "99000000042", nationality: "T.C." }),
  fx("FX-EK1-03-H05", "EK1-03", "issue", { nationalId: "99000000042", nationality: "" }),

  fx("FX-EK1-04-G01", "EK1-04", "pass", { studentPhone: "+90 (500) 000-00-00" }),
  fx("FX-EK1-04-H01", "EK1-04", "issue", { studentPhone: "" }),
  fx("FX-EK1-04-H02", "EK1-04", "issue", { studentEmail: "" }),
  fx("FX-EK1-04-H03", "EK1-04", "issue", { studentPhone: "0200 000 00 00" }),
  fx("FX-EK1-04-H04", "EK1-04", "issue", { studentEmail: "ogrenci@@example.test" }),

  fx("FX-EK1-05-G01", "EK1-05", "pass"),
  fx("FX-EK1-05-S01", "EK1-05", "pass", { companyName: "", companyStampName: "Örnek Kurgu Yazılım" }),
  fx("FX-EK1-05-H01", "EK1-05", "issue", { companyName: "—" }),

  fx("FX-EK1-06-G01", "EK1-06", "pass"),
  fx("FX-EK1-06-S01", "EK1-06", "pass", { activityArea: "", companyStampActivityArea: "Yazılım" }),
  fx("FX-EK1-06-H01", "EK1-06", "issue", { activityArea: "yok" }),

  fx("FX-EK1-07-G01", "EK1-07", "pass", { companyPhone: "0850 000 00 00" }),
  fx("FX-EK1-07-G02", "EK1-07", "pass", { companyPhone: "444 0 000" }),
  fx("FX-EK1-07-G03", "EK1-07", "pass", { companyPhone: "000 0000 ; 0200 000 00 00" }),
  fx("FX-EK1-07-S01", "EK1-07", "pass", { companyPhone: "", companyStampPhone: "0200 000 00 00" }),
  fx("FX-EK1-07-H01", "EK1-07", "issue", { companyPhone: "000 0000" }),
  fx("FX-EK1-07-H02", "EK1-07", "issue", { companyPhone: "000 0000", companyStampPhone: "0200 000 00 00" }),
  fx("FX-EK1-07-H03", "EK1-07", "issue", { companyPhone: "", companyStampPhone: "" }),

  fx("FX-EK1-08-G01", "EK1-08", "pass", { companyEmail: "bilgi@staj.example.test" }),
  fx("FX-EK1-08-S01", "EK1-08", "pass", { companyEmail: "", companyStampEmail: "firma@example.test" }),
  fx("FX-EK1-08-H01", "EK1-08", "issue", { companyEmail: "", companyStampEmail: "" }),
  fx("FX-EK1-08-H02", "EK1-08", "issue", { companyEmail: "firma @example.test" }),

  fx("FX-EK1-11-G01", "EK1-11", "pass", { abroadInternship: "Hayır" }),
  fx("FX-EK1-11-G02", "EK1-11", "pass", { abroadInternship: "E" }),
  fx("FX-EK1-11-H01", "EK1-11", "issue", { abroadInternship: "—" }),

  fx("FX-EK1-12-G01", "EK1-12", "pass", { internshipStart: "17 Ağustos 2026", internshipEnd: "11-09-2026" }),
  fx("FX-EK1-12-H01", "EK1-12", "issue", { internshipEnd: "" }),
  fx("FX-EK1-12-H02", "EK1-12", "issue", { internshipEnd: "31.09.2026" }),
  fx("FX-EK1-12-H03", "EK1-12", "issue", { internshipStart: "11.09.2026", internshipEnd: "17.08.2026" }),
  fx("FX-EK1-12-H04", "EK1-12", "issue", { internshipStart: "17.08.2026", internshipEnd: "17.08.2026" }),

  fx("FX-EK1-13-G01", "EK1-13", "pass", { saturdayWork: "E", internshipEnd: "08.09.2026" }),
  fx("FX-EK1-13-H01", "EK1-13", "issue", { saturdayWork: "" }),

  fx("FX-EK1-14-G01", "EK1-14", "pass", { paidInternship: "Evet" }),
  fx("FX-EK1-14-H01", "EK1-14", "issue", { paidInternship: "yok" }),
  fx("FX-EK1-14-H02", "EK1-14", "issue", { paidInternship: "Var" }),

  fx("FX-EK1-15-G01", "EK1-15", "pass"),
  fx("FX-EK1-15-S01", "EK1-15", "pass", { authorityName: "Doç. Dr. Örnek Yetkili" }),
  fx("FX-EK1-15-S02", "EK1-15", "pass", { authorityName: "Ö. Deneme Yetkili" }),
  fx("FX-EK1-15-S03", "EK1-15", "pass", { authorityName: "", authorityStampName: "Örnek Yetkili" }),
  fx("FX-EK1-15-H01", "EK1-15", "issue", { authorityName: "Yetkili" }),
  fx("FX-EK1-15-H02", "EK1-15", "issue", { authorityName: "Örnek Yetkili 1" }),

  fx("FX-EK1-16-G01", "EK1-16", "pass"),
  fx("FX-EK1-16-S01", "EK1-16", "pass", { authorityTitle: "", authorityStampTitle: "Yazılım Müdürü" }),
  fx("FX-EK1-16-H01", "EK1-16", "issue", { authorityTitle: "", authorityStampTitle: "" }),

  fx("FX-EK1-17-G01", "EK1-17", "pass"),
  fx("FX-EK1-17-S01", "EK1-17", "pass", { authorityEmail: "", authorityStampEmail: "yetkili@example.test" }),
  fx("FX-EK1-17-H01", "EK1-17", "issue", { authorityEmail: "yetkili@example" }),
  fx("FX-EK1-17-H02", "EK1-17", "issue", { authorityEmail: "", authorityStampEmail: "" }),

  fx("FX-EK1-18-G01", "EK1-18", "pass", { authorityPhone: "0200 000 00 01" }),
  fx("FX-EK1-18-S01", "EK1-18", "pass", { authorityPhone: "Dahili 101", companyPhone: "0200 000 00 00" }),
  fx("FX-EK1-18-S02", "EK1-18", "pass", { authorityPhone: "", authorityStampPhone: "0500 000 00 01" }),
  fx("FX-EK1-18-H01", "EK1-18", "issue", { authorityPhone: "Dahili 101", companyPhone: "", companyStampPhone: "" }),
  fx("FX-EK1-18-H02", "EK1-18", "issue", { authorityPhone: "", authorityStampPhone: "" }),

  fx("FX-EK1-21-G01", "EK1-21", "pass", { studentApprovalDate: "09.07.2026", uploadedAt: "09.07.2026" }),
  fx("FX-EK1-21-H01", "EK1-21", "issue", { studentApprovalDate: "10.07.2026" }),
  fx("FX-EK1-21-H02", "EK1-21", "issue", { studentApprovalDate: "" }),
  fx("FX-EK1-21-H03", "EK1-21", "issue", { uploadedAt: "29.07.2026" }),
  fx("FX-EK1-21-A01", "EK1-21", "open_decision", { uploadedAt: "28.07.2026" }, { skipReason: "AK-01: tam 20 günün türü ve sınır yorumu açık." }),
  fx("FX-EK1-21-A02", "EK1-21", "open_decision", { uploadedAt: "20.07.2026" }, { skipReason: "AK-01: takvim günü ile iş günü yorumu farklı sonuç veriyor." }),

  fx("FX-EK1-26-G01", "EK1-26", "pass", { uploadedAt: "29.06.2026", studentApprovalDate: "29.06.2026", internshipStart: "03.08.2026", internshipEnd: "28.08.2026" }),
  fx("FX-EK1-26-S01", "EK1-26", "pass", { saturdayWork: "E", internshipEnd: "08.09.2026" }),
  fx("FX-EK1-26-S02", "EK1-26", "pass", { uploadedAt: "20.05.2025", studentApprovalDate: "20.05.2025", internshipStart: "23.06.2025", internshipEnd: "21.07.2025" }, { evaluationDate: "2025-05-20" }),
  fx("FX-EK1-26-S03", "EK1-26", "pass", { uploadedAt: "01.07.2025", studentApprovalDate: "01.07.2025", saturdayWork: "E", internshipStart: "11.08.2025", internshipEnd: "03.09.2025" }, { evaluationDate: "2025-07-01" }),
  fx("FX-EK1-26-H01", "EK1-26", "issue", { internshipEnd: "10.09.2026" }),
  fx("FX-EK1-26-H02", "EK1-26", "issue", { saturdayWork: "E" }),
  fx("FX-EK1-26-H03", "EK1-26", "issue", { declaredInternshipDays: "25 gün" }),
  fx("FX-EK1-26-H04", "EK1-26", "issue", { internshipStart: "24.08.2026", internshipEnd: "18.09.2026" }),
  fx("FX-EK1-26-H05", "EK1-26", "issue", { uploadedAt: "01.06.2026", studentApprovalDate: "01.06.2026", internshipStart: "14.07.2026", internshipEnd: "11.08.2026" }),
  fx("FX-EK1-26-A01", "EK1-26", "uncertain", { uploadedAt: "24.05.2027", studentApprovalDate: "24.05.2027", internshipStart: "05.07.2027", internshipEnd: "02.08.2027" }, { evaluationDate: "2027-05-24" }),
];

export function makeRuleContext(fixture: RuleFixture): RuleContext {
  return {
    ...fixtureContext,
    ...(fixture.evaluationDate === undefined ? {} : { evaluationDate: fixture.evaluationDate }),
  };
}
