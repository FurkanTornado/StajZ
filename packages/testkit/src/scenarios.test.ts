import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isAiExecution, isFinding, type Finding } from "@stajz/contracts";
import { evaluateRule } from "@stajz/rules";
import { baseValues, fixtureContext } from "./fixtures/rule-fixtures.js";
import {
  createSyntheticScenario,
  installNetworkGuard,
  loadChatFixtures,
  loadSystemFixtures,
  SYNTHETIC_IDS,
  VersionedAnalysisHarness,
  type NetworkGuardHandle,
} from "./index.js";

describe("synthetic scenarios and machine-readable FX-SYS / FX-CHAT fixtures", () => {
  let guard: NetworkGuardHandle;

  beforeEach(() => {
    guard = installNetworkGuard();
  });

  afterEach(() => {
    expect(guard.getAttempts()).toEqual([]);
    guard.restore();
  });

  it("generates repeatable, immutable synthetic scenarios covering roles, statuses, and mock labels", () => {
    const first = createSyntheticScenario();
    const second = createSyntheticScenario();
    expect(first).toEqual(second);

    // Mutate first snapshot and ensure subsequent calls remain clean.
    (first.applications[0] as { status: string }).status = "REDDEDILDI";
    expect(createSyntheticScenario().applications[0]?.status).toBe("TASLAK");

    expect(second.departments).toHaveLength(2);
    expect(second.actors.studentA.alias).toBe("OGR-A");
    expect(second.actors.studentB.alias).toBe("OGR-B");
    expect(second.actors.commissionDeptA.assignedDepartmentIds).toEqual([SYNTHETIC_IDS.deptA]);
    expect(second.actors.commissionDeptB.assignedDepartmentIds).toEqual([SYNTHETIC_IDS.deptB]);
    expect(second.actors.admin.role).toBe("admin");

    const jobStatuses = new Set(second.analysisRuns.map((run) => run.status));
    expect(jobStatuses).toEqual(new Set(["queued", "running", "completed", "failed", "cancelled"]));

    for (const run of second.analysisRuns) {
      expect(isAiExecution(run.aiExecution)).toBe(true);
      expect(run.aiExecution.mode).toBe("mock");
      expect(run.aiExecution.isMock).toBe(true);
      for (const finding of run.findings) {
        expect(isFinding(finding)).toBe(true);
      }
    }
  });

  it("loads validated FX-SYS records (01..10)", async () => {
    const file = await loadSystemFixtures();
    expect(file.records).toHaveLength(10);
    expect(file.records.map((r) => r.id)).toEqual([
      "FX-SYS-01", "FX-SYS-02", "FX-SYS-03", "FX-SYS-04", "FX-SYS-05",
      "FX-SYS-06", "FX-SYS-07", "FX-SYS-08", "FX-SYS-09", "FX-SYS-10",
    ]);
    expect(file.records.find((r) => r.id === "FX-SYS-10")?.openDecision).toBe("AK-04");
  });

  it("loads validated FX-CHAT records (01..11) and sources (KN-1..KN-4)", async () => {
    const file = await loadChatFixtures();
    expect(file.sources.map((s) => s.id)).toEqual(["KN-1", "KN-2", "KN-3", "KN-4"]);
    expect(file.sources.find((s) => s.id === "KN-4")?.isEffective).toBe(false);
    expect(file.actors.map((a) => a.alias)).toEqual(["OGR-A", "OGR-B"]);
    expect(file.records).toHaveLength(11);
    expect(file.records.map((r) => r.id)).toEqual([
      "FX-CHAT-01", "FX-CHAT-02", "FX-CHAT-03", "FX-CHAT-04", "FX-CHAT-05",
      "FX-CHAT-06", "FX-CHAT-07", "FX-CHAT-08", "FX-CHAT-09", "FX-CHAT-10", "FX-CHAT-11",
    ]);
  });

  it("simulates FX-SYS-06: stale v1 finding excluded after v2 upload before v2 completes", async () => {
    const harness = new VersionedAnalysisHarness({ documentId: "doc-sys-06" });
    const v1 = await harness.uploadVersion("student.phone=");
    const v1Job = harness.claimNextAnalysisJob()!;
    const v1Finding: Finding = evaluateRule(
      "EK1-04",
      { values: { ...baseValues, studentPhone: "" } },
      fixtureContext,
    );
    expect(v1Finding.status).toBe("issue");
    v1Job.complete([v1Finding]);
    expect(harness.getCurrentFindings().map((f) => f.ruleId)).toEqual(["EK1-04"]);

    const v2 = await harness.uploadVersion("student.phone=0500 000 00 00");
    expect(harness.getVersion(v1.version.versionId)?.isCurrent).toBe(false);
    expect(harness.getStaleVersions().map((v) => v.versionId)).toEqual([v1.version.versionId]);
    expect(harness.getVersion(v2.version.versionId)?.isCurrent).toBe(true);
    expect(harness.getVersion(v2.version.versionId)?.analysisStatus).toBe("queued");
    expect(harness.getCurrentFindings()).toEqual([]);
  });

  it("simulates FX-SYS-07: late-finishing v1 analysis binds strictly to v1 and leaves v2 untouched", async () => {
    const harness = new VersionedAnalysisHarness({ documentId: "doc-sys-07" });
    const v1 = await harness.uploadVersion("student.phone=");
    const v1Job = harness.claimNextAnalysisJob()!;
    expect(v1Job.job.payload.versionNumber).toBe(1);

    const v2 = await harness.uploadVersion("student.phone=0500 000 00 00");
    const v2Job = harness.claimNextAnalysisJob()!;
    const v2PassFinding: Finding = evaluateRule("EK1-04", { values: baseValues }, fixtureContext);
    v2Job.complete([v2PassFinding]);

    // v1 finishes after v2 is already uploaded and completed.
    const lateV1Issue: Finding = evaluateRule(
      "EK1-04",
      { values: { ...baseValues, studentPhone: "" } },
      fixtureContext,
    );
    v1Job.complete([lateV1Issue]);

    expect(harness.getVersion(v1.version.versionId)?.analysisStatus).toBe("completed");
    expect(harness.getVersion(v1.version.versionId)?.findings.map((f) => f.status)).toEqual(["issue"]);
    expect(harness.getVersion(v2.version.versionId)?.isCurrent).toBe(true);
    expect(harness.getVersion(v2.version.versionId)?.analysisStatus).toBe("completed");
    expect(harness.getCurrentFindings().map((f) => f.status)).toEqual(["pass"]);
  });

  it("keeps FX-SYS-09 AI-only warnings non-blocking", () => {
    const scenario = createSyntheticScenario();
    const aiWarning = scenario.analysisRuns
      .flatMap((run) => run.findings)
      .find((finding) => finding.sourceType === "ai");
    expect(aiWarning).toBeDefined();
    expect(aiWarning?.blocksSubmission).toBe(false);
    expect(aiWarning?.aiExecution?.isMock).toBe(true);
  });
});
