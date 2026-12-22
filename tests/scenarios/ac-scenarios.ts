export interface AcceptanceScenarioEntry {
  readonly id: string;
  readonly ac: string;
  readonly layer: "integration" | "security";
  readonly hasE2e: boolean;
  readonly title: string;
  readonly activationPhases: readonly string[];
  readonly note?: string;
}

/**
 * Canonical skipped-scenario catalog aligned 1:1 with the 17 acceptance scenarios (AC-01..AC-10).
 * Scenarios stay visibly skipped until their owning application phases are implemented.
 */
export const ACCEPTANCE_SCENARIOS: readonly AcceptanceScenarioEntry[] = [
  {
    id: "AC-01-S1",
    ac: "AC-01",
    layer: "integration",
    hasE2e: true,
    title: "Draft creation, document upload, analysis job, and located findings list",
    activationPhases: ["M01-W02-G08-P01", "M01-W02-G08-P02", "M01-W03-G09-P02"],
  },
  {
    id: "AC-01-S2",
    ac: "AC-01",
    layer: "integration",
    hasE2e: true,
    title: "Document re-upload versioning and stale analysis isolation",
    activationPhases: ["M01-W02-G08-P02", "M01-W03-G09-P01"],
  },
  {
    id: "AC-02-S1",
    ac: "AC-02",
    layer: "integration",
    hasE2e: true,
    title: "Commission revision request, resubmission, approval, audit, and notifications",
    activationPhases: ["M01-W03-G09-P03"],
  },
  {
    id: "AC-02-S2",
    ac: "AC-02",
    layer: "integration",
    hasE2e: true,
    title: "Commission rejection with reason and unauthorized decision denial",
    activationPhases: ["M01-W02-G06-P01", "M01-W03-G09-P03"],
  },
  {
    id: "AC-03-S1",
    ac: "AC-03",
    layer: "integration",
    hasE2e: false,
    title: "Deterministic rule repeatability across full versioned profile and calendar",
    activationPhases: ["M01-W03-G09-P01"],
    note: "Subset of K rules runs today in packages/testkit/src/rules.test.ts.",
  },
  {
    id: "AC-03-S2",
    ac: "AC-03",
    layer: "integration",
    hasE2e: false,
    title: "Uncertain or conflicting AI/vision findings route to human review",
    activationPhases: ["M01-W03-G09-P01", "M01-W04-G13-P02"],
  },
  {
    id: "AC-04-S1",
    ac: "AC-04",
    layer: "integration",
    hasE2e: true,
    title: "Submission remains open with AI warning only and stays idempotent",
    activationPhases: ["M01-W03-G09-P01", "M01-W03-G09-P02", "M01-W03-G09-P03"],
  },
  {
    id: "AC-04-S2",
    ac: "AC-04",
    layer: "integration",
    hasE2e: true,
    title: "Deterministic blocking error shown separately and enforced server-side",
    activationPhases: ["M01-W02-G08-P01", "M01-W03-G09-P02"],
  },
  {
    id: "AC-05-S1",
    ac: "AC-05",
    layer: "integration",
    hasE2e: true,
    title: "Grounded chatbot citations, missing-source uncertainty, and active-version filter",
    activationPhases: ["M01-W03-G10-P01", "M01-W03-G10-P02"],
  },
  {
    id: "AC-05-S2",
    ac: "AC-05",
    layer: "security",
    hasE2e: true,
    title: "Personal chatbot tool scope enforcement and prompt-injection resistance",
    activationPhases: ["M01-W02-G06-P01", "M01-W03-G10-P02", "M01-W04-G13-P02"],
  },
  {
    id: "AC-06-S1",
    ac: "AC-06",
    layer: "security",
    hasE2e: true,
    title: "Cross-student API and document download isolation (zero data leakage)",
    activationPhases: ["M01-W02-G06-P01", "M01-W02-G08-P02", "M01-W04-G13-P01"],
  },
  {
    id: "AC-06-S2",
    ac: "AC-06",
    layer: "security",
    hasE2e: true,
    title: "Search, cache, notification, logout, and AI tool cross-session isolation",
    activationPhases: ["M01-W02-G06-P01", "M01-W03-G10-P01", "M01-W03-G10-P02", "M01-W04-G13-P01"],
  },
  {
    id: "AC-07-S1",
    ac: "AC-07",
    layer: "integration",
    hasE2e: true,
    title: "Mock vs real provider labeling across UI, API metadata, logs, and reports",
    activationPhases: ["M01-W04-G12-P02", "M01-W04-G13-P01"],
    note: "Mock port-level AiExecution tagging runs today in packages/testkit.",
  },
  {
    id: "AC-07-S2",
    ac: "AC-07",
    layer: "integration",
    hasE2e: true,
    title: "Core platform workflow stays operational when AI/OCR services are disabled",
    activationPhases: ["M01-W03-G09-P01", "M01-W03-G09-P03", "M01-W04-G13-P01"],
  },
  {
    id: "AC-08-S1",
    ac: "AC-08",
    layer: "integration",
    hasE2e: true,
    title: "Local API smoke test and small concurrent synthetic upload/session batch",
    activationPhases: ["M01-W04-G13-P01"],
  },
  {
    id: "AC-09-S1",
    ac: "AC-09",
    layer: "integration",
    hasE2e: false,
    title: "Capacity/accuracy claims audit (10k future, 100k out of MVP scope)",
    activationPhases: ["M01-W04-G13-P01", "M01-W04-G13-P02"],
  },
  {
    id: "AC-10-S1",
    ac: "AC-10",
    layer: "integration",
    hasE2e: false,
    title: "Hardware-bounded model benchmark report completeness check",
    activationPhases: ["M01-W04-G12-P01", "M01-W04-G12-P02"],
  },
];

export function formatScenarioSkipTitle(entry: AcceptanceScenarioEntry): string {
  return `${entry.id} (${entry.ac}): ${entry.title} [activates: ${entry.activationPhases.join(", ")}]`;
}
