import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { LocalDocumentStorage } from "@stajz/adapter-documents";
import { createDatabase, PostgresDocumentsRepository, PostgresIdentityRepository, reconcileApplications, PgBossDocumentAnalysisQueue } from "@stajz/postgres";
import { ScenarioIdentityProvider } from "@stajz/identity";
import { buildSyntheticPdf } from "../../../../packages/adapters/documents/src/test-helpers.js";
import { PgBoss } from "pg-boss";
import { describe, expect, it } from "vitest";
import { buildApiApp } from "../app.js";
import { createInternshipRoutes } from "./internships.js";
import { createDocumentRoutes } from "./documents.js";
import { createCommissionRoutes } from "./commission.js";
import { createNotificationRoutes } from "./notifications.js";

function cookie(headers: Record<string,unknown>, name: string) {
  const raw = headers["set-cookie"];
  const entry = (Array.isArray(raw) ? raw : [raw]).find(v => typeof v === "string" && v.startsWith(name+"="));
  if (typeof entry !== "string") throw new Error("Cookie missing");
  return entry.split(";")[0]!;
}
describe.skipIf(!process.env.TEST_DATABASE_URL)("komisyon ve bildirimler PostgreSQL", () => {
  it("[AC-02-S1, AC-02-S2, AC-03-S2, AC-05-S2] komisyon akışını, insan incelemesini ve iç not gizliliğini doğrular", async () => {
    const db = createDatabase(process.env.TEST_DATABASE_URL!);
    const name = (await db.pool.query("SELECT current_database() AS name")).rows[0].name as string;
    if (!name.startsWith("stajz_test_")) { await db.pool.end(); throw new Error("Test veritabanı gerekli."); }
    const dir = await mkdtemp(join(process.cwd(),".g09-test-"));
    const docs = new PostgresDocumentsRepository(db.pool);
    const identity = new PostgresIdentityRepository(db.db);
    const app = buildApiApp({ config:{nodeEnv:"test",host:"127.0.0.1",port:0,appOrigin:"http://127.0.0.1:5211",
      demoScenariosEnabled:true,sessionCookieName:"stajz_session",sessionCookieSecure:false,sessionTtlSeconds:3600,logLevel:"silent"},
      identityRepository:identity,identityProvider:new ScenarioIdentityProvider(identity),routeModules:[
        createInternshipRoutes(db,{ read:id => docs.readiness(id),readMany:ids => docs.readinessMany(ids),analysisJobs:id => docs.analysisJobsForApplication(id) }),
        createDocumentRoutes(db,{ storage:new LocalDocumentStorage(dir),scanner:{ async scan() { return "clean"; } },
          queue:{ async enqueue(id) { return "test-"+id; } } }),
        createCommissionRoutes(db),createNotificationRoutes(db),
      ] });
    async function login(handle:string) {
      const csrf = await app.inject({method:"GET",url:"/api/v1/auth/csrf"});
      const r = await app.inject({method:"POST",url:"/api/v1/auth/login",headers:{cookie:cookie(csrf.headers,"stajz_login_csrf"),
        "x-csrf-token":csrf.json().csrfToken},payload:{accountHandle:handle}});
      expect(r.statusCode).toBe(200);
      return { cookie:cookie(r.headers,"stajz_session"),csrf:r.json().csrfToken as string };
    }
    try {
      const student = await login("student-a"), commission = await login("commission-a"),
        other = await login("commission-b"), studentB = await login("student-b"), admin = await login("demo-admin");
      type Session = typeof student;
      const headers = (s:Session,key?:string) => ({ cookie:s.cookie,"x-csrf-token":s.csrf, ...(key ? {"idempotency-key":key} : {}) });
      const call = (method:"GET"|"POST"|"PATCH",path:string,s:Session,body?:object,key?:string) =>
        app.inject({method,url:"/api/v1"+path,headers:headers(s,key),...(body ? {payload:body} : {})});
      const draft = await call("POST","/applications",student,{termId:"00000000-0000-4000-8000-000000000701",
        internshipType:"zorunlu_yaz",companyDraft:{name:"Sentetik "+randomUUID()},plannedStartDate:"2027-07-01",plannedEndDate:"2027-07-30"},randomUUID());
      expect(draft.statusCode).toBe(201);
      const id = draft.json().id as string, base = "/applications/"+id, review = "/commission/applications/"+id;
      async function upload(type:string,docId?:string) {
        const boundary = "g09-"+randomUUID();
        const bytes = buildSyntheticPdf({pages:[[{text:"Sentetik belge",x:60,y:700}]]});
        const fields = { applicationDocumentType:type,...(docId ? {documentId:docId} : {}) };
        const chunks = Object.entries(fields).map(([k,v]) => Buffer.from("--"+boundary+"\r\nContent-Disposition: form-data; name=\""+k+"\"\r\n\r\n"+v+"\r\n"));
        chunks.push(Buffer.from("--"+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="test.pdf"\r\nContent-Type: application/pdf\r\n\r\n'),
          Buffer.from(bytes),Buffer.from("\r\n--"+boundary+"--\r\n"));
        const r = await app.inject({method:"POST",url:"/api/v1"+base+"/documents",headers:{...headers(student,randomUUID()),
          "content-type":"multipart/form-data; boundary="+boundary},payload:Buffer.concat(chunks)});
        expect(r.statusCode,r.body).toBe(202);
        return r.json() as { documentId:string;versionId:string;analysisRunId:string;analysisJobId:string };
      }
      const old = await upload("EK-1");
      const first = await upload("EK-1",old.documentId);
      const second = await upload("DESTEKLEYICI");
      const submitted = await call("POST",base+"/submit",student,{expectedVersion:1,acknowledgeAiWarnings:true},randomUUID());
      expect(submitted.statusCode,submitted.body).toBe(200);
      const boss = new PgBoss({ connectionString:process.env.TEST_DATABASE_URL! });
      boss.on("error", () => {});
      await boss.start();
      try {
        await boss.createQueue("document-analysis");
        const queue = new PgBossDocumentAnalysisQueue(boss,db.pool);
        const jobs = await Promise.all(Array.from({length:8},() => queue.enqueue(first.analysisRunId)));
        expect(new Set(jobs).size).toBe(1);
        expect((await db.pool.query("SELECT count(*)::int AS n FROM pgboss.job WHERE singleton_key=$1 AND state IN ('created','retry','active')",[first.analysisRunId])).rows[0].n).toBe(1);
        for (const state of ["retry","active","created"]) {
          await db.pool.query("UPDATE pgboss.job SET state=$2 WHERE id=$1",[jobs[0],state]);
          expect(await queue.enqueue(first.analysisRunId)).toBe(jobs[0]);
        }
        await db.pool.query("UPDATE pgboss.job SET state='cancelled' WHERE id=$1",[jobs[0]]);
        expect(await queue.enqueue(first.analysisRunId)).not.toBe(jobs[0]);
        await db.pool.query(`CREATE FUNCTION g09_fail_t04() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.application_id='${id}'::uuid AND NEW.transition_id='T04' THEN RAISE EXCEPTION 'synthetic'; END IF; RETURN NEW; END $$`);
        await db.pool.query("CREATE TRIGGER g09_fail_t04 BEFORE INSERT ON application_status_events FOR EACH ROW EXECUTE FUNCTION g09_fail_t04()");
        try {
          await reconcileApplications(db.pool);
          expect((await db.pool.query("SELECT status FROM internship_applications WHERE id=$1",[id])).rows[0].status).toBe("GONDERILDI");
        } finally {
          await db.pool.query("DROP TRIGGER g09_fail_t04 ON application_status_events");
          await db.pool.query("DROP FUNCTION g09_fail_t04()");
        }
      } finally { await boss.stop(); }
      await reconcileApplications(db.pool);
      const state = async () => (await db.pool.query("SELECT status,version FROM internship_applications WHERE id=$1",[id])).rows[0] as {status:string;version:number};
      expect((await state()).status).toBe("ON_INCELEMEDE");
      const attempt1 = await docs.beginAnalysisAttempt(first.analysisRunId,first.analysisJobId);
      const attempt2 = await docs.beginAnalysisAttempt(first.analysisRunId,first.analysisJobId);
      expect(attempt1).not.toBe(attempt2);
      await docs.failAnalysis(first.analysisRunId,"Eski çalışma",false,attempt1!);
      await docs.completeAnalysis(first.analysisRunId,[],false,attempt1!);
      expect((await db.pool.query("SELECT status FROM analysis_runs WHERE id=$1",[first.analysisRunId])).rows[0].status).toBe("running");
      await docs.completeAnalysis(first.analysisRunId,[{id:randomUUID(),ruleId:"CODE-WARN",ruleVersion:"1",
        document:{id:first.documentId,type:"pdf",version:2},status:"issue",sourceType:"deterministic_rule",blocksSubmission:false,
        explanation:"Sentetik uyarı",location:{kind:"document"}},{id:randomUUID(),ruleId:"AI-UNCERTAIN",ruleVersion:"1",
        document:{id:first.documentId,type:"pdf",version:2},status:"uncertain",sourceType:"ai",blocksSubmission:false,
        explanation:"Sentetik belirsiz",location:{kind:"document"}}],true,attempt2!);
      const warningReadiness = await docs.readiness(id);
      expect(warningReadiness).toMatchObject({blockingIssuesCount:0,aiWarningsCount:1,blocksSubmission:false});
      const warningFindings = await call("GET",base+"/findings",student);
      expect(warningFindings.json()).toMatchObject({blockingIssues:[],aiWarnings:[{ruleId:"CODE-WARN",sourceType:"deterministic_rule",blocksSubmission:false}]});
      await docs.beginAnalysis(second.analysisRunId,second.analysisJobId);
      await docs.beginAnalysis(old.analysisRunId,old.analysisJobId);
      await docs.completeAnalysis(old.analysisRunId,[],false);
      await reconcileApplications(db.pool);
      expect((await state()).status).toBe("ON_INCELEMEDE");
      await docs.failAnalysis(second.analysisRunId,"Sentetik teknik hata");
      const otherDraft = await call("POST","/applications",studentB,{termId:"00000000-0000-4000-8000-000000000701",
        internshipType:"zorunlu_yaz",companyDraft:{name:"Sentetik diğer "+randomUUID()},plannedStartDate:"2027-07-01",plannedEndDate:"2027-07-30"},randomUUID());
      const otherId = otherDraft.json().id;
      await db.pool.query("UPDATE internship_applications SET status='ON_INCELEMEDE',submitted_at=now() WHERE id=$1",[otherId]);
      await db.pool.query(`CREATE FUNCTION g09_fail_t05() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.application_id='${id}'::uuid AND NEW.transition_id='T05' THEN RAISE EXCEPTION 'synthetic'; END IF; RETURN NEW; END $$`);
      await db.pool.query("CREATE TRIGGER g09_fail_t05 BEFORE INSERT ON application_status_events FOR EACH ROW EXECUTE FUNCTION g09_fail_t05()");
      try {
        await reconcileApplications(db.pool);
        expect((await state()).status).toBe("ON_INCELEMEDE");
        expect((await db.pool.query("SELECT status FROM internship_applications WHERE id=$1",[otherId])).rows[0].status).toBe("KOMISYON_INCELEMESINDE");
      } finally {
        await db.pool.query("DROP TRIGGER g09_fail_t05 ON application_status_events");
        await db.pool.query("DROP FUNCTION g09_fail_t05()");
      }
      await reconcileApplications(db.pool);
      const ready = await state();
      expect(ready.status).toBe("KOMISYON_INCELEMESINDE");
      const warningQueue = await call("GET","/commission/applications?hasAiWarning=true",commission);
      expect(warningQueue.json().items.map((item:{id:string}) => item.id)).toContain(id);
      const withoutWarnings = await call("GET","/commission/applications?hasAiWarning=false",commission);
      expect(withoutWarnings.json().items.map((item:{id:string}) => item.id)).not.toContain(id);
      const t05 = await db.pool.query(`SELECT n.body FROM notifications n JOIN application_status_events e ON e.id=n.status_event_id
        JOIN users u ON u.id=n.recipient_user_id JOIN role_assignments r ON r.user_id=u.id
        WHERE e.application_id=$1 AND e.transition_id='T05' AND r.role='commission'`,[id]);
      expect(t05.rows.length).toBeGreaterThan(0);
      for (const row of t05.rows) {
        expect(row.body).toContain("Uyarı: 1");
        expect(row.body).toContain("Belirsiz: 1");
        expect(row.body).toContain("Teknik hata: 1");
        expect(row.body).toContain("Sentetik ");
      }
      await reconcileApplications(db.pool);
      const retry = await call("POST","/document-versions/"+second.versionId+"/analysis-jobs",commission,
        {forceRerun:true,reason:"retry_after_error"},randomUUID());
      expect(retry.statusCode,retry.body).toBe(202);
      expect(retry.json()).toMatchObject({runNumber:2,triggerKind:"manual_retry"});
      const history = await call("GET","/documents/"+second.documentId+"/versions",commission);
      expect(history.json().items[0].analysisStatus).toBe("queued");
      await docs.beginAnalysis(retry.json().analysisRunId,retry.json().jobId);
      await docs.completeAnalysis(retry.json().analysisRunId,[],false);
      const system = await db.pool.query("SELECT transition_id,actor_role,actor_user_id FROM application_status_events WHERE application_id=$1 AND actor_role='system' ORDER BY transition_id",[id]);
      expect(system.rows).toEqual([{transition_id:"T04",actor_role:"system",actor_user_id:null},{transition_id:"T05",actor_role:"system",actor_user_id:null}]);
      expect((await call("GET","/commission/applications",student)).statusCode).toBe(403);
      expect((await call("GET",review+"/decisions",admin)).statusCode).toBe(403);
      expect((await call("GET",review+"/decisions",other)).statusCode).toBe(404);
      expect((await call("GET","/commission/applications?departmentId=00000000-0000-4000-8000-000000000611",other)).statusCode).toBe(403);
      const versions = [{documentId:first.documentId,versionId:first.versionId},{documentId:second.documentId,versionId:second.versionId}];
      const revision = {expectedVersion:ready.version,expectedDocumentVersions:versions,reason:"Alanı düzeltin",
        internalNote:"GİZLİ-SENTETİK",items:[{ruleId:"AI-WARN",documentVersionId:first.versionId,note:"Alanı kontrol edin"}]};
      expect((await call("POST",review+"/request-revision",student,revision,randomUUID())).statusCode).toBe(403);
      expect((await call("POST",review+"/request-revision",other,revision,randomUUID())).statusCode).toBe(404);
      const mismatch = await call("POST",review+"/request-revision",commission,{...revision,expectedDocumentVersions:versions.slice(0,1)},randomUUID());
      expect(mismatch.statusCode).toBe(409); expect(mismatch.json().error.code).toBe("DOCUMENT_VERSION_MISMATCH");
      expect((await call("POST",review+"/request-revision",commission,{...revision,reason:" "},randomUUID())).statusCode).toBe(422);
      const csrf = await app.inject({method:"POST",url:"/api/v1"+review+"/request-revision",headers:{cookie:commission.cookie,"idempotency-key":randomUUID()},payload:revision});
      expect(csrf.statusCode).toBe(403);
      // Bildirim yazımı hata verirse karar ve durum dahil tüm yazılar geri alınır.
      await db.pool.query(`CREATE FUNCTION g09_fail_notification() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.target_id='${id}'::uuid AND NEW.event_type='T06' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$`);
      await db.pool.query("CREATE TRIGGER g09_fail_notification BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION g09_fail_notification()");
      try {
        expect((await call("POST",review+"/request-revision",commission,revision,randomUUID())).statusCode).toBe(500);
        expect(await state()).toEqual(ready);
        expect((await db.pool.query("SELECT count(*)::int AS n FROM review_decisions WHERE application_id=$1",[id])).rows[0].n).toBe(0);
      } finally {
        await db.pool.query("DROP TRIGGER g09_fail_notification ON notifications");
        await db.pool.query("DROP FUNCTION g09_fail_notification()");
      }
      const key = randomUUID();
      const result = await call("POST",review+"/request-revision",commission,revision,key);
      expect(result.statusCode,result.body).toBe(200);
      const replay = await call("POST",review+"/request-revision",commission,revision,key);
      expect(replay.headers["idempotent-replayed"]).toBe("true"); expect(replay.json()).toEqual(result.json());
      expect((await call("POST",review+"/request-revision",commission,{...revision,reason:"Başka"},key)).statusCode).toBe(409);
      const visible = await call("GET",base,student);
      expect(visible.json().latestDecision).toMatchObject({reason:"Alanı düzeltin",items:[{note:"Alanı kontrol edin"}]});
      for (const path of [base,base+"/events","/notifications"]) expect((await call("GET",path,student)).body).not.toContain("GİZLİ-SENTETİK");
      expect((await call("GET",review+"/decisions",commission)).body).toContain("GİZLİ-SENTETİK");
      expect((await call("GET","/notifications",studentB)).body).not.toContain(id);
      const notifications = await call("GET","/notifications?limit=100",student);
      const note = notifications.json().items.find((n:{eventType:string;targetId:string}) => n.eventType === "T06" && n.targetId === id);
      expect(note).toBeTruthy();
      expect((await call("PATCH","/notifications/"+note.id+"/read",studentB)).statusCode).toBe(404);
      expect((await call("PATCH","/notifications/"+note.id+"/read",student)).statusCode).toBe(200);
      expect((await db.pool.query("SELECT count(*)::int AS n FROM notifications WHERE status_event_id IN (SELECT id FROM application_status_events WHERE application_id=$1 AND transition_id='T06')",[id])).rows[0].n).toBe(1);
      for (const table of ["review_decisions","review_decision_document_versions","review_revision_items"])
        await expect(db.pool.query("DELETE FROM "+table)).rejects.toThrow();
      const newDoc = await upload("EK-1",first.documentId);
      await docs.beginAnalysis(newDoc.analysisRunId,newDoc.analysisJobId);
      await docs.completeAnalysis(newDoc.analysisRunId,[],false);
      const resubmit = await call("POST",base+"/submit",student,{expectedVersion:result.json().version},randomUUID());
      expect(resubmit.statusCode,resubmit.body).toBe(200);
      await reconcileApplications(db.pool); await reconcileApplications(db.pool);
      const final = await state();
      expect(final.status).toBe("KOMISYON_INCELEMESINDE");
      const current = [{documentId:first.documentId,versionId:newDoc.versionId},versions[1]!];
      const stale = await call("POST",review+"/decision",commission,{expectedVersion:final.version,expectedDocumentVersions:versions,decision:"approve"},randomUUID());
      expect(stale.json().error.code).toBe("DOCUMENT_VERSION_MISMATCH");
      const decisions = await Promise.all(["approve","reject"].map(decision => call("POST",review+"/decision",commission,
        {expectedVersion:final.version,expectedDocumentVersions:current,decision,reason:"Akademik gerekçe"},randomUUID())));
      expect(decisions.map(r => r.statusCode).sort()).toEqual([200,409]);
      expect((await db.pool.query("SELECT count(*)::int AS n FROM review_decisions WHERE application_id=$1",[id])).rows[0].n).toBe(2);
      const finalized = await call("POST","/document-versions/"+newDoc.versionId+"/analysis-jobs",commission,
        {forceRerun:true,reason:"model_profile_change"},randomUUID());
      expect(finalized.statusCode).toBe(409); expect(finalized.json().error.code).toBe("APPLICATION_FINALIZED");
      const events = await db.pool.query("SELECT transition_id,count(*)::int AS n FROM application_status_events WHERE application_id=$1 GROUP BY transition_id",[id]);
      expect(events.rows.filter(e => e.transition_id === "T05")[0].n).toBe(2);
      expect(events.rows.filter(e => ["T09","T10"].includes(e.transition_id))).toHaveLength(1);
    } finally { await app.close(); await db.pool.end(); await rm(dir,{recursive:true,force:true}); }
  },60000);
});
