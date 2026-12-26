import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import type { RuleProfile } from "@stajz/contracts";
import type { ActorContext } from "@stajz/identity";
import {
  AdminUserService,
  CalendarService,
  FaqCorrectionService,
  isEffectiveOnDate,
  isValidIsoDate,
  KnowledgeFailure,
  KnowledgeService,
  RuleProfileService,
  SystemSettingService,
  toIstanbulDateString,
  type KnowledgeModulePorts,
} from "./index.js";

const DEPT_A = "00000000-0000-4000-8000-000000000611";
const DEPT_B = "00000000-0000-4000-8000-000000000612";
const TERM_1 = "00000000-0000-4000-8000-000000000701";
const POLICY_1 = "00000000-0000-4000-8000-000000000721";
const ADMIN_ID = "00000000-0000-4000-8000-000000000625";

const adminActor: ActorContext = { userId: ADMIN_ID, roles: ["admin"], assignedDepartmentIds: [] };
const commissionA: ActorContext = { userId: "00000000-0000-4000-8000-000000000622", roles: ["commission"], assignedDepartmentIds: [DEPT_A] };
const studentA: ActorContext = { userId: "00000000-0000-4000-8000-000000000621", roles: ["student"], assignedDepartmentIds: [] };

function makePorts(overrides: Partial<KnowledgeModulePorts> = {}): KnowledgeModulePorts {
  return {
    scopes: {
      listDepartments: vi.fn(async () => [{ id: DEPT_A, code: "SYN-A", name: "Bölüm A" }]),
      listAcademicTerms: vi.fn(async () => [{ id: TERM_1, code: "SYN-2026-2027", name: "Dönem", startsAt: "2026-09-01", endsAt: "2027-08-31", active: true }]),
      listPolicyVersions: vi.fn(async () => []),
      findDefaultInstitutionId: vi.fn(async () => "00000000-0000-4000-8000-000000000601"),
      departmentExists: vi.fn(async () => true),
      departmentsExist: vi.fn(async () => true),
      termExists: vi.fn(async () => true),
      findDepartmentScope: vi.fn(async (departmentId) => ({ id: departmentId, institutionId: "00000000-0000-4000-8000-000000000601" })),
      findTermScope: vi.fn(async (termId) => ({ id: termId, institutionId: "00000000-0000-4000-8000-000000000601", startsAt: "2026-09-01", endsAt: "2027-08-31" })),
      findPolicyVersionScope: vi.fn(async (policyVersionId) => ({ id: policyVersionId, departmentId: DEPT_A, effectiveFrom: "2026-09-01", effectiveTo: null })),
      findKnowledgeVersionScope: vi.fn(async (versionId) => ({ versionId, status: "published" as const, institutionId: "00000000-0000-4000-8000-000000000601", departmentId: DEPT_A })),
    },
    knowledge: {
      listPublicEffectiveDocuments: vi.fn(async () => ({ items: [], hasMore: false })),
      findDocumentWithVersions: vi.fn(async () => null),
      findVersionWithSections: vi.fn(async () => null),
      listAdminDocuments: vi.fn(async () => ({ items: [], hasMore: false })),
      createDocumentOrVersion: vi.fn(async () => { throw new Error("unexpected"); }),
      updateVersion: vi.fn(async () => { throw new Error("unexpected"); }),
    },
    calendars: {
      findCalendar: vi.fn(async (departmentId, termId) => ({
        calendarId: "00000000-0000-4000-8000-000000000751",
        departmentId,
        termId,
        version: 1,
        items: [
          {
            eventId: "00000000-0000-4000-8000-000000000761",
            eventType: "unpublished_draft",
            label: "Gizli taslak tarih",
            eventDate: "2027-06-21",
            isPublished: false,
            publishedAt: null,
            sourceRef: "Gizli kaynak",
          },
        ],
      })),
      replaceCalendar: vi.fn(async () => { throw new Error("unexpected"); }),
    },
    faqCorrections: {
      listFaqCorrections: vi.fn(async () => ({ items: [], hasMore: false })),
      findFaqCorrectionById: vi.fn(async () => null),
      createFaqCorrection: vi.fn(async () => { throw new Error("unexpected"); }),
      updateFaqCorrection: vi.fn(async () => { throw new Error("unexpected"); }),
    },
    ruleProfiles: {
      listRuleProfiles: vi.fn(async () => []),
      findRuleProfileById: vi.fn(async () => null),
      createDraftRuleProfile: vi.fn(async () => { throw new Error("unexpected"); }),
      activateRuleProfile: vi.fn(async () => { throw new Error("unexpected"); }),
    },
    adminUsers: {
      listUsers: vi.fn(async () => ({ items: [], hasMore: false })),
      findUserById: vi.fn(async () => null),
      createSyntheticUser: vi.fn(async () => { throw new Error("unexpected"); }),
      updateUserRoles: vi.fn(async () => { throw new Error("unexpected"); }),
    },
    systemSettings: {
      listSettings: vi.fn(async () => []),
      findEffectiveSettingValue: vi.fn(async () => undefined),
      upsertSetting: vi.fn(async () => { throw new Error("unexpected"); }),
    },
    auditEvents: {
      listAuditEvents: vi.fn(async () => ({ items: [], hasMore: false })),
    },
    ...overrides,
  };
}

describe("knowledge module isolation and domain rules", () => {
  it("accepts the EK-1 calendar and student-profile parameters in a draft rule set", async () => {
    const createDraftRuleProfile = vi.fn(async () => ({} as RuleProfile));
    const ports = makePorts({ ruleProfiles: {
      listRuleProfiles: vi.fn(async () => []),
      findRuleProfileById: vi.fn(async () => null),
      createDraftRuleProfile,
      activateRuleProfile: vi.fn(async () => { throw new Error("unexpected"); }),
    } });
    const service = new RuleProfileService(ports);
    const calendarRules = [
      { parameterKey: "EK1-01:student_number_first_year", value: "2015", unit: "year" },
      { parameterKey: "EK1-01:student_number_code", value: "13709", unit: "code" },
      { parameterKey: "EK1-26:calendar:2026", value: "{\"start\":\"2026-07-15\"}", unit: "calendar_json" },
    ];

    await service.createDraftRuleProfile({ actor: adminActor, requestId: "calendar-rules", now: new Date("2026-12-26T00:00:00.000Z") }, {
      policyVersionId: POLICY_1,
      departmentId: DEPT_A,
      termId: TERM_1,
      internshipType: "zorunlu_yaz",
      acceptedDocumentTypes: ["pdf"],
      calendarRules,
      sourceRef: "EK-1 calendar test",
    });

    expect(createDraftRuleProfile).toHaveBeenCalledWith(expect.objectContaining({ calendarRules }));
  });

  it("requires student profile fields and passes them through atomic account creation", async () => {
    const createdUser = {
      id: "00000000-0000-4000-8000-000000000999", accountHandle: "student-new", displayName: "Öğrenci Yeni",
      isSynthetic: true, active: true, version: 1, departmentId: DEPT_A, roles: ["student" as const], assignedDepartmentIds: [DEPT_A],
      assignments: [{ role: "student" as const, departmentId: DEPT_A }],
    };
    const createSyntheticUser = vi.fn(async () => createdUser);
    const ports = makePorts({ adminUsers: {
      listUsers: vi.fn(async () => ({ items: [], hasMore: false })),
      findUserById: vi.fn(async () => null), createSyntheticUser, updateUserRoles: vi.fn(async () => createdUser),
    } });
    const service = new AdminUserService(ports);
    const ctx = { actor: adminActor, requestId: "request-user", now: new Date("2026-12-23T12:00:00.000Z") };
    const base = { displayName: "Öğrenci Yeni", accountHandle: "student-new", roles: ["student" as const], assignedDepartmentIds: [], departmentId: DEPT_A, isSynthetic: true };
    await expect(service.createUser(ctx, base)).rejects.toMatchObject({ statusCode: 422, publicCode: "STUDENT_PROFILE_REQUIRED" });
    await service.createUser(ctx, { ...base, studentNumber: "SYN-A-009", contactEmail: "student-new@example.invalid" });
    expect(createSyntheticUser).toHaveBeenCalledWith(expect.objectContaining({ studentNumber: "SYN-A-009", contactEmail: "student-new@example.invalid" }));
  });

  it("never imports Fastify or Drizzle inside packages/modules/knowledge", async () => {
    const dir = new URL(".", import.meta.url);
    const files = (await readdir(dir)).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    for (const file of files) {
      const source = await readFile(new URL(file, dir), "utf8");
      expect(source).not.toMatch(/from\s+["']fastify/);
      expect(source).not.toMatch(/from\s+["']drizzle-orm/);
      expect(source).not.toMatch(/from\s+["']pg["']/);
    }
  });

  it("computes Europe/Istanbul calendar date accurately across UTC midnight", () => {
    // 2026-12-22 21:30 UTC is 2026-12-23 00:30 in Europe/Istanbul (UTC+3).
    expect(toIstanbulDateString(new Date("2026-12-22T21:30:00.000Z"))).toBe("2026-12-23");
    expect(toIstanbulDateString(new Date("2026-12-22T20:59:59.000Z"))).toBe("2026-12-22");
    expect(isValidIsoDate("2027-02-28")).toBe(true);
    expect(isValidIsoDate("2027-02-29")).toBe(false);
    expect(isEffectiveOnDate("2026-12-23", "2026-12-23", "2026-12-23")).toBe(true);
    expect(isEffectiveOnDate("2026-12-24", null, "2026-12-23")).toBe(false);
    expect(isEffectiveOnDate("2026-09-01", "2026-12-22", "2026-12-23")).toBe(false);
  });

  it("masks unpublished calendar dates in public responses and applies calendar.unpublished_notice", async () => {
    const ports = makePorts({
      systemSettings: {
        listSettings: vi.fn(async () => []),
        findEffectiveSettingValue: vi.fn(async (key) =>
          key === "calendar.unpublished_notice" ? "Resmî açıklama bekleniyor." : undefined),
        upsertSetting: vi.fn(async () => { throw new Error("unexpected"); }),
      },
    });
    const service = new CalendarService(ports);
    const result = await service.getPublicCalendar({ departmentId: DEPT_A, termId: TERM_1 });
    expect(result.isInstitutionVerified).toBe(false);
    expect(result.unpublishedNotice).toBe("Resmî açıklama bekleniyor.");
    expect(result.items).toEqual([
      {
        eventId: "00000000-0000-4000-8000-000000000761",
        eventType: "unpublished_draft",
        label: "Gizli taslak tarih",
        eventDate: null,
        isPublished: false,
        publishedAt: null,
        sourceRef: null,
        isInstitutionVerified: false,
      },
    ]);
  });

  it("enforces SR-05 (isInstitutionVerified), file 415, GR-020, SR-13, and self-admin protection", async () => {
    const ports = makePorts({
      adminUsers: {
        listUsers: vi.fn(async () => ({ items: [], hasMore: false })),
        findUserById: vi.fn(async () => ({
          id: ADMIN_ID,
          accountHandle: "demo-admin",
          displayName: "Yönetici",
          isSynthetic: true,
          roles: ["admin" as const],
          departmentId: null,
          assignedDepartmentIds: [],
          assignments: [{ role: "admin" as const, departmentId: null }],
          active: true,
          version: 1,
        })),
        createSyntheticUser: vi.fn(async () => { throw new Error("unexpected"); }),
        updateUserRoles: vi.fn(async () => { throw new Error("unexpected"); }),
      },
    });
    const ctx = { actor: adminActor, requestId: "req-1", now: new Date("2026-12-23T00:00:00Z") };

    const knowledge = new KnowledgeService(ports);
    await expect(knowledge.createDocumentOrVersion(ctx, {
      docType: "guideline",
      title: "Test",
      effectiveFrom: "2026-09-01",
      sourceRef: "Ref",
      isInstitutionVerified: true,
      sections: [{ pageOrSectionRef: "Madde 1", contentText: "Metin" }],
    })).rejects.toMatchObject({ statusCode: 422 });

    await expect(knowledge.createDocumentOrVersion(ctx, {
      docType: "guideline",
      title: "Test",
      effectiveFrom: "2026-09-01",
      sourceRef: "Ref",
      sections: [{ pageOrSectionRef: "Madde 1", contentText: "Metin" }],
      file: "fake.pdf",
    })).rejects.toMatchObject({ statusCode: 415 });

    const ruleProfiles = new RuleProfileService(ports);
    await expect(ruleProfiles.createDraftRuleProfile(ctx, {
      policyVersionId: POLICY_1,
      departmentId: DEPT_A,
      termId: TERM_1,
      internshipType: "zorunlu_yaz",
      acceptedDocumentTypes: ["pdf"],
      calendarRules: [],
      sourceRef: "Ref",
      isInstitutionVerified: true,
    })).rejects.toMatchObject({ statusCode: 422 });

    const settings = new SystemSettingService(ports);
    await expect(settings.updateSetting(ctx, "ai.external_data_transfer_enabled", {
      valueJson: true,
      expectedVersion: 1,
    })).rejects.toMatchObject({ statusCode: 422 });
    await expect(settings.updateSetting(ctx, "ai.secret_api_key", {
      valueJson: "not-allowed",
      expectedVersion: 0,
    })).rejects.toMatchObject({ statusCode: 422 });

    const faq = new FaqCorrectionService(ports);
    await expect(faq.createFaqCorrection({ actor: commissionA, requestId: "req-2", now: ctx.now }, {
      departmentId: DEPT_A,
      questionNormalized: "Soru",
      correctedAnswer: "Cevap",
      piiScrubbed: false,
      publish: true,
    })).rejects.toMatchObject({ statusCode: 422 });

    await expect(faq.listFaqCorrections(studentA, {})).rejects.toMatchObject({ statusCode: 403 });
    await expect(faq.listFaqCorrections(commissionA, { departmentId: DEPT_B })).rejects.toMatchObject({ statusCode: 403 });

    const users = new AdminUserService(ports);
    await expect(users.createUser(ctx, {
      displayName: "Gerçek Kişi",
      accountHandle: "real-user",
      roles: ["student"],
      assignedDepartmentIds: [DEPT_A],
      isSynthetic: false,
    })).rejects.toMatchObject({ statusCode: 422 });

    await expect(users.updateUserRoles(ctx, ADMIN_ID, {
      roles: ["commission"],
      assignedDepartmentIds: [DEPT_A],
      active: true,
      expectedVersion: 1,
    })).rejects.toBeInstanceOf(KnowledgeFailure);
  });
});
