import { describe, expect, it } from "vitest";
import type { Application, ApplicationStatus } from "@stajz/contracts";
import { InternshipsService, InternshipFailure, transition, type DocumentReadiness, type EventInput, type InternshipsTransaction } from "./index.js";

const actor = { userId: "student", roles: ["student" as const], assignedDepartmentIds: [], studentDepartmentId: "department" };
const ready: DocumentReadiness = { documentsSummary: [], documentsReady: true, blocksSubmission: false,
  blockingIssuesCount: 0, aiWarningsCount: 2, uncertainCount: 1, technicalErrorCount: 1 };
function fixture(evidence = ready) {
  let app: Application | null = null;
  const events: EventInput[] = [];
  const audits: string[] = [];
  const tx: InternshipsTransaction = {
    async profile(id) { return id === "student" ? { userId:id, departmentId:"department", studentNumber:"S1", fullName:"Sentetik",
      contactEmail:"student@example.invalid", phone:null, activeTermId:"term", version:1 } : null; },
    async updateProfile() { return null; },
    async internshipTypes() { return ["summer"]; },
    async binding(department, term, type) { return department === "department" && term === "term" && type === "summer" ?
      { policyVersionId:"policy", ruleSetVersionId:"rules" } : null; },
    async application(id) { return app?.id === id ? structuredClone(app) : null; },
    async insertApplication(a) { app = structuredClone(a); },
    async updateApplication(a, version) { if (app?.version !== version) return false; app = structuredClone(a); return true; },
    async event(e) { events.push(e); },
    async events() { return { items: [], nextCursor:null, hasMore:false }; },
    async list() { return { items: app ? [app] : [], nextCursor:null, hasMore:false }; },
    async deadline() { return { dueDate:null, isPublished:false }; },
    async audit(_a, action) { audits.push(action); },
  };
  return { tx, events, audits, service:new InternshipsService({ async read() { return evidence; } }),
    force(status: ApplicationStatus) { if (app) app.status = status; }, current:() => app };
}
const input = { termId:"term", internshipType:"summer", companyDraft:{name:"Sentetik Firma"},
  plannedStartDate:"2027-07-01", plannedEndDate:"2027-07-30" };
describe("başvuru durumları", () => {
  it("PostgreSQL için sıfır yılı reddeder", async () => {
    const f = fixture();
    await expect(f.service.create(f.tx,actor,{...input,plannedStartDate:"0000-01-01"}))
      .rejects.toMatchObject({status:422,code:"INVALID_FIELDS",fields:["plannedStartDate"]});
  });
  it("profili tanımlanmamış öğrenciye ayrı hata verir", async () => {
    const f = fixture();
    await expect(f.service.profile(f.tx,{...actor,userId:"missing"}))
      .rejects.toMatchObject({status:404,code:"STUDENT_PROFILE_MISSING"});
  });
  it("gönderim notunu ve yalnız bu gönderimin AI onayını kaydeder", async () => {
    const f = fixture();
    const app = await f.service.create(f.tx,actor,input);
    await f.service.submit(f.tx,actor,app.id,1,true,"request","İlk not");
    expect(f.current()).toMatchObject({aiWarningAcknowledgedAt:expect.any(String)});
    expect(f.events.at(-1)).toMatchObject({transitionId:"T02",reason:"İlk not"});
    f.force("DUZELTME_ISTENDI");
    await f.service.submit(f.tx,actor,app.id,2,false,"request","İkinci not");
    expect(f.current()).toMatchObject({aiWarningAcknowledgedAt:null});
    expect(f.events.at(-1)).toMatchObject({transitionId:"T08",reason:"İkinci not"});
  });
  it("yalnız tanımlı geçişleri kabul eder", () => {
    const allowed: [ApplicationStatus | null, string, ApplicationStatus][] = [
      [null,"T00","TASLAK"],["TASLAK","T01","TASLAK"],["TASLAK","T02","GONDERILDI"],
      ["TASLAK","T03","IPTAL_EDILDI"],["DUZELTME_ISTENDI","T07","DUZELTME_ISTENDI"],
      ["DUZELTME_ISTENDI","T08","GONDERILDI"],["DUZELTME_ISTENDI","T12","IPTAL_EDILDI"],
      ["GONDERILDI","T04","ON_INCELEMEDE"],["ON_INCELEMEDE","T05","KOMISYON_INCELEMESINDE"],
      ["KOMISYON_INCELEMESINDE","T06","DUZELTME_ISTENDI"],["KOMISYON_INCELEMESINDE","T09","ONAYLANDI"],
      ["KOMISYON_INCELEMESINDE","T10","REDDEDILDI"],["KOMISYON_INCELEMESINDE","T11","IPTAL_EDILDI"]];
    const statuses: (ApplicationStatus | null)[] = [null,"TASLAK","GONDERILDI","ON_INCELEMEDE",
      "KOMISYON_INCELEMESINDE","DUZELTME_ISTENDI","ONAYLANDI","REDDEDILDI","IPTAL_EDILDI"];
    for (const status of statuses) for (const id of ["T00","T01","T02","T03","T04","T05","T06","T07","T08","T09","T10","T11","T12","unknown"]) {
      const match = allowed.find(([from,key]) => from === status && key === id);
      if (match) expect(transition(status,id)).toBe(match[2]);
      else expect(() => transition(status,id)).toThrowError(InternshipFailure);
    }
  });
  it.each(["TASLAK","DUZELTME_ISTENDI"] as const)("AI uyarılarıyla %s gönderilir", async status => {
    const f = fixture();
    const app = await f.service.create(f.tx,actor,input);
    f.force(status);
    const updated = await f.service.update(f.tx,actor,app.id,{expectedVersion:1});
    const result = await f.service.submit(f.tx,actor,app.id,updated.version,true,"request");
    expect(result.status).toBe("GONDERILDI");
    expect(f.events.map(e => e.transitionId)).toEqual(["T00",status === "TASLAK" ? "T01" : "T07",status === "TASLAK" ? "T02" : "T08"]);
    expect(f.audits).toEqual(["application.submitted"]);
    expect(result.analysisJobs).toEqual([]);
  });
  it.each([
    [{ ...ready, blocksSubmission:true }, "SUBMISSION_BLOCKED"],
    [{ ...ready, documentsReady:false }, "DOCUMENTS_REQUIRED"],
  ])("kesin engelde taslağı korur", async (evidence, code) => {
    const f = fixture(evidence);
    const app = await f.service.create(f.tx,actor,input);
    await expect(f.service.submit(f.tx,actor,app.id,1,false,"request")).rejects.toMatchObject({status:422,code});
    expect(f.current()?.status).toBe("TASLAK");
    expect(f.events).toHaveLength(1);
  });
  it("alanları, tarihleri, sürümü ve sahipliği denetler", async () => {
    const f = fixture();
    const app = await f.service.create(f.tx,actor,{ termId:"term",internshipType:"summer" });
    await expect(f.service.submit(f.tx,actor,app.id,1,false,"request")).rejects.toMatchObject({
      status:422,fields:["companyDraft.name","plannedStartDate","plannedEndDate"] });
    await expect(f.service.update(f.tx,actor,app.id,{expectedVersion:1,plannedStartDate:"2027-07-30",plannedEndDate:"2027-07-01"}))
      .rejects.toMatchObject({status:422});
    await expect(f.service.update(f.tx,actor,app.id,{expectedVersion:2})).rejects.toMatchObject({code:"VERSION_CONFLICT"});
    await expect(f.service.detail(f.tx,{...actor,userId:"other"},app.id)).rejects.toMatchObject({status:404});
    await expect(f.service.detail(f.tx,{userId:"commission",roles:["commission"],assignedDepartmentIds:["department"]},app.id))
      .rejects.toMatchObject({status:404});
    await expect(f.service.detail(f.tx,{userId:"admin",roles:["admin"],assignedDepartmentIds:[]},app.id)).rejects.toMatchObject({status:403});
    await expect(f.service.create(f.tx,actor,{...input,internshipType:"unknown"})).rejects.toMatchObject({status:422});
    await f.service.cancel(f.tx,actor,app.id,1,undefined,"request");
    expect(f.events.at(-1)?.transitionId).toBe("T03");
  });
  it("düzeltme iptali T12 olur", async () => {
    const f = fixture(); const app = await f.service.create(f.tx,actor,input);
    f.force("DUZELTME_ISTENDI");
    await f.service.cancel(f.tx,actor,app.id,1,undefined,"request");
    expect(f.events.at(-1)?.transitionId).toBe("T12");
  });
});
