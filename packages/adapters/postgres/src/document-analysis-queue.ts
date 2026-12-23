import type { PgBoss } from "pg-boss";
import type { AnalysisEnqueuePort } from "@stajz/documents";

export const DOCUMENT_ANALYSIS_RETRY_LIMIT = 3;
export const DOCUMENT_ANALYSIS_EXPIRE_SECONDS = 300;
export const DOCUMENT_ANALYSIS_QUEUE_OPTIONS = {
  retryLimit: DOCUMENT_ANALYSIS_RETRY_LIMIT,
  retryDelay: 5,
  retryBackoff: true,
  expireInSeconds: DOCUMENT_ANALYSIS_EXPIRE_SECONDS,
  heartbeatSeconds: 30,
} as const;

export class PgBossDocumentAnalysisQueue implements AnalysisEnqueuePort {
  constructor(private readonly boss: PgBoss) {}
  async enqueue(runId: string): Promise<string> {
    const inserted = await this.boss.send("document-analysis", { analysisRunId: runId }, { singletonKey: runId, ...DOCUMENT_ANALYSIS_QUEUE_OPTIONS });
    if (inserted) return inserted;
    const existing = await this.boss.findJobs("document-analysis", { where: { singletonKey: runId }, limit: 1 });
    if (existing[0]?.id) return existing[0].id;
    throw new Error("Analysis queue did not return a job ID.");
  }
}
