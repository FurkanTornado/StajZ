import "dotenv/config";
import { PgBoss } from "pg-boss";
import { createDocumentStorage } from "@stajz/adapter-documents";
import { verifyDocument } from "@stajz/documents";
import { createDatabase, connectAnalysisLease, DOCUMENT_ANALYSIS_QUEUE_OPTIONS, DOCUMENT_ANALYSIS_RETRY_LIMIT, PostgresDocumentsRepository, reconcileApplications, PgBossDocumentAnalysisQueue } from "@stajz/postgres";
import type { DocumentType } from "@stajz/contracts";
import { isPermanentAnalysisError } from "./analysis-errors.js";
import { createWorkerAiConfig } from "./ai-config.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL zorunludur.");
const workerConfiguredExecution = createWorkerAiConfig().configuredExecution;
const { pool } = createDatabase(databaseUrl, "stajz_worker");
const repository = new PostgresDocumentsRepository(pool);
const storage = createDocumentStorage(process.env);
const boss = new PgBoss({ connectionString: databaseUrl });
boss.on("error", (error: Error & { code?: string }) => {
  console.error(JSON.stringify({ event: "pgboss_error", errorName: error.name || "Error", errorCode: error.code ?? "unknown" }));
});

await boss.start();
await boss.createQueue("document-analysis", DOCUMENT_ANALYSIS_QUEUE_OPTIONS);
await boss.work<{ analysisRunId: string }>("document-analysis", { batchSize: 1 }, async (jobs) => {
  const job = jobs[0];
  if (!job) return;
  const runId = job.data.analysisRunId as string | undefined;
  if (!runId) return;
  // Bağlantı kapanınca kilit de kalkar; başka worker yalnız sahipsiz işi alır.
  const connection = await connectAnalysisLease(pool);
  const lease = connection.client;
  const lockKey = "document-analysis:" + runId;
  try {
    const acquired = await lease.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked",[lockKey]);
    if (!acquired.rows[0]?.locked) throw new Error("Analiz başka worker tarafından yürütülüyor.");
    const attempt = await repository.beginAnalysisAttempt(runId, job.id);
    if (!attempt) return;
    try {
      const input = await repository.analysisInput(runId);
      if (!input) { await repository.failAnalysis(runId, "Analiz kaydı bulunamadı.", false, attempt, workerConfiguredExecution); return; }
      if (input.application_document_type !== "EK-1") {
        await repository.completeAnalysis(runId, [], false, attempt, workerConfiguredExecution);
        return;
      }
      const bytes = await storage.get({ bucket: input.bucket, key: input.storage_key });
      const document = { id: input.document_id, type: input.document_type as DocumentType, version: input.version_number };
      const rules = input.calendar_rules as Array<{ parameterKey: string; value: string; unit: string }>;
      const readRule = (key: string, fallback: number) => {
        const parsed = Number(rules.find((rule) => rule.parameterKey === key)?.value);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
      };
      const workerAiConfig = createWorkerAiConfig(process.env, String(input.analysis_profile_version));
      const result = await verifyDocument({
        bytes, document, filename: input.file_name_safe, declaredMimeType: input.mime_type,
        uploadedAt: new Date(input.uploaded_at).toISOString(),
        ruleContext: {
          profile: { id: input.rule_set_version_id, version: String(input.analysis_profile_version), studentNumberCode: "13709", studentNumberFirstYear: 2018,
            requiredInternshipWorkdays: readRule("EK1-26", 20), submissionLeadTimeDays: readRule("EK1-21", 20), dependentRuleInputStatus: "uncertain" },
          calendar: { internshipWindows: [] }, holidays: [], evaluationDate: new Date().toISOString().slice(0, 10),
        },
        ai: workerAiConfig.verificationAi,
      });
      if (result.outcome === "rejected") {
        await repository.failAnalysis(runId, "Belge güvenli okuyucuda doğrulanamadı.", false, attempt, workerConfiguredExecution);
        return;
      }
      await repository.completeAnalysis(
        runId,
        result.findings,
        result.summary.requiresHumanReview,
        attempt,
        result.summary.aiExecutions[0] ?? workerConfiguredExecution,
      );
    } catch (error) {
      const permanent = isPermanentAnalysisError(error);
      await repository.failAnalysis(runId, "Belge analizi teknik nedenle tamamlanamadı.", !permanent && job.retryCount < DOCUMENT_ANALYSIS_RETRY_LIMIT, attempt, workerConfiguredExecution);
      if (permanent) return;
      throw new Error("Belge analizi teknik nedenle tamamlanamadı.");
    }
  } finally {
    await connection.release(lockKey);
  }
});

const queue = new PgBossDocumentAnalysisQueue(boss, pool);
let reconciling = false;
async function reconcile() {
  if (reconciling) return;
  reconciling = true;
  try {
    const running = await pool.query("SELECT id,background_job_id FROM analysis_runs WHERE status='running'");
    for (const run of running.rows) {
      try {
        const connection = await connectAnalysisLease(pool);
        const lease = connection.client;
        const key = "document-analysis:" + run.id;
        try {
          const lock = await lease.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked",[key]);
          if (!lock.rows[0]?.locked) continue;
          const job = run.background_job_id ? await boss.getJobById("document-analysis",run.background_job_id) : null;
          if (job?.state === "active") {
            await boss.fail("document-analysis",run.background_job_id,{ reason:"worker_restarted" });
            await repository.failAnalysis(run.id,"Analiz yeniden başlatılacak.",true);
          } else if (!job || job.state === "failed" || job.state === "cancelled" || job.state === "completed") {
            await repository.failAnalysis(run.id,"Analiz işi kesildi.",false);
          } else if (job.state === "created" || job.state === "retry") {
            await repository.failAnalysis(run.id,"Analiz yeniden başlatılacak.",true);
          }
        } finally { await connection.release(key); }
      } catch (error) {
        const e = error as NodeJS.ErrnoException;
        console.error(JSON.stringify({ event:"analysis_reconcile_retry", runId:run.id, errorName:e.name || "Error", errorCode:e.code ?? "unknown" }));
      }
    }
    for (const runId of await reconcileApplications(pool)) {
      try {
        const jobId = await queue.enqueue(runId);
        await repository.markAnalysisQueued(runId, jobId);
      } catch (error) {
        const e = error as NodeJS.ErrnoException;
        console.error(JSON.stringify({ event: "analysis_enqueue_retry", runId, errorName:e.name || "Error", errorCode:e.code ?? "unknown" }));
      }
    }
  } catch {
    console.error(JSON.stringify({ event: "application_reconcile_retry" }));
  } finally { reconciling = false; }
}
await reconcile();
const applicationSweep = setInterval(() => { void reconcile(); }, 3000);
applicationSweep.unref();

const close = async () => { clearInterval(applicationSweep); await boss.stop(); await pool.end(); };
process.once("SIGINT", () => { void close(); });
process.once("SIGTERM", () => { void close(); });
