import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { evaluateRule } from "../../../packages/modules/rules/src/index.js";
import { createDatabase, PostgresDocumentsRepository } from "@stajz/postgres";
import { createWorkerRuleContext } from "./rule-context.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const suite = describe.skipIf(databaseUrl === undefined)("worker rule context with PostgreSQL analysis input", () => {
  it("uses the bound v2 profile and calendar for the source acceptance examples", async () => {
    const database = createDatabase(databaseUrl!, "stajz_ek1_worker_context_test");
    const dbName = (await database.pool.query("SELECT current_database() AS name")).rows[0]?.name as string;
    expect(dbName).toMatch(/^stajz_test_/);
    const client = await database.pool.connect();
    const userId = randomUUID();
    const applicationId = randomUUID();
    const objectId = randomUUID();
    const documentId = randomUUID();
    const documentVersionId = randomUUID();
    const analysisRunId = randomUUID();
    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO users(id, account_handle, display_name, is_synthetic) VALUES($1,$2,'EK1 worker test',true)", [userId, `ek1-worker-${userId}`]);
      await client.query(`INSERT INTO student_profiles(user_id, department_id, student_number, contact_email)
        VALUES($1,'00000000-0000-4000-8000-000000000611',$2,'ek1-worker@example.invalid')`, [userId, `EK1-${userId}`]);
      await client.query(`INSERT INTO internship_applications(id, student_id, department_id, term_id, policy_version_id,
        rule_set_version_id, internship_type, status) VALUES($1,$2,'00000000-0000-4000-8000-000000000611',
        '00000000-0000-4000-8000-000000000701','00000000-0000-4000-8000-000000000721',
        '00000000-0000-4000-8000-000000000735','zorunlu_yaz','TASLAK')`, [applicationId, userId]);
      await client.query(`INSERT INTO storage_objects(id, bucket, storage_key, checksum, byte_size)
        VALUES($1,'local',$2,$3,1)`, [objectId, `ek1-worker/${objectId}`, "a".repeat(64)]);
      await client.query(`INSERT INTO documents(id, application_id, application_document_type) VALUES($1,$2,'EK-1')`, [documentId, applicationId]);
      await client.query(`INSERT INTO document_versions(id, document_id, version_number, storage_object_id, sha256,
        document_type, mime_type, byte_size, file_name_safe, scan_status, uploaded_by_user_id)
        VALUES($1,$2,1,$3,$4,'pdf','application/pdf',1,'ek1.pdf','clean',$5)`,
      [documentVersionId, documentId, objectId, "b".repeat(64), userId]);
      await client.query("UPDATE documents SET current_version_id=$2 WHERE id=$1", [documentId, documentVersionId]);
      await client.query(`INSERT INTO analysis_runs(id, document_version_id, rule_set_version_id, policy_version_id,
        analysis_profile_version, run_number, trigger_kind, status, ai_execution)
        VALUES($1,$2,'00000000-0000-4000-8000-000000000735','00000000-0000-4000-8000-000000000721',1,1,'auto_upload','queued',$3::jsonb)`,
      [analysisRunId, documentVersionId, JSON.stringify({ mode: "disabled", isMock: false, providerId: null, modelId: null,
        modelVersion: null, taskProfileId: "ek1-worker-context-test", taskProfileVersion: "1" })]);

      const transactionPool = { query: client.query.bind(client) } as unknown as ConstructorParameters<typeof PostgresDocumentsRepository>[0];
      const input = await new PostgresDocumentsRepository(transactionPool).analysisInput(analysisRunId);
      expect(input).not.toBeNull();
      const workerSource = await readFile(fileURLToPath(new URL("./server.ts", import.meta.url)), "utf8");
      expect(workerSource).toMatch(/ruleContext:\s*createWorkerRuleContext\(input\)/);
      const context = createWorkerRuleContext(input!, new Date("2026-07-09T12:00:00.000Z"));
      expect(context.profile).toMatchObject({ studentNumberFirstYear: 2015, studentNumberCode: "13709" });
      expect(context.calendar.isComplete).toBe(true);

      expect(evaluateRule("EK1-01", { values: { studentNumber: "201513709045" } }, context).status).toBe("pass");
      expect(evaluateRule("EK1-01", { values: { studentNumber: "201413709045" } }, context).status).toBe("issue");
      const evaluateInternship = (internshipStart: string, internshipEnd: string) => evaluateRule("EK1-26", {
        values: { internshipStart, internshipEnd, saturdayWork: "H", declaredInternshipDays: "20 gün" },
      }, context).status;
      expect(evaluateInternship("03.08.2026", "28.08.2026")).toBe("pass");
      expect(evaluateInternship("20.07.2026", "21.08.2026")).toBe("issue");
      expect(evaluateInternship("21.09.2026", "13.10.2026")).toBe("issue");
      expect(evaluateInternship("10.07.2023", "04.08.2023")).toBe("pass");
      expect(evaluateInternship("08.07.2024", "05.08.2024")).toBe("pass");
      expect(evaluateInternship("04.08.2025", "29.08.2025")).toBe("pass");
      expect(evaluateInternship("05.07.2027", "02.08.2027")).toBe("pass");
      expect(evaluateInternship("06.09.2027", "01.10.2027")).toBe("pass");
      expect(evaluateInternship("07.09.2027", "04.10.2027")).toBe("issue");
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await database.pool.end();
    }
  });
});
