import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalDocumentStorage } from "@stajz/adapter-documents";
import type { Finding } from "@stajz/contracts";
import { createDatabase, PostgresDocumentsRepository, PostgresIdentityRepository } from "@stajz/postgres";
import { ScenarioIdentityProvider } from "@stajz/identity";
import { buildSyntheticPdf } from "../../../../packages/adapters/documents/src/test-helpers.js";
import { describe, expect, it } from "vitest";
import { buildApiApp } from "../app.js";
import { createDocumentRoutes } from "./documents.js";
import { createInternshipRoutes } from "./internships.js";
import { createKnowledgeRoutes } from "./knowledge.js";

const url = process.env.TEST_DATABASE_URL;
const suite = describe.skipIf(!url);
function cookie(headers: Record<string, unknown>, name: string) {
  const raw = headers["set-cookie"];
  const values = Array.isArray(raw) ? raw : [raw];
  const entry = values.find(value => typeof value === "string" && value.startsWith(name + "="));
  if (typeof entry !== "string") throw new Error("Cookie missing");
  return entry.split(";")[0]!;
}
async function login(app: ReturnType<typeof buildApiApp>, accountHandle: string) {
  const csrf = await app.inject({ method: "GET", url: "/api/v1/auth/csrf" });
  const response = await app.inject({ method: "POST", url: "/api/v1/auth/login", headers: { cookie: cookie(csrf.headers,"stajz_login_csrf"), "x-csrf-token": csrf.json().csrfToken as string }, payload: { accountHandle } });
  expect(response.statusCode).toBe(200);
  return { cookie: cookie(response.headers,"stajz_session"), csrf: response.json().csrfToken as string };
}
function multipart(fields: Record<string,string>, filename: string, mime: string, bytes: Uint8Array) {
  const boundary = "stajz-" + randomUUID();
  const chunks: Buffer[] = [];
  for (const [name,value] of Object.entries(fields)) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`));
  chunks.push(Buffer.from(bytes));
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { boundary, payload: Buffer.concat(chunks) };
}

suite("belge API ve PostgreSQL", () => {
  it("yetkilendirir, sürümler, idempotent kuyruğa alır ve güvenli önizleme sunar", async () => {
    if (!url) return;
    const db = createDatabase(url);
    const dbName = (await db.pool.query("SELECT current_database() AS name")).rows[0]?.name as string;
    if (dbName !== "stajz_test_g08p02") { await db.pool.end(); throw new Error("Yalnız stajz_test_g08p02 kullanılabilir."); }
    const priorTestUsers = await db.pool.query("SELECT id FROM users WHERE display_name='Yeni Sentetik Öğrenci'");
    const priorIds = priorTestUsers.rows.map(row => row.id as string);
    if (priorIds.length) {
      await db.pool.query("DELETE FROM sessions WHERE user_id=ANY($1::uuid[])",[priorIds]);
      await db.pool.query("DELETE FROM student_profiles WHERE user_id=ANY($1::uuid[])",[priorIds]);
      await db.pool.query("DELETE FROM role_assignments WHERE user_id=ANY($1::uuid[])",[priorIds]);
      await db.pool.query("DELETE FROM users WHERE id=ANY($1::uuid[])",[priorIds]);
    }
    const directory = await mkdtemp(join(tmpdir(), "stajz-documents-test-"));
    const storage = new LocalDocumentStorage(directory);
    const identity = new PostgresIdentityRepository(db.db);
    const docs = new PostgresDocumentsRepository(db.pool);
    const jobIds: string[] = [];
    const queue = { async enqueue(runId: string) { const id = "test-job-" + runId; jobIds.push(id); return id; } };
    let infected = false;
    const knowledgeVersions: Array<{versionId:string;documentId:string}> = [];
    const draftProfiles: string[] = [];
    const app = buildApiApp({ config: { nodeEnv:"test",host:"127.0.0.1",port:3108,appOrigin:"http://127.0.0.1:5208",demoScenariosEnabled:true,
        sessionCookieName:"stajz_session",sessionCookieSecure:false,sessionTtlSeconds:3600,logLevel:"silent" }, identityRepository:identity,
      identityProvider:new ScenarioIdentityProvider(identity), routeModules:[
        createInternshipRoutes(db,{read:id => docs.readiness(id),readMany:ids => docs.readinessMany(ids)}),
        createDocumentRoutes(db,{storage,scanner:{async scan(){return infected ? "infected" : "clean";}},queue}),
        createKnowledgeRoutes(db,{storage,scanner:{async scan(){return infected ? "infected" : "clean";}}}),
      ] });
    try {
      const student = await login(app,"student-a");
      const otherStudent = await login(app,"student-b");
      const commission = await login(app,"commission-a");
      const otherCommission = await login(app,"commission-b");
      const admin = await login(app,"demo-admin");
      const headers = (session: typeof student, key?: string) => ({ cookie:session.cookie,"x-csrf-token":session.csrf,origin:"http://127.0.0.1:5208",...(key ? {"idempotency-key":key} : {}) });
      const input = { termId:"00000000-0000-4000-8000-000000000701", internshipType:"zorunlu_yaz", companyDraft:{name:"Sentetik belge testi " + randomUUID()}, plannedStartDate:"2027-07-01", plannedEndDate:"2027-07-30" };
      const newHandle = "student-" + randomUUID().slice(0,8);
      const studentNumber = "G08-" + randomUUID().slice(0,8);
      const userBody = { displayName:"Yeni Sentetik Öğrenci",accountHandle:newHandle,roles:["student"],assignedDepartmentIds:[],departmentId:"00000000-0000-4000-8000-000000000611",studentNumber,contactEmail:newHandle+"@example.invalid",isSynthetic:true };
      const userResponse = await app.inject({method:"POST",url:"/api/v1/admin/users",headers:headers(admin),payload:userBody});
      expect(userResponse.statusCode).toBe(201);
      const createdUserId = userResponse.json().id as string;
      expect((await db.pool.query("SELECT student_number,contact_email FROM student_profiles WHERE user_id=$1",[createdUserId])).rows[0]).toEqual({student_number:studentNumber,contact_email:userBody.contactEmail});
      const duplicateHandle = "student-" + randomUUID().slice(0,8);
      const duplicateUser = await app.inject({method:"POST",url:"/api/v1/admin/users",headers:headers(admin),payload:{...userBody,accountHandle:duplicateHandle}});
      expect(duplicateUser.statusCode).toBe(409);
      expect(duplicateUser.json().error.code).toBe("STUDENT_NUMBER_CONFLICT");
      expect((await db.pool.query("SELECT count(*)::int AS count FROM users WHERE account_handle=$1",[duplicateHandle])).rows[0]?.count).toBe(0);
      const profileCopy = await app.inject({method:"POST",url:"/api/v1/admin/rule-profiles",headers:headers(admin,randomUUID()),payload:{
        baseRuleSetVersionId:"00000000-0000-4000-8000-000000000731",policyVersionId:"00000000-0000-4000-8000-000000000721",
        departmentId:"00000000-0000-4000-8000-000000000611",termId:"00000000-0000-4000-8000-000000000701",
        internshipType:"synthetic-"+randomUUID().slice(0,8),acceptedDocumentTypes:["pdf","jpeg","png"],calendarRules:[],sourceRef:"Sentetik kopya testi" }});
      expect(profileCopy.statusCode).toBe(201);
      const copiedProfileId = profileCopy.json().ruleSetVersionId as string;
      draftProfiles.push(copiedProfileId);
      expect((await db.pool.query("SELECT application_document_type,required,accepted_formats FROM rule_set_document_types WHERE rule_set_version_id=$1 ORDER BY application_document_type",[copiedProfileId])).rows).toEqual([
        {application_document_type:"DESTEKLEYICI",required:false,accepted_formats:["pdf","jpeg","png","docx"]},
        {application_document_type:"EK-1",required:true,accepted_formats:["pdf","jpeg","png"]},
      ]);
      const knowledgeInput = { docType:"synthetic-guide", title:"Sentetik dosya rehberi", effectiveFrom:"2026-09-01", sourceRef:"SYNTHETIC-REFERENCE", status:"draft" };
      const knowledgeFile = multipart({metadata:JSON.stringify(knowledgeInput)},"guide.pdf","application/pdf",buildSyntheticPdf({pages:[[{text:"Section 1: Synthetic document upload example",x:60,y:700}]]}));
      const knowledgeResponse = await app.inject({method:"POST",url:"/api/v1/admin/knowledge/documents",headers:{...headers(admin),"content-type":`multipart/form-data; boundary=${knowledgeFile.boundary}`},payload:knowledgeFile.payload});
      expect(knowledgeResponse.statusCode).toBe(201);
      const knowledgeVersionId = knowledgeResponse.json().versionId as string;
      knowledgeVersions.push({versionId:knowledgeVersionId,documentId:knowledgeResponse.json().knowledgeDocId as string});
      const knowledgeStored = await db.pool.query("SELECT storage_object_id FROM knowledge_versions WHERE id=$1",[knowledgeVersionId]);
      expect(knowledgeStored.rows[0]?.storage_object_id).toBeTruthy();
      const knowledgeChunks = await db.pool.query("SELECT page_or_section_ref,content_text FROM knowledge_chunks WHERE knowledge_version_id=$1",[knowledgeVersionId]);
      expect(knowledgeChunks.rows[0]?.page_or_section_ref).toBe("Sayfa 1");
      expect(knowledgeChunks.rows[0]?.content_text).toContain("Synthetic document upload example");
      const unreadable = multipart({metadata:JSON.stringify({...knowledgeInput,title:"Sentetik okunamayan dosya",status:"published"})},"blank.pdf","application/pdf",buildSyntheticPdf({pages:[[]]}));
      const unreadableResponse = await app.inject({method:"POST",url:"/api/v1/admin/knowledge/documents",headers:{...headers(admin),"content-type":`multipart/form-data; boundary=${unreadable.boundary}`},payload:unreadable.payload});
      expect(unreadableResponse.statusCode).toBe(422);
      const created = await app.inject({method:"POST",url:"/api/v1/applications",headers:headers(student,randomUUID()),payload:input});
      expect(created.statusCode).toBe(201);
      const applicationId = created.json().id as string;
      const listPath = `/api/v1/applications/${applicationId}/documents`;
      const validPdf = buildSyntheticPdf({pages:[[{text:"Öğrenci adı: Sentetik Öğrenci",x:60,y:700}]]});
      const firstPayload = multipart({applicationDocumentType:"EK-1"},"ek1.pdf","application/pdf",validPdf);
      const uploadKey = randomUUID();
      const uploadPath = listPath;
      const upload = () => app.inject({method:"POST",url:uploadPath,headers:{...headers(student,uploadKey),"content-type":`multipart/form-data; boundary=${firstPayload.boundary}`},payload:firstPayload.payload});
      const retries = await Promise.all([upload(),upload()]);
      expect(retries.map(response => response.statusCode)).toEqual([202,202]);
      expect(retries[0]!.json().versionId).toBe(retries[1]!.json().versionId);
      expect(retries.filter(response => response.headers["idempotent-replayed"] === "true")).toHaveLength(1);
      expect(retries[0]!.json().analysisStatus).toBe("queued");
      expect(retries[0]!.json().analysisJobId).toBeTruthy();
      expect(JSON.stringify(retries[0]!.json()).toLowerCase()).not.toContain("storage_key");
      const documentId = retries[0]!.json().documentId as string;
      const versionId = retries[0]!.json().versionId as string;
      const firstRunId = retries[0]!.json().analysisRunId as string;
      const firstJobId = retries[0]!.json().analysisJobId as string;
      expect(await docs.beginAnalysis(firstRunId,firstJobId)).toBe(true);
      expect(await docs.beginAnalysis(firstRunId,firstJobId)).toBe(true);
      expect(await docs.beginAnalysis(firstRunId,"different-job-id")).toBe(false);
      const firstFinding: Finding = { id:randomUUID(),ruleId:"SYNTHETIC-01",ruleVersion:"1",document:{id:documentId,type:"pdf",version:1},
        status:"pass",sourceType:"deterministic_rule",blocksSubmission:false,explanation:"Sentetik ve deterministik analiz.",location:{kind:"document"} };
      await docs.completeAnalysis(firstRunId,[firstFinding],false);
      await docs.completeAnalysis(firstRunId,[firstFinding],false);
      expect((await db.pool.query("SELECT count(*)::int AS count FROM findings WHERE analysis_run_id=$1",[firstRunId])).rows[0]?.count).toBe(1);
      expect((await db.pool.query("SELECT count(*)::int AS count FROM evidence_locations WHERE document_version_id=$1",[versionId])).rows[0]?.count).toBe(1);
      const docsResponse = await app.inject({method:"GET",url:listPath,headers:headers(student)});
      expect(docsResponse.statusCode).toBe(200);
      expect(docsResponse.json().documentTypes).toContainEqual({applicationDocumentType:"EK-1",required:true,acceptedFormats:["pdf","jpeg","png"]});
      await expect(db.pool.query("UPDATE rule_set_document_types SET required=false WHERE rule_set_version_id=$1 AND application_document_type='EK-1'",[created.json().ruleSetVersionId])).rejects.toThrow();
      expect(docsResponse.json().items[0].versions).toHaveLength(1);
      expect((await app.inject({method:"GET",url:`/api/v1/documents/${documentId}/versions`,headers:headers(student)})).json().items[0]).toMatchObject({versionId,versionNumber:1,isCurrent:true});
      const preview = await app.inject({method:"GET",url:`/api/v1/document-versions/${versionId}/preview-content`,headers:headers(student)});
      expect(preview.statusCode).toBe(200);
      expect(preview.json()).toMatchObject({versionId,applicationDocumentType:"EK-1",contentKind:"pdf",safeContent:{kind:"pdf"}});
      const download = await app.inject({method:"GET",url:`/api/v1/document-versions/${versionId}/download`,headers:headers(student)});
      expect(download.statusCode).toBe(200);
      expect(download.headers["x-content-type-options"]).toBe("nosniff");
      expect(download.body.startsWith("%PDF-")).toBe(true);
      const analysisJobId = retries[0]!.json().analysisJobId as string;
      expect((await app.inject({method:"GET",url:`/api/v1/analysis-jobs/${analysisJobId}`,headers:headers(student)})).statusCode).toBe(200);
      expect((await app.inject({method:"GET",url:`/api/v1/document-versions/${versionId}/findings`,headers:headers(student)})).statusCode).toBe(200);
      expect((await app.inject({method:"GET",url:`/api/v1/applications/${applicationId}/findings`,headers:headers(student)})).statusCode).toBe(200);

      const nextA = multipart({applicationDocumentType:"EK-1",documentId},"ek1-v2.pdf","application/pdf",buildSyntheticPdf({pages:[[{text:"Sürüm iki",x:60,y:700}]]}));
      const nextB = multipart({applicationDocumentType:"EK-1",documentId},"ek1-v3.pdf","application/pdf",buildSyntheticPdf({pages:[[{text:"Sürüm üç",x:80,y:650}]]}));
      const concurrent = await Promise.all([nextA,nextB].map(file => app.inject({method:"POST",url:uploadPath,headers:{...headers(student,randomUUID()),"content-type":`multipart/form-data; boundary=${file.boundary}`},payload:file.payload})));
      expect(concurrent.map(response => response.statusCode)).toEqual([202,202]);
      expect(concurrent.map(response => response.json().versionNumber).sort()).toEqual([2,3]);
      const history = await app.inject({method:"GET",url:`/api/v1/documents/${documentId}/versions`,headers:headers(student)});
      expect(history.json().items.map((item: {versionNumber:number}) => item.versionNumber).sort()).toEqual([1,2,3]);
      expect(history.json().items.filter((item: {isCurrent:boolean}) => item.isCurrent)).toHaveLength(1);
      const currentVersionId = history.json().items.find((item: {isCurrent:boolean}) => item.isCurrent)?.versionId as string;
      await db.pool.query("UPDATE analysis_runs SET status='completed',is_active=false,completed_at=now() WHERE document_version_id=$1",[currentVersionId]);

      const rejected = multipart({applicationDocumentType:"EK-1"},"fake.doc","application/msword",validPdf);
      const rejectedResponse = await app.inject({method:"POST",url:uploadPath,headers:{...headers(student,randomUUID()),"content-type":`multipart/form-data; boundary=${rejected.boundary}`},payload:rejected.payload});
      expect(rejectedResponse.statusCode).toBe(415);
      const afterReject = await db.pool.query("SELECT count(*)::int AS count FROM document_versions WHERE document_id=$1",[documentId]);
      expect(afterReject.rows[0]?.count).toBe(3);
      infected = true;
      const infectedBytes = buildSyntheticPdf({pages:[[{text:"Tarama reddi",x:20,y:700}]]});
      const infectedPayload = multipart({applicationDocumentType:"EK-1",documentId},"ek1-infected.pdf","application/pdf",infectedBytes);
      const infectedResponse = await app.inject({method:"POST",url:uploadPath,headers:{...headers(student,randomUUID()),"content-type":`multipart/form-data; boundary=${infectedPayload.boundary}`},payload:infectedPayload.payload});
      expect(infectedResponse.statusCode).toBe(422);
      const noOrphanVersion = await db.pool.query("SELECT count(*)::int AS count FROM document_versions WHERE document_id=$1",[documentId]);
      expect(noOrphanVersion.rows[0]?.count).toBe(3);
      infected = false;
      const largePayload = multipart({applicationDocumentType:"EK-1",documentId},"too-large.pdf","application/pdf",Buffer.alloc(20 * 1024 * 1024 + 1));
      const largeResponse = await app.inject({method:"POST",url:uploadPath,headers:{...headers(student,randomUUID()),"content-type":`multipart/form-data; boundary=${largePayload.boundary}`},payload:largePayload.payload});
      expect(largeResponse.statusCode).toBe(413);
      expect((await db.pool.query("SELECT count(*)::int AS count FROM document_versions WHERE document_id=$1",[documentId])).rows[0]?.count).toBe(3);

      const storageDownApp = buildApiApp({ config: { nodeEnv:"test",host:"127.0.0.1",port:3110,appOrigin:"http://127.0.0.1:5208",demoScenariosEnabled:true,
          sessionCookieName:"stajz_session",sessionCookieSecure:false,sessionTtlSeconds:3600,logLevel:"silent" }, identityRepository:identity,
        identityProvider:new ScenarioIdentityProvider(identity), routeModules:[createDocumentRoutes(db,{storage:{async put(){throw new Error("storage down");},async get(){throw new Error("storage down");},async delete(){}},scanner:{async scan(){return "clean";}},queue})] });
      try {
        const storageSession = await login(storageDownApp,"student-a");
        const storageFailureFile = multipart({applicationDocumentType:"EK-1",documentId},"ek1-storage.pdf","application/pdf",buildSyntheticPdf({pages:[[{text:"Storage outage",x:20,y:700}]]}));
        const storageFailure = await storageDownApp.inject({method:"POST",url:uploadPath,headers:{...headers(storageSession,randomUUID()),"content-type":`multipart/form-data; boundary=${storageFailureFile.boundary}`},payload:storageFailureFile.payload});
        expect(storageFailure.statusCode).toBe(500);
        const afterStorageFailure = await db.pool.query("SELECT count(*)::int AS count FROM document_versions WHERE document_id=$1",[documentId]);
        expect(afterStorageFailure.rows[0]?.count).toBe(3);
      } finally { await storageDownApp.close(); }
      const submitted = await app.inject({method:"POST",url:`/api/v1/applications/${applicationId}/submit`,headers:headers(student,randomUUID()),payload:{expectedVersion:1}});
      expect(submitted.statusCode).toBe(200);
      expect(submitted.json().status).toBe("GONDERILDI");

      const accessPaths = [listPath,`/api/v1/documents/${documentId}/versions`,`/api/v1/document-versions/${versionId}/download`,
        `/api/v1/document-versions/${versionId}/preview-content`,`/api/v1/document-versions/${versionId}/analysis-jobs`,
        `/api/v1/analysis-jobs/${analysisJobId}`,`/api/v1/document-versions/${versionId}/findings`,`/api/v1/applications/${applicationId}/findings`];
      for (const path of accessPaths.filter(path => !path.endsWith("analysis-jobs") && !path.includes("/analysis-jobs/"))) {
        expect((await app.inject({method:"GET",url:path,headers:headers(otherStudent)})).statusCode).toBe(404);
        expect((await app.inject({method:"GET",url:path,headers:headers(otherCommission)})).statusCode).toBe(404);
        expect((await app.inject({method:"GET",url:path,headers:headers(admin)})).statusCode).toBe(403);
      }
      expect((await app.inject({method:"POST",url:`/api/v1/applications/${applicationId}/documents`,headers:headers(otherStudent,randomUUID())})).statusCode).toBe(404);
      expect((await app.inject({method:"POST",url:`/api/v1/applications/${applicationId}/documents`,headers:headers(otherCommission,randomUUID())})).statusCode).toBe(404);
      expect((await app.inject({method:"POST",url:`/api/v1/applications/${applicationId}/documents`,headers:headers(admin,randomUUID())})).statusCode).toBe(403);
      expect((await app.inject({method:"GET",url:listPath,headers:headers(commission)})).statusCode).toBe(200);
      expect((await app.inject({method:"GET",url:`/api/v1/applications/${randomUUID()}/documents`,headers:headers(student)})).statusCode).toBe(404);
      for (const session of [otherStudent,otherCommission,admin]) {
        const response = await app.inject({method:"GET",url:`/api/v1/analysis-jobs/${analysisJobId}`,headers:headers(session)});
        expect(response.statusCode).toBe(session === admin ? 403 : 404);
      }
      const analysisStart = `/api/v1/document-versions/${versionId}/analysis-jobs`;
      for (const session of [otherStudent,otherCommission,admin]) {
        const response = await app.inject({method:"POST",url:analysisStart,headers:headers(session,randomUUID()),payload:{}});
        expect(response.statusCode).toBe(session === admin ? 403 : 404);
      }
      expect(jobIds.length).toBeGreaterThanOrEqual(3);
    } finally {
      if (draftProfiles.length) {
        await db.pool.query("DELETE FROM rule_set_document_types WHERE rule_set_version_id=ANY($1::uuid[])",[draftProfiles]);
        await db.pool.query("DELETE FROM calendar_rules WHERE rule_set_version_id=ANY($1::uuid[])",[draftProfiles]);
        await db.pool.query("DELETE FROM rule_set_versions WHERE id=ANY($1::uuid[])",[draftProfiles]);
      }
      for (const knowledgeRecord of knowledgeVersions) {
        const versionId = knowledgeRecord.versionId;
        const file = await db.pool.query("SELECT storage_object_id,bucket,storage_key FROM knowledge_versions kv LEFT JOIN storage_objects so ON so.id=kv.storage_object_id WHERE kv.id=$1",[versionId]);
        await db.pool.query("DELETE FROM knowledge_chunks WHERE knowledge_version_id=$1",[versionId]);
        await db.pool.query("DELETE FROM knowledge_versions WHERE id=$1",[versionId]);
        await db.pool.query("DELETE FROM knowledge_documents WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM knowledge_versions WHERE knowledge_document_id=$1)",[knowledgeRecord.documentId]);
        if (file.rows[0]?.storage_object_id) {
          await db.pool.query("DELETE FROM storage_objects WHERE id=$1",[file.rows[0].storage_object_id]);
          await storage.delete({bucket:file.rows[0].bucket as string,key:file.rows[0].storage_key as string}).catch(() => undefined);
        }
      }
      const createdTestUsers = await db.pool.query("SELECT id FROM users WHERE display_name='Yeni Sentetik Öğrenci'");
      const userIds = createdTestUsers.rows.map(row => row.id as string);
      if (userIds.length) {
        await db.pool.query("DELETE FROM sessions WHERE user_id=ANY($1::uuid[])",[userIds]);
        await db.pool.query("DELETE FROM student_profiles WHERE user_id=ANY($1::uuid[])",[userIds]);
        await db.pool.query("DELETE FROM role_assignments WHERE user_id=ANY($1::uuid[])",[userIds]);
        await db.pool.query("DELETE FROM users WHERE id=ANY($1::uuid[])",[userIds]);
      }
      await app.close();
      await db.pool.end();
      await rm(directory,{recursive:true,force:true});
    }
  });
});
