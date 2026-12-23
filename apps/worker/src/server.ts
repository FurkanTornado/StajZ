import "dotenv/config";
import { PgBoss } from "pg-boss";
import { createDocumentStorage } from "@stajz/adapter-documents";
import { createMockAiTaskProfiles, createMockOcrPort, createMockStructuredExtractionPort, createMockVisionReviewPort, verifyDocument } from "@stajz/documents";
import { createDatabase, PostgresDocumentsRepository } from "@stajz/postgres";
import type { DocumentType } from "@stajz/contracts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL zorunludur.");
const { pool } = createDatabase(databaseUrl);
const repository = new PostgresDocumentsRepository(pool);
const storage = createDocumentStorage(process.env);
const boss = new PgBoss({ connectionString: databaseUrl });

await boss.start();
await boss.createQueue("document-analysis", { retryLimit: 3, retryDelay: 5, retryBackoff: true });
await boss.work<{ analysisRunId: string }>("document-analysis", { batchSize: 1 }, async (jobs) => {
  const job = jobs[0];
  if (!job) return;
  const runId = job.data.analysisRunId as string | undefined;
  if (!runId || !(await repository.beginAnalysis(runId, job.id))) return;
  try {
    const input = await repository.analysisInput(runId);
    if (!input) { await repository.failAnalysis(runId, "Analiz kaydı bulunamadı."); return; }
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
      await repository.failAnalysis(runId, "Belge güvenli okuyucuda doğrulanamadı.");
      return;
    }
    await repository.completeAnalysis(runId, result.findings, result.summary.requiresHumanReview);
  } catch {
    await repository.failAnalysis(runId, "Belge analizi teknik nedenle tamamlanamadı.");
    throw new Error("Belge analizi teknik nedenle tamamlanamadı.");
  }
});

const close = async () => { await boss.stop(); await pool.end(); };
process.once("SIGINT", () => { void close(); });
process.once("SIGTERM", () => { void close(); });
