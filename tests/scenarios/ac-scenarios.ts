export interface ScenarioEvidence {
  readonly file: string;
  readonly testId: string;
}

export interface AcceptanceScenarioEntry {
  readonly id: string;
  readonly ac: string;
  readonly layer: "integration" | "security";
  readonly hasE2e: boolean;
  readonly state: "active" | "not_run";
  readonly title: string;
  readonly activationPhases: readonly string[];
  readonly evidence: readonly ScenarioEvidence[];
  readonly skipReason?: string;
}

/** Canonical evidence map for the 17 scenarios in kapsam_matrisi.md §3. */
export const ACCEPTANCE_SCENARIOS: readonly AcceptanceScenarioEntry[] = [
  {
    id: "AC-01-S1", ac: "AC-01", layer: "integration", hasE2e: true, state: "active",
    title: "Draft creation, document upload, analysis job, and findings list",
    activationPhases: ["M01-W02-G08-P01", "M01-W02-G08-P02", "M01-W03-G09-P02"],
    evidence: [
      { file: "apps/api/src/routes/documents.postgres.test.ts", testId: "AC-01-S1" },
      { file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-01-S1" },
    ],
  },
  {
    id: "AC-01-S2", ac: "AC-01", layer: "integration", hasE2e: true, state: "active",
    title: "Document re-upload versioning and stale analysis isolation",
    activationPhases: ["M01-W02-G08-P02", "M01-W03-G09-P01"],
    evidence: [
      { file: "apps/api/src/routes/documents.postgres.test.ts", testId: "AC-01-S2" },
      { file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-01-S2" },
    ],
  },
  {
    id: "AC-02-S1", ac: "AC-02", layer: "integration", hasE2e: true, state: "active",
    title: "Commission revision request, resubmission, approval, audit, and notifications",
    activationPhases: ["M01-W03-G09-P03"],
    evidence: [
      { file: "apps/api/src/routes/commission.postgres.test.ts", testId: "AC-02-S1" },
      { file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-02-S1" },
    ],
  },
  {
    id: "AC-02-S2", ac: "AC-02", layer: "integration", hasE2e: true, state: "active",
    title: "Commission rejection with reason and unauthorized decision denial",
    activationPhases: ["M01-W02-G06-P01", "M01-W03-G09-P03"],
    evidence: [
      { file: "apps/api/src/routes/commission.postgres.test.ts", testId: "AC-02-S2" },
      { file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-02-S2" },
    ],
  },
  {
    id: "AC-03-S1", ac: "AC-03", layer: "integration", hasE2e: false, state: "active",
    title: "Deterministic rule repeatability across versioned profile and calendar",
    activationPhases: ["M01-W03-G09-P01"],
    evidence: [
      { file: "packages/testkit/src/rules.test.ts", testId: "AC-03-S1" },
      { file: "packages/modules/documents/src/documents-module.test.ts", testId: "AC-03-S1" },
    ],
  },
  {
    id: "AC-03-S2", ac: "AC-03", layer: "integration", hasE2e: false, state: "active",
    title: "Uncertain or conflicting AI findings route to human review",
    activationPhases: ["M01-W03-G09-P01", "M01-W04-G13-P02"],
    evidence: [
      { file: "packages/modules/documents/src/documents-module.test.ts", testId: "AC-03-S2" },
      { file: "apps/api/src/routes/commission.postgres.test.ts", testId: "AC-03-S2" },
    ],
  },
  {
    id: "AC-04-S1", ac: "AC-04", layer: "integration", hasE2e: true, state: "active",
    title: "Submission with AI warning and idempotent replay",
    activationPhases: ["M01-W03-G09-P01", "M01-W03-G09-P02", "M01-W03-G09-P03"],
    evidence: [
      { file: "apps/api/src/routes/internships.postgres.test.ts", testId: "AC-04-S1" },
      { file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-04-S1" },
    ],
  },
  {
    id: "AC-04-S2", ac: "AC-04", layer: "integration", hasE2e: true, state: "active",
    title: "Deterministic blocking error shown separately and enforced by API",
    activationPhases: ["M01-W02-G08-P01", "M01-W03-G09-P02"],
    evidence: [
      { file: "apps/api/src/routes/internships.postgres.test.ts", testId: "AC-04-S2" },
      { file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-04-S2" },
    ],
  },
  {
    id: "AC-05-S1", ac: "AC-05", layer: "integration", hasE2e: true, state: "active",
    title: "Grounded citations, no-source uncertainty, and active-version filter",
    activationPhases: ["M01-W03-G10-P01", "M01-W03-G10-P02"],
    evidence: [
      { file: "apps/api/src/routes/chat/chat.postgres.test.ts", testId: "AC-05-S1" },
      { file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-05-S1" },
    ],
  },
  {
    id: "AC-05-S2", ac: "AC-05", layer: "security", hasE2e: true, state: "active",
    title: "Personal tools ignore prompt-injected identities and keep internal notes private",
    activationPhases: ["M01-W02-G06-P01", "M01-W03-G10-P02", "M01-W04-G13-P02"],
    evidence: [
      { file: "apps/api/src/routes/chat/chat-p02.postgres.test.ts", testId: "AC-05-S2" },
      { file: "packages/modules/documents/src/documents-module.test.ts", testId: "AC-05-S2" },
      { file: "apps/api/src/routes/commission.postgres.test.ts", testId: "AC-05-S2" },
      { file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-05-S2" },
    ],
  },
  {
    id: "AC-06-S1", ac: "AC-06", layer: "security", hasE2e: true, state: "active",
    title: "Registered application, document, job, commission, chat, and notification routes deny foreign IDs",
    activationPhases: ["M01-W02-G06-P01", "M01-W02-G08-P02", "M01-W04-G13-P01"],
    evidence: [
      { file: "tests/security/security-scenarios.test.ts", testId: "AC-06-S1" },
      { file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-06-S1" },
    ],
  },
  {
    id: "AC-06-S2", ac: "AC-06", layer: "security", hasE2e: true, state: "active",
    title: "Logout and login in the same browser clears the previous user state",
    activationPhases: ["M01-W02-G06-P01", "M01-W03-G10-P01", "M01-W03-G10-P02", "M01-W04-G13-P01"],
    evidence: [{ file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-06-S2" }],
  },
  {
    id: "AC-07-S1", ac: "AC-07", layer: "integration", hasE2e: true, state: "active",
    title: "Mock output is labelled as mock in document and chat results",
    activationPhases: ["M01-W04-G12-P02", "M01-W04-G13-P01"],
    evidence: [
      { file: "apps/api/src/routes/documents.postgres.test.ts", testId: "AC-07-S1" },
      { file: "apps/api/src/routes/chat/chat.postgres.test.ts", testId: "AC-07-S1" },
      { file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-07-S1" },
    ],
  },
  {
    id: "AC-07-S2", ac: "AC-07", layer: "integration", hasE2e: true, state: "active",
    title: "Core workflow continues with AI disabled and chatbot reports a controlled error",
    activationPhases: ["M01-W03-G09-P01", "M01-W03-G09-P03", "M01-W04-G13-P01"],
    evidence: [{ file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-07-S2" }],
  },
  {
    id: "AC-08-S1", ac: "AC-08", layer: "integration", hasE2e: true, state: "active",
    title: "Small concurrent upload and independent-session smoke run",
    activationPhases: ["M01-W04-G13-P01"],
    evidence: [{ file: "tests/e2e/ac-scenarios.spec.ts", testId: "AC-08-S1" }],
  },
  {
    id: "AC-09-S1", ac: "AC-09", layer: "integration", hasE2e: false, state: "active",
    title: "Capacity and accuracy claims are tied to evidence or marked as future scope",
    activationPhases: ["M01-W04-G13-P01", "M01-W04-G13-P02"],
    evidence: [{ file: "tests/integration/ac-scenarios.test.ts", testId: "AC-09-S1" }],
  },
  {
    id: "AC-10-S1", ac: "AC-10", layer: "integration", hasE2e: false, state: "not_run",
    title: "Hardware-bounded real-model benchmark report completeness",
    activationPhases: ["M01-W04-G12-P01", "M01-W04-G12-P02"], evidence: [],
    skipReason: "No suitable model endpoint/GPU measurement was requested or available; mock evidence cannot prove model performance.",
  },
];

export function formatScenarioSkipTitle(entry: AcceptanceScenarioEntry): string {
  return `${entry.id} (${entry.ac}): ${entry.title}`;
}
