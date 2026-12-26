import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { reconcileApplications } from "./application-review-worker.js";
import { createDatabase } from "./database.js";
import { PostgresDocumentsRepository } from "./documents-repository.js";

const url = process.env.TEST_DATABASE_URL;
const student = "00000000-0000-4000-8000-000000000621";
const department = "00000000-0000-4000-8000-000000000611";
const term = "00000000-0000-4000-8000-000000000701";
const policy = "00000000-0000-4000-8000-000000000721";
const rules = "00000000-0000-4000-8000-000000000733";

async function createSubmittedAppWithoutAnalysis(pool: ReturnType<typeof createDatabase>["pool"]) {
  const applicationId = randomUUID();
  const documentId = randomUUID();
  const objectId = randomUUID();
  const versionId = randomUUID();
  const checksum = "b".repeat(64);

  await pool.query(
    `INSERT INTO internship_applications
      (id,student_id,department_id,term_id,policy_version_id,rule_set_version_id,internship_type,status,submitted_at)
     VALUES($1,$2,$3,$4,$5,$6,'zorunlu_yaz','GONDERILDI',now())`,
    [applicationId, student, department, term, policy, rules],
  );
  await pool.query(
    "INSERT INTO documents(id,application_id,application_document_type) VALUES($1,$2,'EK-1')",
    [documentId, applicationId],
  );
  await pool.query(
    "INSERT INTO storage_objects(id,bucket,storage_key,checksum,byte_size) VALUES($1,'synthetic',$2,$3,1)",
    [objectId, objectId, checksum],
  );
  await pool.query(
    `INSERT INTO document_versions
      (id,document_id,version_number,storage_object_id,sha256,document_type,mime_type,byte_size,file_name_safe,scan_status,uploaded_by_user_id)
     VALUES($1,$2,1,$3,$4,'pdf','application/pdf',1,'synthetic.pdf','clean',$5)`,
    [versionId, documentId, objectId, checksum, student],
  );
  await pool.query("UPDATE documents SET current_version_id=$2 WHERE id=$1", [documentId, versionId]);

  return { applicationId, documentId, versionId };
}

describe.skipIf(!url)("application review worker PostgreSQL", () => {
  it("reconcileApplications auto_submit etiketini disabled ve mock modda doğru yazar; disabled kayıp iş failed olunca etiket korunur", async () => {
    const { pool } = createDatabase(url!);
    const previousMode = process.env.AI_PROVIDER_MODE;
    const previousModelId = process.env.AI_CHAT_MODEL_ID;
    try {
      const name = (await pool.query("SELECT current_database() AS name")).rows[0]?.name as string;
      if (!name.startsWith("stajz_test_")) throw new Error("Test veritabanı gerekli.");

      const docs = new PostgresDocumentsRepository(pool);

      // 1) disabled mode: queued auto_submit run and lost-job failed run must stay disabled
      const disabledApp = await createSubmittedAppWithoutAnalysis(pool);
      process.env.AI_PROVIDER_MODE = "disabled";
      delete process.env.AI_CHAT_MODEL_ID;

      await reconcileApplications(pool);

      const disabledQueued = await pool.query(
        "SELECT id,trigger_kind,status,ai_execution FROM analysis_runs WHERE document_version_id=$1",
        [disabledApp.versionId],
      );
      expect(disabledQueued.rows).toHaveLength(1);
      const disabledRun = disabledQueued.rows[0] as {
        id: string;
        trigger_kind: string;
        status: string;
        ai_execution: Record<string, unknown>;
      };
      expect(disabledRun.trigger_kind).toBe("auto_submit");
      expect(disabledRun.status).toBe("queued");
      expect(disabledRun.ai_execution).toEqual({
        mode: "disabled",
        isMock: false,
        providerId: null,
        modelId: null,
        modelVersion: null,
        taskProfileId: "document-analysis",
        taskProfileVersion: "1",
      });

      await pool.query(
        "UPDATE analysis_runs SET status='running',started_at=now() WHERE id=$1",
        [disabledRun.id],
      );
      await docs.failAnalysis(disabledRun.id, "Analiz işi kesildi.", false);

      const disabledFailed = await pool.query(
        "SELECT status,ai_execution FROM analysis_runs WHERE id=$1",
        [disabledRun.id],
      );
      expect(disabledFailed.rows[0]).toEqual({
        status: "failed",
        ai_execution: {
          mode: "disabled",
          isMock: false,
          providerId: null,
          modelId: null,
          modelVersion: null,
          taskProfileId: "document-analysis",
          taskProfileVersion: "1",
        },
      });

      // 2) mock mode: queued auto_submit run must be labeled mock
      const mockApp = await createSubmittedAppWithoutAnalysis(pool);
      process.env.AI_PROVIDER_MODE = "mock";
      process.env.AI_CHAT_MODEL_ID = "stajz-mock-grounded-v1";

      await reconcileApplications(pool);

      const mockQueued = await pool.query(
        "SELECT trigger_kind,status,ai_execution FROM analysis_runs WHERE document_version_id=$1",
        [mockApp.versionId],
      );
      expect(mockQueued.rows).toHaveLength(1);
      expect(mockQueued.rows[0]).toEqual({
        trigger_kind: "auto_submit",
        status: "queued",
        ai_execution: {
          mode: "mock",
          isMock: true,
          providerId: "stajz-mock",
          modelId: "stajz-mock-grounded-v1",
          modelVersion: "mock-1.0",
          taskProfileId: "document-analysis",
          taskProfileVersion: "1",
        },
      });
    } finally {
      if (previousMode === undefined) delete process.env.AI_PROVIDER_MODE;
      else process.env.AI_PROVIDER_MODE = previousMode;
      if (previousModelId === undefined) delete process.env.AI_CHAT_MODEL_ID;
      else process.env.AI_CHAT_MODEL_ID = previousModelId;
      await pool.end();
    }
  });
});
