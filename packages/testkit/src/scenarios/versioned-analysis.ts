import type { AnalysisJobStatus, Finding } from "@stajz/contracts";
import { FakeClock } from "../mocks/clock.js";
import { InMemoryJobQueue, type ClaimedJobHandle } from "../mocks/job-queue.js";
import { InMemoryObjectStore } from "../mocks/object-store.js";

export interface VersionRecord {
  readonly versionId: string;
  readonly versionNumber: number;
  readonly storageKey: string;
  isCurrent: boolean;
  analysisStatus: AnalysisJobStatus;
  findings: readonly Finding[];
}

export interface AnalysisJobPayload {
  readonly documentId: string;
  readonly versionId: string;
  readonly versionNumber: number;
}

/**
 * Test-only harness composing FakeClock, InMemoryObjectStore, and InMemoryJobQueue
 * to simulate stale-version isolation (FX-SYS-06) and late-finishing jobs (FX-SYS-07).
 * This is not production API or domain logic.
 */
export class VersionedAnalysisHarness {
  readonly clock: FakeClock;
  readonly store: InMemoryObjectStore;
  readonly queue: InMemoryJobQueue;
  private readonly documentId: string;
  private readonly bucket: string;
  private readonly versions = new Map<string, VersionRecord>();
  private nextVersionNumber = 1;

  constructor(options?: { readonly documentId?: string; readonly bucket?: string; readonly clock?: FakeClock }) {
    this.documentId = options?.documentId ?? "doc-harness-ek1";
    this.bucket = options?.bucket ?? "stajz-synthetic";
    this.clock = options?.clock ?? new FakeClock();
    this.store = new InMemoryObjectStore(this.clock);
    this.queue = new InMemoryJobQueue({ clock: this.clock });
  }

  async uploadVersion(content: string): Promise<{ readonly version: VersionRecord; readonly jobId: string }> {
    const versionNumber = this.nextVersionNumber++;
    const versionId = `${this.documentId}-v${versionNumber}`;
    const storageKey = `synthetic/${this.documentId}/v${versionNumber}`;

    await this.store.putIfAbsent({
      bucket: this.bucket,
      key: storageKey,
      body: new TextEncoder().encode(content),
      contentType: "text/plain",
      metadata: { documentId: this.documentId, versionNumber: String(versionNumber) },
    });

    for (const existing of this.versions.values()) {
      existing.isCurrent = false;
    }

    const record: VersionRecord = {
      versionId,
      versionNumber,
      storageKey,
      isCurrent: true,
      analysisStatus: "queued",
      findings: [],
    };
    this.versions.set(versionId, record);

    const { job } = this.queue.enqueue<AnalysisJobPayload>({
      jobType: "DOC_ANALYSIS",
      idempotencyKey: `DOC_ANALYSIS:${versionId}:run-1`,
      payload: {
        documentId: this.documentId,
        versionId,
        versionNumber,
      },
    });

    return { version: { ...record, findings: [...record.findings] }, jobId: job.id };
  }

  claimNextAnalysisJob(): ClaimedJobHandle<AnalysisJobPayload, readonly Finding[]> | null {
    const handle = this.queue.claimNext<AnalysisJobPayload, readonly Finding[]>("DOC_ANALYSIS");
    if (handle === null) return null;
    const target = this.versions.get(handle.job.payload.versionId);
    if (target !== undefined) target.analysisStatus = "running";

    return {
      job: handle.job,
      complete: (findings = []) => {
        const completed = handle.complete(findings);
        // Always bind results strictly to payload.versionId, never to the latest/current version.
        if (target !== undefined) {
          target.analysisStatus = "completed";
          target.findings = [...findings];
        }
        return completed;
      },
      fail: (error, retryDelayMs) => {
        const updated = handle.fail(error, retryDelayMs);
        if (target !== undefined) target.analysisStatus = updated.status;
        return updated;
      },
      cancel: () => {
        const cancelled = handle.cancel();
        if (target !== undefined) target.analysisStatus = "cancelled";
        return cancelled;
      },
    };
  }

  getVersion(versionId: string): VersionRecord | null {
    const record = this.versions.get(versionId);
    return record === undefined ? null : { ...record, findings: [...record.findings] };
  }

  getCurrentVersion(): VersionRecord | null {
    for (const record of this.versions.values()) {
      if (record.isCurrent) return { ...record, findings: [...record.findings] };
    }
    return null;
  }

  getCurrentFindings(): readonly Finding[] {
    const current = this.getCurrentVersion();
    if (current === null || current.analysisStatus !== "completed") return [];
    return [...current.findings];
  }

  getStaleVersions(): readonly VersionRecord[] {
    return [...this.versions.values()]
      .filter((record) => !record.isCurrent)
      .sort((a, b) => a.versionNumber - b.versionNumber)
      .map((record) => ({ ...record, findings: [...record.findings] }));
  }
}
