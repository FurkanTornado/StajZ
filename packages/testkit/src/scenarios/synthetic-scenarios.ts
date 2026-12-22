import type {
  AiExecution,
  AnalysisJobStatus,
  DocumentType,
  Finding,
  ResultStatus,
} from "@stajz/contracts";

export type ScenarioRole = "student" | "commission" | "admin";

export type ScenarioApplicationStatus =
  | "TASLAK"
  | "GONDERILDI"
  | "ON_INCELEMEDE"
  | "KOMISYON_INCELEMESINDE"
  | "DUZELTME_ISTENDI"
  | "ONAYLANDI"
  | "REDDEDILDI"
  | "IPTAL_EDILDI";

export interface SyntheticDepartment {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface SyntheticActor {
  readonly id: string;
  readonly alias: string;
  readonly accountHandle: string;
  readonly displayLabel: string;
  readonly role: ScenarioRole;
  readonly departmentId?: string;
  readonly assignedDepartmentIds: readonly string[];
  readonly studentNumber?: string;
  readonly contactEmail: string;
  readonly phone?: string;
  readonly isSynthetic: true;
}

export interface SyntheticApplication {
  readonly id: string;
  readonly studentId: string;
  readonly departmentId: string;
  readonly termId: string;
  readonly status: ScenarioApplicationStatus;
  readonly version: number;
  readonly ruleSetVersionId: string;
  readonly policyVersionId: string;
  readonly missingFields: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SyntheticDocumentVersion {
  readonly id: string;
  readonly documentId: string;
  readonly applicationId: string;
  readonly applicationDocumentType: string;
  readonly fileType: DocumentType;
  readonly versionNumber: number;
  readonly isCurrent: boolean;
  readonly storageKey: string;
  readonly fixtureId: string;
  readonly scanStatus: "clean" | "pending" | "infected";
  readonly uploadedAt: string;
}

export interface SyntheticAnalysisRun {
  readonly id: string;
  readonly documentVersionId: string;
  readonly status: AnalysisJobStatus;
  readonly runNumber: number;
  readonly isActive: boolean;
  readonly isLatestForVersion: boolean;
  readonly requiresHumanReview: boolean;
  readonly resultSummaryStatus: ResultStatus;
  readonly aiExecution: AiExecution;
  readonly findings: readonly Finding[];
  readonly createdAt: string;
  readonly completedAt?: string;
}

export interface SyntheticScenarioDataset {
  readonly termId: string;
  readonly policyVersionId: string;
  readonly ruleSetVersionId: string;
  readonly departments: readonly SyntheticDepartment[];
  readonly actors: {
    readonly studentA: SyntheticActor;
    readonly studentB: SyntheticActor;
    readonly commissionDeptA: SyntheticActor;
    readonly commissionDeptB: SyntheticActor;
    readonly admin: SyntheticActor;
  };
  readonly applications: readonly SyntheticApplication[];
  readonly documentVersions: readonly SyntheticDocumentVersion[];
  readonly analysisRuns: readonly SyntheticAnalysisRun[];
}

export const SYNTHETIC_IDS = {
  term: "term-2026-yaz",
  policyVersion: "policy-ek1-ref-v1",
  ruleSetVersion: "ruleset-ek1-ref-v1",
  deptA: "dept-bm",
  deptB: "dept-em",
  studentA: "user-student-a",
  studentB: "user-student-b",
  studentDeptB: "user-student-em-synthetic",
  commissionDeptA: "user-commission-bm",
  commissionDeptB: "user-commission-em",
  admin: "user-admin",
  appADraft: "app-student-a-draft",
  appARevision: "app-student-a-revision",
  appAApproved: "app-student-a-approved",
  appBReview: "app-student-b-review",
  appDeptBReview: "app-dept-em-review",
  docA: "doc-student-a-ek1",
  docADraft: "doc-student-a-draft-ek1",
  docB: "doc-student-b-ek1",
  docDeptB: "doc-dept-em-ek1",
  verA1: "ver-student-a-ek1-v1",
  verA2: "ver-student-a-ek1-v2",
  verADraft1: "ver-student-a-draft-v1",
  verB1: "ver-student-b-ek1-v1",
  verDeptB1: "ver-dept-em-ek1-v1",
  runA1: "run-a-v1-stale",
  runA2: "run-a-v2-queued",
  runADraft1: "run-a-draft-running",
  runB1: "run-b-v1-completed",
  runDeptBFailed: "run-em-v1-failed",
  runADraftCancelled: "run-a-draft-cancelled",
} as const;

const FIXED_MOCK_EXECUTION: AiExecution = {
  mode: "mock",
  isMock: true,
  providerId: "mock",
  modelId: "mock-model",
  modelVersion: "fixture-v1",
  taskProfileId: "synthetic-analysis",
  taskProfileVersion: "1",
};

/**
 * Returns a fresh, deterministic synthetic dataset with fixed IDs and zero randomness.
 * Mutating the returned object cannot leak into subsequent calls.
 */
export function createSyntheticScenario(): SyntheticScenarioDataset {
  const dataset: SyntheticScenarioDataset = {
    termId: SYNTHETIC_IDS.term,
    policyVersionId: SYNTHETIC_IDS.policyVersion,
    ruleSetVersionId: SYNTHETIC_IDS.ruleSetVersion,
    departments: [
      { id: SYNTHETIC_IDS.deptA, code: "BM", name: "Bilgisayar Mühendisliği (Sentetik)" },
      { id: SYNTHETIC_IDS.deptB, code: "EM", name: "Endüstri Mühendisliği (Sentetik)" },
    ],
    actors: {
      studentA: {
        id: SYNTHETIC_IDS.studentA,
        alias: "OGR-A",
        accountHandle: "ogrenci-a",
        displayLabel: "Öğrenci A (Sentetik)",
        role: "student",
        departmentId: SYNTHETIC_IDS.deptA,
        assignedDepartmentIds: [],
        studentNumber: "202313709901",
        contactEmail: "ogrenci-a@example.test",
        isSynthetic: true,
      },
      studentB: {
        id: SYNTHETIC_IDS.studentB,
        alias: "OGR-B",
        accountHandle: "ogrenci-b",
        displayLabel: "Öğrenci B (Sentetik)",
        role: "student",
        departmentId: SYNTHETIC_IDS.deptA,
        assignedDepartmentIds: [],
        studentNumber: "202313709902",
        contactEmail: "ogrenci-b@example.test",
        phone: "0500 000 00 02",
        isSynthetic: true,
      },
      commissionDeptA: {
        id: SYNTHETIC_IDS.commissionDeptA,
        alias: "KOM-BM",
        accountHandle: "komisyon-bm",
        displayLabel: "Komisyon BM (Sentetik)",
        role: "commission",
        departmentId: SYNTHETIC_IDS.deptA,
        assignedDepartmentIds: [SYNTHETIC_IDS.deptA],
        contactEmail: "komisyon-bm@example.test",
        isSynthetic: true,
      },
      commissionDeptB: {
        id: SYNTHETIC_IDS.commissionDeptB,
        alias: "KOM-EM",
        accountHandle: "komisyon-em",
        displayLabel: "Komisyon EM (Sentetik)",
        role: "commission",
        departmentId: SYNTHETIC_IDS.deptB,
        assignedDepartmentIds: [SYNTHETIC_IDS.deptB],
        contactEmail: "komisyon-em@example.test",
        isSynthetic: true,
      },
      admin: {
        id: SYNTHETIC_IDS.admin,
        alias: "YON-01",
        accountHandle: "yonetici",
        displayLabel: "Yönetici (Sentetik)",
        role: "admin",
        assignedDepartmentIds: [],
        contactEmail: "yonetici@example.test",
        isSynthetic: true,
      },
    },
    applications: [
      {
        id: SYNTHETIC_IDS.appADraft,
        studentId: SYNTHETIC_IDS.studentA,
        departmentId: SYNTHETIC_IDS.deptA,
        termId: SYNTHETIC_IDS.term,
        status: "TASLAK",
        version: 1,
        ruleSetVersionId: SYNTHETIC_IDS.ruleSetVersion,
        policyVersionId: SYNTHETIC_IDS.policyVersion,
        missingFields: [],
        createdAt: "2026-07-09T09:00:00.000Z",
        updatedAt: "2026-07-09T09:00:00.000Z",
      },
      {
        id: SYNTHETIC_IDS.appARevision,
        studentId: SYNTHETIC_IDS.studentA,
        departmentId: SYNTHETIC_IDS.deptA,
        termId: SYNTHETIC_IDS.term,
        status: "DUZELTME_ISTENDI",
        version: 3,
        ruleSetVersionId: SYNTHETIC_IDS.ruleSetVersion,
        policyVersionId: SYNTHETIC_IDS.policyVersion,
        missingFields: ["studentPhone"],
        createdAt: "2026-07-08T09:00:00.000Z",
        updatedAt: "2026-07-09T09:10:00.000Z",
      },
      {
        id: SYNTHETIC_IDS.appAApproved,
        studentId: SYNTHETIC_IDS.studentA,
        departmentId: SYNTHETIC_IDS.deptA,
        termId: SYNTHETIC_IDS.term,
        status: "ONAYLANDI",
        version: 5,
        ruleSetVersionId: SYNTHETIC_IDS.ruleSetVersion,
        policyVersionId: SYNTHETIC_IDS.policyVersion,
        missingFields: [],
        createdAt: "2026-07-01T09:00:00.000Z",
        updatedAt: "2026-07-05T14:00:00.000Z",
      },
      {
        id: SYNTHETIC_IDS.appBReview,
        studentId: SYNTHETIC_IDS.studentB,
        departmentId: SYNTHETIC_IDS.deptA,
        termId: SYNTHETIC_IDS.term,
        status: "KOMISYON_INCELEMESINDE",
        version: 4,
        ruleSetVersionId: SYNTHETIC_IDS.ruleSetVersion,
        policyVersionId: SYNTHETIC_IDS.policyVersion,
        missingFields: [],
        createdAt: "2026-07-07T09:00:00.000Z",
        updatedAt: "2026-07-09T08:30:00.000Z",
      },
      {
        id: SYNTHETIC_IDS.appDeptBReview,
        studentId: SYNTHETIC_IDS.studentDeptB,
        departmentId: SYNTHETIC_IDS.deptB,
        termId: SYNTHETIC_IDS.term,
        status: "KOMISYON_INCELEMESINDE",
        version: 4,
        ruleSetVersionId: SYNTHETIC_IDS.ruleSetVersion,
        policyVersionId: SYNTHETIC_IDS.policyVersion,
        missingFields: [],
        createdAt: "2026-07-07T10:00:00.000Z",
        updatedAt: "2026-07-09T08:45:00.000Z",
      },
    ],
    documentVersions: [
      {
        id: SYNTHETIC_IDS.verA1,
        documentId: SYNTHETIC_IDS.docA,
        applicationId: SYNTHETIC_IDS.appARevision,
        applicationDocumentType: "ek1_form",
        fileType: "pdf",
        versionNumber: 1,
        isCurrent: false,
        storageKey: "synthetic/dept-bm/app-student-a-revision/ek1-v1",
        fixtureId: "FX-EK1-04-H01",
        scanStatus: "clean",
        uploadedAt: "2026-07-08T09:05:00.000Z",
      },
      {
        id: SYNTHETIC_IDS.verA2,
        documentId: SYNTHETIC_IDS.docA,
        applicationId: SYNTHETIC_IDS.appARevision,
        applicationDocumentType: "ek1_form",
        fileType: "pdf",
        versionNumber: 2,
        isCurrent: true,
        storageKey: "synthetic/dept-bm/app-student-a-revision/ek1-v2",
        fixtureId: "FX-TEMEL",
        scanStatus: "clean",
        uploadedAt: "2026-07-09T09:10:00.000Z",
      },
      {
        id: SYNTHETIC_IDS.verADraft1,
        documentId: SYNTHETIC_IDS.docADraft,
        applicationId: SYNTHETIC_IDS.appADraft,
        applicationDocumentType: "ek1_form",
        fileType: "docx",
        versionNumber: 1,
        isCurrent: true,
        storageKey: "synthetic/dept-bm/app-student-a-draft/ek1-v1",
        fixtureId: "FX-EK1-19-H02",
        scanStatus: "clean",
        uploadedAt: "2026-07-09T09:02:00.000Z",
      },
      {
        id: SYNTHETIC_IDS.verB1,
        documentId: SYNTHETIC_IDS.docB,
        applicationId: SYNTHETIC_IDS.appBReview,
        applicationDocumentType: "ek1_form",
        fileType: "pdf",
        versionNumber: 1,
        isCurrent: true,
        storageKey: "synthetic/dept-bm/app-student-b-review/ek1-v1",
        fixtureId: "FX-TEMEL",
        scanStatus: "clean",
        uploadedAt: "2026-07-07T09:05:00.000Z",
      },
      {
        id: SYNTHETIC_IDS.verDeptB1,
        documentId: SYNTHETIC_IDS.docDeptB,
        applicationId: SYNTHETIC_IDS.appDeptBReview,
        applicationDocumentType: "ek1_form",
        fileType: "xlsx",
        versionNumber: 1,
        isCurrent: true,
        storageKey: "synthetic/dept-em/app-dept-em-review/ek1-v1",
        fixtureId: "FX-SYS-04",
        scanStatus: "clean",
        uploadedAt: "2026-07-07T10:05:00.000Z",
      },
    ],
    analysisRuns: [
      {
        id: SYNTHETIC_IDS.runA1,
        documentVersionId: SYNTHETIC_IDS.verA1,
        status: "completed",
        runNumber: 1,
        isActive: false,
        isLatestForVersion: true,
        requiresHumanReview: false,
        resultSummaryStatus: "issue",
        aiExecution: { ...FIXED_MOCK_EXECUTION },
        findings: [
          {
            id: "finding-a-v1-ek1-04",
            ruleId: "EK1-04",
            ruleVersion: "fixture-v1",
            document: { id: SYNTHETIC_IDS.docA, type: "pdf", version: 1 },
            status: "issue",
            sourceType: "deterministic_rule",
            blocksSubmission: true,
            observed: "",
            explanation: "Öğrenci telefonu boş (sentetik fixture).",
            location: { kind: "document" },
          },
        ],
        createdAt: "2026-07-08T09:05:00.000Z",
        completedAt: "2026-07-08T09:05:10.000Z",
      },
      {
        id: SYNTHETIC_IDS.runA2,
        documentVersionId: SYNTHETIC_IDS.verA2,
        status: "queued",
        runNumber: 1,
        isActive: true,
        isLatestForVersion: false,
        requiresHumanReview: false,
        resultSummaryStatus: "not_applicable",
        aiExecution: { ...FIXED_MOCK_EXECUTION },
        findings: [],
        createdAt: "2026-07-09T09:10:00.000Z",
      },
      {
        id: SYNTHETIC_IDS.runADraft1,
        documentVersionId: SYNTHETIC_IDS.verADraft1,
        status: "running",
        runNumber: 2,
        isActive: true,
        isLatestForVersion: false,
        requiresHumanReview: true,
        resultSummaryStatus: "uncertain",
        aiExecution: { ...FIXED_MOCK_EXECUTION },
        findings: [
          {
            id: "finding-a-draft-ek1-19",
            ruleId: "EK1-19",
            ruleVersion: "fixture-v1",
            document: { id: SYNTHETIC_IDS.docADraft, type: "docx", version: 1 },
            status: "uncertain",
            sourceType: "ai",
            blocksSubmission: false,
            aiExecution: { ...FIXED_MOCK_EXECUTION },
            explanation: "Sentetik AI görsel uyarısı; insan incelemesi önerilir.",
            location: { kind: "document" },
          },
        ],
        createdAt: "2026-07-09T09:02:30.000Z",
      },
      {
        id: SYNTHETIC_IDS.runADraftCancelled,
        documentVersionId: SYNTHETIC_IDS.verADraft1,
        status: "cancelled",
        runNumber: 1,
        isActive: false,
        isLatestForVersion: false,
        requiresHumanReview: false,
        resultSummaryStatus: "not_applicable",
        aiExecution: { ...FIXED_MOCK_EXECUTION },
        findings: [],
        createdAt: "2026-07-09T09:02:00.000Z",
        completedAt: "2026-07-09T09:02:10.000Z",
      },
      {
        id: SYNTHETIC_IDS.runB1,
        documentVersionId: SYNTHETIC_IDS.verB1,
        status: "completed",
        runNumber: 1,
        isActive: false,
        isLatestForVersion: true,
        requiresHumanReview: false,
        resultSummaryStatus: "pass",
        aiExecution: { ...FIXED_MOCK_EXECUTION },
        findings: [
          {
            id: "finding-b-v1-ek1-04",
            ruleId: "EK1-04",
            ruleVersion: "fixture-v1",
            document: { id: SYNTHETIC_IDS.docB, type: "pdf", version: 1 },
            status: "pass",
            sourceType: "deterministic_rule",
            blocksSubmission: false,
            explanation: "Sentetik temel kayıt geçerli.",
            location: { kind: "document" },
          },
        ],
        createdAt: "2026-07-07T09:05:00.000Z",
        completedAt: "2026-07-07T09:05:05.000Z",
      },
      {
        id: SYNTHETIC_IDS.runDeptBFailed,
        documentVersionId: SYNTHETIC_IDS.verDeptB1,
        status: "failed",
        runNumber: 1,
        isActive: false,
        isLatestForVersion: true,
        requiresHumanReview: true,
        resultSummaryStatus: "technical_error",
        aiExecution: { ...FIXED_MOCK_EXECUTION },
        findings: [
          {
            id: "finding-em-v1-timeout",
            ruleId: "EK1-00",
            ruleVersion: "fixture-v1",
            document: { id: SYNTHETIC_IDS.docDeptB, type: "xlsx", version: 1 },
            status: "technical_error",
            sourceType: "system",
            blocksSubmission: false,
            explanation: "Sentetik servis zaman aşımı; belge kusuru değildir.",
            location: { kind: "document" },
          },
        ],
        createdAt: "2026-07-07T10:05:00.000Z",
        completedAt: "2026-07-07T10:05:15.000Z",
      },
    ],
  };

  return structuredClone(dataset);
}
