import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createDatabase } from "./database.js";
import { PostgresDocumentChecklistPort } from "./chat-document-checklist.js";

const url = process.env.TEST_DATABASE_URL;
const student = "00000000-0000-4000-8000-000000000621";
const other = "00000000-0000-4000-8000-000000000623";
const department = "00000000-0000-4000-8000-000000000611";
const term = "00000000-0000-4000-8000-000000000701";
const policy = "00000000-0000-4000-8000-000000000721";
const rules = "00000000-0000-4000-8000-000000000733";

describe.skipIf(!url)("chat belge kontrolü PostgreSQL", () => {
  it("sahiplik, kapsam, güncel sürüm ve son terminal bulguları uygular", async () => {
    const { pool } = createDatabase(url!);
    try {
      const name = (await pool.query("SELECT current_database() AS name")).rows[0]?.name as string;
      if (!name.startsWith("stajz_test_")) throw new Error("Test veritabanı gerekli.");
      const app = randomUUID(), doc = randomUUID();
      await pool.query(`INSERT INTO internship_applications
        (id,student_id,department_id,term_id,policy_version_id,rule_set_version_id,internship_type,status)
        VALUES($1,$2,$3,$4,$5,$6,'zorunlu_yaz','TASLAK')`, [app,student,department,term,policy,rules]);
      const port = new PostgresDocumentChecklistPort(pool);
      const scope = { studentUserId: student, departmentId: department, termId: term, applicationId: app };
      const read = () => port.getMyDocumentChecklist(scope);
      expect(await port.getMyDocumentChecklist({ ...scope, studentUserId: other })).toEqual({ status: "no_application" });
      expect(await port.getMyDocumentChecklist({ ...scope, departmentId: "00000000-0000-4000-8000-000000000612" })).toEqual({ status: "no_application" });
      expect(await port.getMyDocumentChecklist({ ...scope, termId: randomUUID() })).toEqual({ status: "no_application" });
      expect(await port.getMyDocumentChecklist({ ...scope, applicationId: randomUUID() })).toEqual({ status: "no_application" });
      expect(await read()).toMatchObject({ status: "available", items: [
        { documentType: "DESTEKLEYICI", required: false, uploaded: false },
        { documentType: "EK-1", required: true, uploaded: false },
      ] });
      await pool.query("INSERT INTO documents(id,application_id,application_document_type) VALUES($1,$2,'EK-1')", [doc,app]);
      async function version(number: number) {
        const object = randomUUID(), id = randomUUID();
        await pool.query("INSERT INTO storage_objects(id,bucket,storage_key,checksum,byte_size) VALUES($1,'synthetic',$2,$3,1)", [object,object,"a".repeat(64)]);
        await pool.query(`INSERT INTO document_versions(id,document_id,version_number,storage_object_id,sha256,document_type,mime_type,byte_size,file_name_safe,scan_status,uploaded_by_user_id)
          VALUES($1,$2,$3,$4,$5,'pdf','application/pdf',1,'synthetic.pdf','clean',$6)`, [id,doc,number,object,"a".repeat(64),student]);
        await pool.query("UPDATE documents SET current_version_id=$2 WHERE id=$1", [doc,id]);
        return id;
      }
      async function run(versionId: string, number: number, status: string) {
        const id = randomUUID(), active = status === "queued" || status === "running";
        await pool.query(`INSERT INTO analysis_runs(id,document_version_id,rule_set_version_id,policy_version_id,analysis_profile_version,run_number,trigger_kind,status,is_active,is_latest_for_version,ai_execution)
          VALUES($1,$2,$3,$4,1,$5,'manual_retry',$6,$7,$8,'{}'::jsonb)`, [id,versionId,rules,policy,number,status,active,!active]);
        return id;
      }
      async function finding(runId: string, versionId: string, status: string, source: string, blocks: boolean) {
        await pool.query(`INSERT INTO findings(id,analysis_run_id,document_version_id,rule_id,rule_version,status,source_type,blocks_submission,explanation,ai_execution)
          VALUES($1,$2,$3,$4,'1',$5,$6,$7,'Sentetik bulgu',$8::jsonb)`, [randomUUID(),runId,versionId,randomUUID(),status,source,blocks,source === "ai" ? "{}" : null]);
      }
      const v1 = await version(1);
      const first = await run(v1,1,"completed");
      await finding(first,v1,"issue","deterministic_rule",true);
      await finding(first,v1,"issue","deterministic_rule",false);
      await finding(first,v1,"issue","ai",false);
      await finding(first,v1,"uncertain","ai",false);
      const ek = async () => {
        const result = await read();
        if (result.status !== "available") throw new Error(result.status);
        return result.items.find(item => item.documentType === "EK-1")!;
      };
      expect(await ek()).toMatchObject({ uploaded: true, currentVersionNumber: 1, analysisStatus: "completed", blockingIssuesCount: 1, aiWarningsCount: 2, uncertainCount: 1 });
      await run(v1,2,"queued");
      expect(await ek()).toMatchObject({ analysisStatus: "queued", blockingIssuesCount: 1 });
      await pool.query("UPDATE analysis_runs SET status='failed',is_active=false,is_latest_for_version=false WHERE document_version_id=$1 AND run_number=2", [v1]);
      await pool.query("UPDATE analysis_runs SET is_latest_for_version=false WHERE id=$1", [first]);
      await pool.query("UPDATE analysis_runs SET is_latest_for_version=true WHERE document_version_id=$1 AND run_number=2", [v1]);
      expect(await ek()).toMatchObject({ analysisStatus: "failed", blockingIssuesCount: 0, technicalErrorCount: 1 });
      await pool.query("UPDATE document_versions SET is_current=false WHERE id=$1", [v1]);
      const v2 = await version(2);
      expect(await ek()).toMatchObject({ currentVersionNumber: 2, analysisStatus: null, blockingIssuesCount: 0, technicalErrorCount: 0 });
      await run(v2,1,"running");
      expect(await ek()).toMatchObject({ analysisStatus: "running", blockingIssuesCount: 0 });
      expect(JSON.stringify(await read())).not.toMatch(/synthetic\.pdf|storage|Sentetik bulgu/);
    } finally { await pool.end(); }
  });
});
