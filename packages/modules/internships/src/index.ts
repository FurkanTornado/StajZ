import { randomUUID } from "node:crypto";
import type { ActorContext } from "@stajz/identity";
import { authorizeRecord, requireRole, type PolicyDecision } from "@stajz/identity";
import type { Application, ApplicationStatus, CompanyDraft, CreateApplication, DeadlineSummary, Page, StatusEvent, StudentProfile, UpdateApplication, UpdateProfile } from "@stajz/contracts";

export class InternshipFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly fields: string[] = []) {
    super(message);
  }
}
export type DocumentReadiness = {
  documentsSummary: unknown[]; documentsReady: boolean; blocksSubmission: boolean;
  blockingIssuesCount: number; aiWarningsCount: number; uncertainCount: number; technicalErrorCount: number;
};
export type SubmissionAnalysisJob = { documentId: string; documentVersionId: string; jobId: string | null; status: string; reused: boolean };
export interface SubmissionEvidencePort {
  read(applicationId: string): Promise<DocumentReadiness>;
  readInTransaction?(tx: InternshipsTransaction, applicationId: string): Promise<DocumentReadiness>;
  analysisJobsInTransaction?(tx: InternshipsTransaction, applicationId: string): Promise<SubmissionAnalysisJob[]>;
  readMany?(applicationIds: readonly string[]): Promise<Map<string, DocumentReadiness>>;
  analysisJobs?(applicationId: string): Promise<SubmissionAnalysisJob[]>;
}
export const pendingDocuments: SubmissionEvidencePort = {
  async read() {
    return { documentsSummary: [], documentsReady: false, blocksSubmission: false, blockingIssuesCount: 0,
      aiWarningsCount: 0, uncertainCount: 0, technicalErrorCount: 0 };
  },
};
export type InternshipActor = ActorContext & { studentDepartmentId?: string };
export type RuleBinding = { policyVersionId: string; ruleSetVersionId: string };
export type ApplicationFields = { company: CompanyDraft | null; plannedStartDate: string | null; plannedEndDate: string | null };
export function canSubmitApplication(
  application: Pick<Application, "status" | "company" | "plannedStartDate" | "plannedEndDate">,
  evidence: Pick<DocumentReadiness, "documentsReady" | "blocksSubmission">,
): boolean {
  return ["TASLAK", "DUZELTME_ISTENDI"].includes(application.status) && evidence.documentsReady && !evidence.blocksSubmission &&
    !!application.company?.name?.trim() && !!application.plannedStartDate && !!application.plannedEndDate;
}
export type EventInput = Omit<StatusEvent, "createdAt"> & { applicationId: string; actorUserId: string | null };
export type ListQuery = { limit: number; cursor?: string; status?: ApplicationStatus; termId?: string };
export interface InternshipsTransaction {
  profile(userId: string): Promise<StudentProfile | null>;
  updateProfile(userId: string, input: UpdateProfile): Promise<StudentProfile | null>;
  internshipTypes(departmentId: string, termId: string): Promise<string[]>;
  binding(departmentId: string, termId: string, internshipType: string): Promise<RuleBinding | null>;
  application(id: string, lock?: boolean): Promise<Application | null>;
  insertApplication(application: Application): Promise<void>;
  updateApplication(application: Application, expectedVersion: number): Promise<boolean>;
  event(event: EventInput): Promise<void>;
  events(id: string, query: ListQuery): Promise<Page<StatusEvent>>;
  list(userId: string, query: ListQuery): Promise<Page<Application>>;
  deadline(departmentId: string, termId: string): Promise<DeadlineSummary>;
  latestPublicDecision?(id: string): Promise<unknown>;
  audit(actor: ActorContext, action: string, application: Application, requestId: string): Promise<void>;
}
export interface InternshipsRepository {
  transaction<T>(work: (tx: InternshipsTransaction) => Promise<T>): Promise<T>;
}
const transitions: Record<string, { from: ApplicationStatus | null; to: ApplicationStatus }> = {
  T00: { from: null, to: "TASLAK" },
  T01: { from: "TASLAK", to: "TASLAK" },
  T02: { from: "TASLAK", to: "GONDERILDI" },
  T04: { from: "GONDERILDI", to: "ON_INCELEMEDE" },
  T05: { from: "ON_INCELEMEDE", to: "KOMISYON_INCELEMESINDE" },
  T06: { from: "KOMISYON_INCELEMESINDE", to: "DUZELTME_ISTENDI" },
  T09: { from: "KOMISYON_INCELEMESINDE", to: "ONAYLANDI" },
  T10: { from: "KOMISYON_INCELEMESINDE", to: "REDDEDILDI" },
  T11: { from: "KOMISYON_INCELEMESINDE", to: "IPTAL_EDILDI" },
  T03: { from: "TASLAK", to: "IPTAL_EDILDI" },
  T07: { from: "DUZELTME_ISTENDI", to: "DUZELTME_ISTENDI" },
  T08: { from: "DUZELTME_ISTENDI", to: "GONDERILDI" },
  T12: { from: "DUZELTME_ISTENDI", to: "IPTAL_EDILDI" },
};
export function transition(from: ApplicationStatus | null, id: string): ApplicationStatus {
  const rule = transitions[id];
  if (rule === undefined || rule.from !== from) throw new InternshipFailure(409, "INVALID_STATE_TRANSITION", "Bu işlem mevcut durumda yapılamaz.");
  return rule.to;
}
function policy(decision: PolicyDecision) {
  if (!decision.allowed) throw new InternshipFailure(decision.statusCode, decision.error.code.toUpperCase(), decision.error.message);
}
function student(actor: ActorContext) { policy(requireRole(actor, ["student"])); }
function notFound(): never { throw new InternshipFailure(404, "NOT_FOUND", "Kayıt bulunamadı."); }
function version(actual: number, expected: number) {
  if (actual !== expected) throw new InternshipFailure(409, "VERSION_CONFLICT", "Kayıt değişti. Yazdıklarınızı koruyarak yeniden yükleyin.");
}
function validDate(value: string | null | undefined, field: string) {
  if (value != null && (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value))
    throw new InternshipFailure(422, "INVALID_FIELDS", "Tarih geçersiz.", [field]);
}
function validateDates(fields: ApplicationFields) {
  validDate(fields.plannedStartDate, "plannedStartDate");
  validDate(fields.plannedEndDate, "plannedEndDate");
  if (fields.plannedStartDate && fields.plannedEndDate && fields.plannedEndDate < fields.plannedStartDate)
    throw new InternshipFailure(422, "INVALID_FIELDS", "Bitiş tarihi başlangıçtan önce olamaz.", ["plannedEndDate"]);
}
function fields(input: { companyDraft?: CompanyDraft; plannedStartDate?: string | null; plannedEndDate?: string | null }, current?: Application): ApplicationFields {
  return {
    company: input.companyDraft === undefined ? current?.company ?? null : { ...input.companyDraft },
    plannedStartDate: input.plannedStartDate === undefined ? current?.plannedStartDate ?? null : input.plannedStartDate,
    plannedEndDate: input.plannedEndDate === undefined ? current?.plannedEndDate ?? null : input.plannedEndDate,
  };
}
async function owned(tx: InternshipsTransaction, actor: ActorContext, id: string, lock = false) {
  student(actor);
  const app = await tx.application(id, lock);
  if (!app || app.studentId !== actor.userId) return notFound();
  policy(authorizeRecord({ ...actor, roles: ["student"] }, { ownerUserId: app.studentId, departmentId: app.departmentId }));
  return app;
}
async function record(tx: InternshipsTransaction, actor: ActorContext, app: Application, id: string, from: ApplicationStatus | null, reason?: string) {
  await tx.event({ id: randomUUID(), applicationId: app.id, transitionId: id, fromStatus: from,
    toStatus: app.status, actorUserId: actor.userId, actorRole: "student", reason: reason ?? null });
}
export class InternshipsService {
  constructor(private readonly evidence: SubmissionEvidencePort = pendingDocuments, private readonly now: () => Date = () => new Date()) {}
  async profile(tx: InternshipsTransaction, actor: ActorContext) {
    student(actor);
    const profile = await tx.profile(actor.userId);
    if (!profile) throw new InternshipFailure(404, "STUDENT_PROFILE_MISSING", "Öğrenci bilgileriniz henüz tanımlanmamış. Bölümünüzle iletişime geçin.");
    return profile;
  }
  async updateProfile(tx: InternshipsTransaction, actor: ActorContext, input: UpdateProfile) {
    const profile = await this.profile(tx, actor);
    version(profile.version, input.expectedVersion);
    return await tx.updateProfile(actor.userId, input) ?? (() => { throw new InternshipFailure(409, "VERSION_CONFLICT", "Profil değişti."); })();
  }
  async create(tx: InternshipsTransaction, actor: InternshipActor, input: CreateApplication) {
    const profile = await this.profile(tx, actor);
    if (!actor.studentDepartmentId || actor.studentDepartmentId !== profile.departmentId) return notFound();
    const binding = await tx.binding(actor.studentDepartmentId, input.termId, input.internshipType);
    if (!binding) throw new InternshipFailure(422, "RULE_PROFILE_REQUIRED", "Bu dönem ve staj türü için etkin kural profili yok.");
    const data = fields(input);
    validateDates(data);
    const time = this.now().toISOString();
    const app: Application = { id: randomUUID(), studentId: actor.userId, departmentId: actor.studentDepartmentId,
      termId: input.termId, internshipType: input.internshipType, ...binding, ...data,
      status: transition(null, "T00"), version: 1, createdAt: time, updatedAt: time, submittedAt: null, cancelledAt: null, aiWarningAcknowledgedAt: null };
    await tx.insertApplication(app);
    await record(tx, actor, app, "T00", null);
    return app;
  }
  async detail(tx: InternshipsTransaction, actor: ActorContext, id: string) {
    policy(requireRole(actor, ["student", "commission"]));
    const app = await tx.application(id);
    if (!app) return notFound();
    // Öğrenci rolü yalnız kendi kaydını açar; komisyon taslakları göremez.
    const owner = actor.roles.includes("student") && app.studentId === actor.userId;
    const commission = actor.roles.includes("commission") && actor.assignedDepartmentIds.includes(app.departmentId) && app.status !== "TASLAK" && app.submittedAt !== null;
    if (!owner && !commission) return notFound();
    policy(authorizeRecord({ ...actor, roles: owner ? ["student"] : ["commission"] }, { ownerUserId: app.studentId, departmentId: app.departmentId }));
    const profile = await tx.profile(app.studentId);
    const evidence = this.evidence.readInTransaction ? await this.evidence.readInTransaction(tx,id) : await this.evidence.read(id);
    const deadlineSummary = await tx.deadline(app.departmentId, app.termId);
    const workflowSteps = ["Bilgiler", "Belgeler", "Ön kontrol", "Komisyon", "Sonuç"];
    const latestDecision = await tx.latestPublicDecision?.(id);
    const { studentId: _studentId, ...visible } = app;
    return { ...visible, plannedDates: { startDate: app.plannedStartDate, endDate: app.plannedEndDate }, studentSummary: profile ? { fullName: profile.fullName, studentNumber: profile.studentNumber } : null,
      workflowSteps, deadlineSummary, ...(latestDecision ? { latestDecision } : {}), ...evidence,
      canSubmit: canSubmitApplication(app, evidence) };
  }
  async update(tx: InternshipsTransaction, actor: ActorContext, id: string, input: UpdateApplication) {
    const app = await owned(tx, actor, id, true);
    version(app.version, input.expectedVersion);
    const transitionId = app.status === "DUZELTME_ISTENDI" ? "T07" : "T01";
    const status = transition(app.status, transitionId);
    const data = fields(input, app);
    validateDates(data);
    const next = { ...app, ...data, status, version: app.version + 1, updatedAt: this.now().toISOString() };
    if (!await tx.updateApplication(next, app.version)) version(0, app.version);
    await record(tx, actor, next, transitionId, app.status);
    return next;
  }
  async submit(tx: InternshipsTransaction, actor: ActorContext, id: string, expected: number, acknowledge: boolean, requestId: string, studentNote?: string) {
    const app = await owned(tx, actor, id, true);
    version(app.version, expected);
    const transitionId = app.status === "DUZELTME_ISTENDI" ? "T08" : "T02";
    const status = transition(app.status, transitionId);
    const missing = [
      ...(!app.company?.name?.trim() ? ["companyDraft.name"] : []),
      ...(!app.plannedStartDate ? ["plannedStartDate"] : []),
      ...(!app.plannedEndDate ? ["plannedEndDate"] : []),
    ];
    if (missing.length) throw new InternshipFailure(422, "INVALID_FIELDS", "Zorunlu alanları doldurun.", missing);
    validateDates(app);
    const evidence = this.evidence.readInTransaction ? await this.evidence.readInTransaction(tx,id) : await this.evidence.read(id);
    if (!evidence.documentsReady) throw new InternshipFailure(422, "DOCUMENTS_REQUIRED", "Zorunlu belgeler henüz yok.");
    if (evidence.blocksSubmission) throw new InternshipFailure(422, "SUBMISSION_BLOCKED", "Kesin eksikleri düzeltin.");
    const time = this.now().toISOString();
    const next = { ...app, status, version: app.version + 1, updatedAt: time, submittedAt: time,
      aiWarningAcknowledgedAt: evidence.aiWarningsCount > 0 && acknowledge ? time : null };
    if (!await tx.updateApplication(next, app.version)) version(0, app.version);
    await record(tx, actor, next, transitionId, app.status, studentNote);
    await tx.audit(actor, "application.submitted", next, requestId);
    const analysisJobs = this.evidence.analysisJobsInTransaction ? await this.evidence.analysisJobsInTransaction(tx,id) :
      this.evidence.analysisJobs ? await this.evidence.analysisJobs(id) : [];
    return { id, status, version: next.version, analysisJobs, aiWarningsCount: evidence.aiWarningsCount,
      uncertainCount: evidence.uncertainCount, technicalErrorCount: evidence.technicalErrorCount, submittedAt: time };
  }
  async cancel(tx: InternshipsTransaction, actor: ActorContext, id: string, expected: number, reason: string | undefined, requestId: string) {
    const app = await owned(tx, actor, id, true);
    version(app.version, expected);
    const transitionId = app.status === "DUZELTME_ISTENDI" ? "T12" : "T03";
    const status = transition(app.status, transitionId);
    const time = this.now().toISOString();
    const next = { ...app, status, version: app.version + 1, updatedAt: time, cancelledAt: time };
    if (!await tx.updateApplication(next, app.version)) version(0, app.version);
    await record(tx, actor, next, transitionId, app.status, reason);
    await tx.audit(actor, "application.cancelled", next, requestId);
    return { id, status, version: next.version, cancelledAt: time };
  }
  async list(tx: InternshipsTransaction, actor: ActorContext, query: ListQuery) {
    student(actor);
    const page = await tx.list(actor.userId, query);
    const evidenceByApplication = this.evidence.readMany
      ? await this.evidence.readMany(page.items.map(app => app.id))
      : new Map(await Promise.all(page.items.map(async app => [app.id, await this.evidence.read(app.id)] as const)));
    return { ...page, items: page.items.map(app => {
      const evidence = evidenceByApplication.get(app.id) ?? { documentsSummary: [], documentsReady: false, blocksSubmission: false, blockingIssuesCount: 0, aiWarningsCount: 0, uncertainCount: 0, technicalErrorCount: 0 };
      return { id: app.id, status: app.status, termId: app.termId, departmentId: app.departmentId,
        internshipType: app.internshipType, companyName: app.company?.name ?? null, updatedAt: app.updatedAt,
        version: app.version, blockingIssuesCount: evidence.blockingIssuesCount, aiWarningsCount: evidence.aiWarningsCount };
    }) };
  }
  async events(tx: InternshipsTransaction, actor: ActorContext, id: string, query: ListQuery) {
    await this.detail(tx, actor, id);
    return tx.events(id, query);
  }
}
