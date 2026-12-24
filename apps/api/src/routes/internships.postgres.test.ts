import { randomUUID } from "node:crypto";
import { createDatabase, PostgresIdentityRepository } from "@stajz/postgres";
import { ScenarioIdentityProvider } from "@stajz/identity";
import { describe, expect, it } from "vitest";
import { buildApiApp } from "../app.js";
import { createInternshipRoutes } from "./internships.js";

const url = process.env.TEST_DATABASE_URL;
const suite = describe.skipIf(!url);
function cookie(headers: Record<string, unknown>, name: string) {
  const raw = headers["set-cookie"];
  const values = Array.isArray(raw) ? raw : [raw];
  const entry = values.find(v => typeof v === "string" && v.startsWith(name + "="));
  if (typeof entry !== "string") throw new Error("Cookie missing");
  return entry.split(";")[0]!;
}
async function login(app: ReturnType<typeof buildApiApp>, accountHandle: string) {
  const csrf = await app.inject({method:"GET",url:"/api/v1/auth/csrf"});
  const response = await app.inject({method:"POST",url:"/api/v1/auth/login",
    headers:{cookie:cookie(csrf.headers,"stajz_login_csrf"),"x-csrf-token":csrf.json().csrfToken as string},payload:{accountHandle}});
  expect(response.statusCode).toBe(200);
  return { cookie:cookie(response.headers,"stajz_session"), csrf:response.json().csrfToken as string };
}
suite("başvuru API ve PostgreSQL", () => {
  it("[AC-04-S1, AC-04-S2] AI uyarısıyla tekrar güvenli gönderim ve kesin engelin API'de reddini doğrular", async () => {
    if (!url) return;
    const db = createDatabase(url);
    const name = (await db.pool.query("SELECT current_database() AS name")).rows[0].name as string;
    if (!name.startsWith("stajz_test_")) { await db.pool.end(); throw new Error("Test veritabanı gerekli."); }
    const identityRepository = new PostgresIdentityRepository(db.db);
    const app = buildApiApp({ config:{nodeEnv:"test",host:"127.0.0.1",port:3101,appOrigin:"http://127.0.0.1:5201",
      demoScenariosEnabled:true,sessionCookieName:"stajz_session",sessionCookieSecure:false,sessionTtlSeconds:3600,logLevel:"silent"},
      identityRepository, identityProvider:new ScenarioIdentityProvider(identityRepository), routeModules:[createInternshipRoutes(db)] });
    try {
      const a = await login(app,"student-a"); const b = await login(app,"student-b");
      const commission = await login(app,"commission-a"); const otherCommission = await login(app,"commission-b");
      const admin = await login(app,"demo-admin");
      const headers = (s: typeof a, key?: string) => ({cookie:s.cookie,"x-csrf-token":s.csrf,
        origin:"http://127.0.0.1:5201", ...(key ? {"idempotency-key":key} : {})});
      const inject = (method: "GET"|"POST"|"PATCH", path: string, h: Record<string,string>, payload?: object) =>
        app.inject({method,url:"/api/v1"+path,headers:h,...(payload ? {payload} : {})});
      expect((await inject("GET","/applications",{})).statusCode).toBe(401);
      expect((await inject("GET","/students/me/profile",headers(a))).headers["cache-control"]).toBe("no-store");
      expect((await inject("GET","/applications",headers(admin))).statusCode).toBe(403);
      const input = {termId:"00000000-0000-4000-8000-000000000701",internshipType:"zorunlu_yaz",
        companyDraft:{name:"Sentetik Firma"},plannedStartDate:"2027-07-01",plannedEndDate:"2027-07-30"};
      expect((await inject("POST","/applications",headers(a,randomUUID()),{...input,plannedStartDate:"0000-01-01"})).statusCode).toBe(422);
      const missingId = randomUUID();
      const missingHandle = "missing-" + missingId;
      await db.pool.query("INSERT INTO users(id,account_handle,display_name,is_synthetic) VALUES($1,$2,'Sentetik',$3)",[missingId,missingHandle,true]);
      await db.pool.query("INSERT INTO role_assignments(id,user_id,role,department_id) VALUES($1,$2,'student',$3)",
        [randomUUID(),missingId,"00000000-0000-4000-8000-000000000611"]);
      try {
        const missing = await login(app,missingHandle);
        const missingProfile = await inject("GET","/students/me/profile",headers(missing));
        expect(missingProfile.statusCode).toBe(404);
        expect(missingProfile.json().error.code).toBe("STUDENT_PROFILE_MISSING");
      } finally {
        // Oturum denetim kaydı kullanıcıya bağlı kalır; senaryo listesinden rolü çıkarılır.
        await db.pool.query("DELETE FROM role_assignments WHERE user_id=$1",[missingId]);
      }
      const profile = await inject("GET","/students/me/profile",headers(a));
      const profileVersion = profile.json().version as number;
      expect(profile.json().deadlineSummary).toMatchObject({dueDate:"2027-05-14",isPublished:true});
      expect((await inject("PATCH","/students/me/profile",headers(a),{expectedVersion:profileVersion,phone:"0000000000"})).statusCode).toBe(200);
      expect((await inject("PATCH","/students/me/profile",headers(a),{expectedVersion:profileVersion,phone:null})).json().error.code).toBe("VERSION_CONFLICT");
      expect((await inject("PATCH","/students/me/profile",headers(a),{expectedVersion:profileVersion+1,departmentId:"x"})).statusCode).toBe(400);
      const profileNul = await inject("PATCH", "/students/me/profile", headers(a), { expectedVersion: profileVersion + 1, phone: "0555\u0000123" });
      expect(profileNul.statusCode).toBe(400);
      expect(profileNul.json().error.code).toBe("INVALID_INPUT");
      const appNul = await inject("POST", "/applications", headers(a, randomUUID()), { ...input, companyDraft: { name: "Firma\u0000A" } });
      expect(appNul.statusCode).toBe(400);
      expect(appNul.json().error.code).toBe("INVALID_INPUT");
      const key = randomUUID();
      expect((await inject("POST","/applications",{cookie:a.cookie},input)).statusCode).toBe(403);
      expect((await inject("POST","/applications",{...headers(a,key),origin:"https://other.example"},input)).statusCode).toBe(403);
      expect((await inject("POST","/applications",headers(a,key),{...input,studentId:"x",departmentId:"x"})).statusCode).toBe(400);
      const responses = await Promise.all([1,2].map(() => inject("POST","/applications",headers(a,key),input)));
      expect(responses.map(r => r.statusCode)).toEqual([201,201]);
      const id = responses[0]!.json().id as string;
      expect(responses[1]!.json().id).toBe(id);
      expect(responses.filter(r => r.headers["idempotent-replayed"] === "true")).toHaveLength(1);
      const replay = await inject("POST","/applications",headers(a,key),input);
      expect(replay.headers["idempotent-replayed"]).toBe("true");
      expect((await inject("POST","/applications",headers(a,key),{...input,internshipType:"other"})).json().error.code).toBe("IDEMPOTENCY_KEY_REUSED");
      const path = "/applications/"+id;
      for (const [method,suffix,body] of [
        ["GET","",undefined],["GET","/events",undefined],["PATCH","",{expectedVersion:1}],
        ["POST","/submit",{expectedVersion:1}],["POST","/cancel",{expectedVersion:1}],
      ] as const) {
        const r = await inject(method,path+suffix,headers(b,randomUUID()),body);
        expect(r.statusCode).toBe(404);
        expect(r.body).not.toContain(id);
      }
      expect((await inject("GET",path,headers(commission))).statusCode).toBe(404);
      expect((await inject("GET",path,headers(otherCommission))).statusCode).toBe(404);
      expect((await inject("GET",path,headers(admin))).statusCode).toBe(403);
      expect((await inject("GET","/applications",headers(b))).json().items.some((x: {id:string}) => x.id === id)).toBe(false);
      const edit = await inject("PATCH",path,headers(a),{expectedVersion:1,companyDraft:{name:"Yeni Sentetik Firma"}});
      expect(edit.statusCode).toBe(200); expect(edit.json().version).toBe(2);
      expect((await inject("PATCH",path,headers(a),{expectedVersion:1})).json().error.code).toBe("VERSION_CONFLICT");
      const submit = await inject("POST",path+"/submit",headers(a,randomUUID()),{expectedVersion:2});
      expect(submit.statusCode).toBe(422); expect(submit.json().error.code).toBe("DOCUMENTS_REQUIRED");
      expect((await inject("GET",path,headers(a))).json().status).toBe("TASLAK");
      const cancelKey = randomUUID();
      const cancelled = await inject("POST",path+"/cancel",headers(a,cancelKey),{expectedVersion:2});
      expect(cancelled.statusCode).toBe(200); expect(cancelled.json().status).toBe("IPTAL_EDILDI");
      expect((await inject("POST",path+"/cancel",headers(a,cancelKey),{expectedVersion:2})).headers["idempotent-replayed"]).toBe("true");
      expect((await inject("POST",path+"/cancel",headers(a,randomUUID()),{expectedVersion:3})).json().error.code).toBe("INVALID_STATE_TRANSITION");
      const events = await inject("GET",path+"/events?limit=2",headers(a));
      expect(events.json().hasMore).toBe(true);
      const rest = await inject("GET",path+"/events?limit=2&cursor="+events.json().nextCursor,headers(a));
      expect([...events.json().items,...rest.json().items].map((e: {transitionId:string}) => e.transitionId).sort()).toEqual(["T00","T01","T03"]);
      for (const sql of ["UPDATE application_status_events SET reason=NULL","DELETE FROM application_status_events","TRUNCATE application_status_events"]) {
        await expect(db.pool.query(sql)).rejects.toThrow();
      }
      const audit = await db.pool.query("SELECT action,metadata FROM audit_events WHERE target_id=$1",[id]);
      expect(audit.rows).toEqual([{action:"application.cancelled",metadata:{}}]);
      // Komisyonun gönderilmiş kayıt erişimi için sentetik durum fikstürü.
      const second = await inject("POST","/applications",headers(a,randomUUID()),input);
      const secondId = second.json().id as string;
      await db.pool.query("UPDATE internship_applications SET status='GONDERILDI', submitted_at=now() WHERE id=$1",[secondId]);
      expect((await inject("GET","/applications/"+secondId,headers(commission))).statusCode).toBe(200);
      expect((await inject("GET","/applications/"+secondId,headers(otherCommission))).statusCode).toBe(404);
      expect((await inject("GET","/applications/"+secondId,headers(commission))).json().deadlineSummary)
        .toMatchObject({dueDate:"2027-05-14",isPublished:true});
      const evidenceApp = buildApiApp({
        config:{nodeEnv:"test",host:"127.0.0.1",port:3101,appOrigin:"http://127.0.0.1:5201",
          demoScenariosEnabled:true,sessionCookieName:"stajz_session",sessionCookieSecure:false,sessionTtlSeconds:3600,logLevel:"silent"},
        identityRepository, identityProvider:new ScenarioIdentityProvider(identityRepository),
        routeModules:[createInternshipRoutes(db, { async read() {
          return { documentsSummary:[], documentsReady:true, blocksSubmission:false, blockingIssuesCount:0,
            aiWarningsCount:1, uncertainCount:1, technicalErrorCount:1 };
        } })],
      });
      try {
        const draft = await evidenceApp.inject({method:"POST",url:"/api/v1/applications",headers:headers(a,randomUUID()),payload:input});
        expect(draft.statusCode).toBe(201);
        const draftId = draft.json().id as string;
        const submitPath = "/api/v1/applications/"+draftId+"/submit";
        const submitted = await evidenceApp.inject({method:"POST",url:submitPath,headers:headers(a,randomUUID()),
          payload:{expectedVersion:1,studentNote:"İlk not",acknowledgeAiWarnings:true}});
        expect(submitted.statusCode).toBe(200);
        expect(submitted.json()).toMatchObject({status:"GONDERILDI",version:2,analysisJobs:[],aiWarningsCount:1});
        const detailPath = "/api/v1/applications/"+draftId;
        const detail = await evidenceApp.inject({method:"GET",url:detailPath,headers:headers(a)});
        expect(detail.json().aiWarningAcknowledgedAt).toEqual(expect.any(String));
        await db.pool.query("UPDATE internship_applications SET status='DUZELTME_ISTENDI',version=3 WHERE id=$1",[draftId]);
        const resubmitted = await evidenceApp.inject({method:"POST",url:submitPath,headers:headers(a,randomUUID()),
          payload:{expectedVersion:3,studentNote:"İkinci not",acknowledgeAiWarnings:false}});
        expect(resubmitted.statusCode).toBe(200);
        expect((await evidenceApp.inject({method:"GET",url:detailPath,headers:headers(a)})).json().aiWarningAcknowledgedAt).toBeNull();
        const history = await db.pool.query("SELECT transition_id,reason FROM application_status_events WHERE application_id=$1 ORDER BY transition_id",[draftId]);
        expect(history.rows.map(r => r.transition_id)).toEqual(["T00","T02","T08"]);
        expect(history.rows.slice(1).map(r => r.reason)).toEqual(["İlk not","İkinci not"]);
        const audits = await db.pool.query("SELECT action,metadata FROM audit_events WHERE target_id=$1",[draftId]);
        expect(audits.rows).toEqual([{action:"application.submitted",metadata:{}},{action:"application.submitted",metadata:{}}]);
      } finally { await evidenceApp.close(); }
      const blockingApp = buildApiApp({
        config:{nodeEnv:"test",host:"127.0.0.1",port:3101,appOrigin:"http://127.0.0.1:5201",
          demoScenariosEnabled:true,sessionCookieName:"stajz_session",sessionCookieSecure:false,sessionTtlSeconds:3600,logLevel:"silent"},
        identityRepository, identityProvider:new ScenarioIdentityProvider(identityRepository),
        routeModules:[createInternshipRoutes(db, { async read() {
          return { documentsSummary:[], documentsReady:true, blocksSubmission:true, blockingIssuesCount:1,
            aiWarningsCount:1, uncertainCount:0, technicalErrorCount:0 };
        } })],
      });
      try {
        const blockedDraft = await blockingApp.inject({method:"POST",url:"/api/v1/applications",headers:headers(a,randomUUID()),payload:input});
        expect(blockedDraft.statusCode).toBe(201);
        const blockedId = blockedDraft.json().id as string;
        const blockedSubmit = await blockingApp.inject({method:"POST",url:`/api/v1/applications/${blockedId}/submit`,
          headers:headers(a,randomUUID()),payload:{expectedVersion:1,acknowledgeAiWarnings:true}});
        expect(blockedSubmit.statusCode).toBe(422);
        expect(blockedSubmit.json().error.code).toBe("SUBMISSION_BLOCKED");
        expect((await blockingApp.inject({method:"GET",url:`/api/v1/applications/${blockedId}`,headers:headers(a)})).json())
          .toMatchObject({status:"TASLAK",canSubmit:false,blockingIssuesCount:1,aiWarningsCount:1});
      } finally { await blockingApp.close(); }
      const isolatedType = "zorunlu_yaz_" + randomUUID().slice(0, 8);
      const originalBinding = randomUUID();
      const replacement = randomUUID();
      await db.pool.query(
        `INSERT INTO rule_set_versions(id,policy_version_id,department_id,term_id,internship_type,version,status,accepted_document_types,source_ref)
         VALUES($1,'00000000-0000-4000-8000-000000000721','00000000-0000-4000-8000-000000000611','00000000-0000-4000-8000-000000000701',$2,1,'active','{pdf,jpeg,png,docx,xlsx}','Test yalıtımlı profil')`,
        [originalBinding, isolatedType],
      );
      try {
        const isolatedInput = { ...input, internshipType: isolatedType };
        const boundApp = await inject("POST", "/applications", headers(a, randomUUID()), isolatedInput);
        expect(boundApp.statusCode).toBe(201);
        const boundAppId = boundApp.json().id as string;
        expect(boundApp.json().ruleSetVersionId).toBe(originalBinding);
        await db.pool.query("UPDATE rule_set_versions SET status='archived', revision=revision+1 WHERE id=$1", [originalBinding]);
        await db.pool.query(
          `INSERT INTO rule_set_versions(id,policy_version_id,department_id,term_id,internship_type,version,status,accepted_document_types,source_ref)
           SELECT $2,policy_version_id,department_id,term_id,internship_type,version+1,'active',accepted_document_types,source_ref
           FROM rule_set_versions WHERE id=$1`,
          [originalBinding, replacement],
        );
        expect((await inject("GET", "/applications/" + boundAppId, headers(a))).json().ruleSetVersionId).toBe(originalBinding);
        const newer = await inject("POST", "/applications", headers(a, randomUUID()), isolatedInput);
        expect(newer.statusCode).toBe(201);
        expect(newer.json().ruleSetVersionId).toBe(replacement);
      } finally {
        await db.pool.query("UPDATE rule_set_versions SET status='archived', revision=revision+1 WHERE id IN ($1,$2) AND status='active'", [originalBinding, replacement]);
      }
    } finally { await app.close(); await db.pool.end(); }
  });
});
