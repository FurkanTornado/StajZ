import type { PgBoss } from "pg-boss";
import type { AnalysisEnqueuePort } from "@stajz/documents";

export class PgBossDocumentAnalysisQueue implements AnalysisEnqueuePort {
  constructor(private readonly boss: PgBoss) {}
  async enqueue(runId: string): Promise<string> {
    const inserted = await this.boss.send("document-analysis", { analysisRunId: runId }, { singletonKey: runId, retryLimit: 3, retryDelay: 5, retryBackoff: true });
    if (inserted) return inserted;
    const existing = await this.boss.findJobs("document-analysis", { where: { singletonKey: runId }, limit: 1 });
    if (existing[0]?.id) return existing[0].id;
    throw new Error("Analysis queue did not return a job ID.");
  }
}
