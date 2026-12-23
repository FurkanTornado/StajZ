import "dotenv/config";
import { PgBoss } from "pg-boss";
import { createDocumentStorage } from "@stajz/adapter-documents";
import { createMockAiTaskProfiles, createMockOcrPort, createMockStructuredExtractionPort, createMockVisionReviewPort, verifyDocument } from "@stajz/documents";
import { createDatabase, DOCUMENT_ANALYSIS_EXPIRE_SECONDS, DOCUMENT_ANALYSIS_QUEUE_OPTIONS, DOCUMENT_ANALYSIS_RETRY_LIMIT, PostgresDocumentsRepository } from "@stajz/postgres";
import type { DocumentType } from "@stajz/contracts";
import { isPermanentAnalysisError } from "./analysis-errors.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL zorunludur.");
const { pool } = createDatabase(databaseUrl);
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
  if (!runId || !(await repository.beginAnalysis(runId, job.id))) return;
  try {
    const input = await repository.analysisInput(runId);
    if (!input) { await repository.failAnalysis(runId, "Analiz kaydı bulunamadı.", false); return; }
    if (input.application_document_type !== "EK-1") {
      await repository.completeAnalysis(runId, [], false);
      return;
    }
    const bytes = await storage.get({ bucket: input.bucket, key: input.storage_key });
    const document = { id: input.document_id, type: input.document_type as DocumentType, version: input.version_number };
    const rules = input.calendar_rules as Array<{ parameterKey: string; value: string; unit: string }>;
    const readRule = (key: string, fallback: number) => {
      const parsed = Number(rules.find((rule) => rule.parameterKey === key)?.value);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
    };
    const profiles = createMockAiTaskProfiles(String(input.analysis_profile_version));
    const result = await verifyDocument({
      bytes, document, filename: input.file_name_safe, declaredMimeType: input.mime_type,
      uploadedAt: new Date(input.uploaded_at).toISOString(),
      ruleContext: {
        profile: { id: input.rule_set_version_id, version: String(input.analysis_profile_version), studentNumberCode: "13709", studentNumberFirstYear: 2018,
          requiredInternshipWorkdays: readRule("EK1-26", 20), submissionLeadTimeDays: readRule("EK1-21", 20), dependentRuleInputStatus: "uncertain" },
        calendar: { internshipWindows: [] }, holidays: [], evaluationDate: new Date().toISOString().slice(0, 10),
      },
      ai: { profiles, ocr: createMockOcrPort(), extraction: createMockStructuredExtractionPort(), vision: createMockVisionReviewPort() },
    });
    if (result.outcome === "rejected") {
      await repository.failAnalysis(runId, "Belge güvenli okuyucuda doğrulanamadı.", false);
      return;
    }
    await repository.completeAnalysis(runId, result.findings, result.summary.requiresHumanReview);
  } catch (error) {
    const permanent = isPermanentAnalysisError(error);
    await repository.failAnalysis(runId, "Belge analizi teknik nedenle tamamlanamadı.", !permanent && job.retryCount < DOCUMENT_ANALYSIS_RETRY_LIMIT);
    if (permanent) return;
    throw new Error("Belge analizi teknik nedenle tamamlanamadı.");
  }
});

const staleRunSweep = setInterval(() => {
  void (async () => {
    try {
      const staleRuns = await repository.staleRunningAnalyses(DOCUMENT_ANALYSIS_EXPIRE_SECONDS + 60);
      for (const run of staleRuns) {
        const job = run.backgroundJobId ? await boss.getJobById<{ analysisRunId: string }>("document-analysis", run.backgroundJobId) : null;
        if (job === null || job.state === "failed" || job.state === "cancelled") {
          await repository.failAnalysis(run.id, "Analiz işi zaman aşımına uğradı.", false);
        }
      }
    } catch (error) {
      const name = error instanceof Error ? error.name : "UnknownError";
      console.error(JSON.stringify({ event: "stale_analysis_sweep_failed", errorName: name }));
    }
  })();
}, 30_000);
staleRunSweep.unref();

const close = async () => { clearInterval(staleRunSweep); await boss.stop(); await pool.end(); };
process.once("SIGINT", () => { void close(); });
process.once("SIGTERM", () => { void close(); });
