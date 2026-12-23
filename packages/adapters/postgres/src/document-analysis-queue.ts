import type { Pool } from "pg";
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
  constructor(private readonly boss: PgBoss, private readonly pool: Pool) {}
  async enqueue(runId: string): Promise<string> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Serialize producers even for existing standard queues.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["analysis-enqueue:" + runId]);
      const existing = await client.query(`SELECT id FROM pgboss.job WHERE name='document-analysis'
        AND singleton_key=$1 AND state IN ('created','retry','active') ORDER BY created_on LIMIT 1`, [runId]);
      const db = { executeSql: (sql: string, values?: unknown[]) => client.query(sql, values) };
      const id = existing.rows[0]?.id ?? await this.boss.send("document-analysis", { analysisRunId: runId },
        { singletonKey: runId, ...DOCUMENT_ANALYSIS_QUEUE_OPTIONS, db });
      if (!id) throw new Error("Analysis queue did not return a job ID.");
      await client.query("COMMIT");
      return id;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }
}
