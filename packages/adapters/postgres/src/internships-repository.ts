import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { Application, ApplicationStatus, CompanyDraft, DeadlineSummary, Page, StatusEvent, StudentProfile, UpdateProfile } from "@stajz/contracts";
import type { ActorContext } from "@stajz/identity";
import type { EventInput, InternshipsRepository, InternshipsTransaction, ListQuery, RuleBinding } from "@stajz/internships";

type Row = Record<string, any>;
const iso = (value: Date | null): string | null => value?.toISOString() ?? null;
function appRow(r: Row): Application {
  return { id: r.id, studentId: r.student_id, departmentId: r.department_id, termId: r.term_id,
    internshipType: r.internship_type, policyVersionId: r.policy_version_id, ruleSetVersionId: r.rule_set_version_id,
    status: r.status as ApplicationStatus, version: r.version, company: r.company_draft as CompanyDraft | null,
    plannedStartDate: r.planned_start_date, plannedEndDate: r.planned_end_date,
    createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
    submittedAt: iso(r.submitted_at), cancelledAt: iso(r.cancelled_at), aiWarningAcknowledgedAt: iso(r.ai_warning_acknowledged_at) };
}
function page<T extends { id: string }>(rows: T[], limit: number): Page<T> {
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  return { items, hasMore, nextCursor: hasMore ? Buffer.from(items[items.length - 1]!.id).toString("base64url") : null };
}
function cursorId(cursor?: string) { return cursor ? Buffer.from(cursor, "base64url").toString() : null; }

export class PostgresInternshipsRepository implements InternshipsRepository {
  constructor(private readonly pool: Pool) {}
  async transaction<T>(work: (tx: PostgresInternshipsTransaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(new PostgresInternshipsTransaction(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }
}
export class PostgresInternshipsTransaction implements InternshipsTransaction {
  constructor(readonly client: PoolClient) {}
  async profile(userId: string): Promise<StudentProfile | null> {
    const { rows } = await this.client.query(`SELECT p.*, u.display_name, t.id AS term_id FROM student_profiles p
      JOIN users u ON u.id=p.user_id JOIN departments d ON d.id=p.department_id
      JOIN academic_terms t ON t.institution_id=d.institution_id AND t.active
      WHERE p.user_id=$1 ORDER BY t.starts_at DESC, t.id DESC LIMIT 1`, [userId]);
    const r = rows[0];
    return r ? { userId: r.user_id, studentNumber: r.student_number, departmentId: r.department_id,
      fullName: r.display_name, contactEmail: r.contact_email, phone: r.phone, activeTermId: r.term_id, version: r.version } : null;
  }
  async updateProfile(userId: string, input: UpdateProfile) {
    const result = await this.client.query(`UPDATE student_profiles SET phone=CASE WHEN $2 THEN $3 ELSE phone END,
      contact_email=COALESCE($4,contact_email), version=version+1 WHERE user_id=$1 AND version=$5`,
      [userId, input.phone !== undefined, input.phone ?? null, input.contactEmail ?? null, input.expectedVersion]);
    return result.rowCount ? this.profile(userId) : null;
  }
  async internshipTypes(departmentId: string, termId: string): Promise<string[]> {
    const result = await this.client.query("SELECT internship_type FROM rule_set_versions WHERE department_id=$1 AND term_id=$2 AND status='active' ORDER BY internship_type", [departmentId,termId]);
    return result.rows.map(r => r.internship_type as string);
  }
  async binding(departmentId: string, termId: string, internshipType: string): Promise<RuleBinding | null> {
    const { rows } = await this.client.query(`SELECT r.id, r.policy_version_id FROM rule_set_versions r
      JOIN departments d ON d.id=r.department_id JOIN academic_terms t ON t.id=r.term_id AND t.institution_id=d.institution_id
      WHERE r.department_id=$1 AND r.term_id=$2 AND r.internship_type=$3 AND r.status='active' AND t.active
      FOR SHARE OF r`, [departmentId, termId, internshipType]);
    return rows[0] ? { policyVersionId: rows[0].policy_version_id, ruleSetVersionId: rows[0].id } : null;
  }
  async application(id: string, lock = false): Promise<Application | null> {
    const { rows } = await this.client.query(`SELECT *, planned_start_date::text AS planned_start_date, planned_end_date::text AS planned_end_date FROM internship_applications WHERE id=$1${lock ? " FOR UPDATE" : ""}`, [id]);
    return rows[0] ? appRow(rows[0]) : null;
  }
  private async companyId(company: CompanyDraft | null): Promise<string | null> {
    if (!company?.name?.trim()) return null;
    const values = [company.name.trim(), company.sector?.trim() || null, company.city?.trim() || null];
    await this.client.query("INSERT INTO companies(id,name,sector,city) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING", [randomUUID(), ...values]);
    const existing = await this.client.query(`SELECT id FROM companies WHERE lower(trim(name))=lower(trim($1::text))
      AND coalesce(lower(trim(sector)), '')=coalesce(lower(trim($2::text)), '')
      AND coalesce(lower(trim(city)), '')=coalesce(lower(trim($3::text)), '')`, values);
    if (!existing.rows[0]) throw new Error("Firma kaydı oluşturulamadı.");
    return existing.rows[0].id;
  }
  async insertApplication(a: Application) {
    const companyId = await this.companyId(a.company);
    await this.client.query(`INSERT INTO internship_applications(id,student_id,department_id,term_id,company_id,company_draft,
      policy_version_id,rule_set_version_id,internship_type,status,version,planned_start_date,planned_end_date,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [a.id,a.studentId,a.departmentId,a.termId,companyId,a.company,a.policyVersionId,a.ruleSetVersionId,a.internshipType,a.status,a.version,a.plannedStartDate,a.plannedEndDate,a.createdAt,a.updatedAt]);
  }
  async updateApplication(a: Application, expected: number) {
    const companyId = await this.companyId(a.company);
    const result = await this.client.query(`UPDATE internship_applications SET company_id=$2,company_draft=$3,status=$4,
      version=$5,planned_start_date=$6,planned_end_date=$7,updated_at=$8,submitted_at=$9,cancelled_at=$10,ai_warning_acknowledged_at=$11
      WHERE id=$1 AND version=$12`, [a.id,companyId,a.company,a.status,a.version,a.plannedStartDate,a.plannedEndDate,a.updatedAt,a.submittedAt,a.cancelledAt,a.aiWarningAcknowledgedAt,expected]);
    return result.rowCount === 1;
  }
  async event(e: EventInput) {
    await this.client.query(`INSERT INTO application_status_events(id,application_id,transition_id,from_status,to_status,actor_user_id,actor_role,reason)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [e.id,e.applicationId,e.transitionId,e.fromStatus,e.toStatus,e.actorUserId,e.actorRole,e.reason]);
  }
  async events(id: string, q: ListQuery): Promise<Page<StatusEvent>> {
    const { rows } = await this.client.query(`SELECT * FROM application_status_events WHERE application_id=$1
      AND ($2::uuid IS NULL OR (created_at,id) < (SELECT created_at,id FROM application_status_events WHERE id=$2 AND application_id=$1))
      ORDER BY created_at DESC,id DESC LIMIT $3`, [id,cursorId(q.cursor),q.limit+1]);
    return page(rows.map(r => ({ id:r.id, transitionId:r.transition_id, fromStatus:r.from_status, toStatus:r.to_status,
      actorRole:r.actor_role, reason:r.reason, createdAt:r.created_at.toISOString() })),q.limit);
  }
  async list(userId: string, q: ListQuery): Promise<Page<Application>> {
    const { rows } = await this.client.query(`SELECT *, planned_start_date::text AS planned_start_date, planned_end_date::text AS planned_end_date FROM internship_applications WHERE student_id=$1
      AND ($2::text IS NULL OR status=$2) AND ($3::uuid IS NULL OR term_id=$3)
      AND ($4::uuid IS NULL OR (created_at,id) < (SELECT created_at,id FROM internship_applications WHERE id=$4 AND student_id=$1))\n      ORDER BY created_at DESC,id DESC LIMIT $5`, [userId,q.status ?? null,q.termId ?? null,cursorId(q.cursor),q.limit+1]);
    return page(rows.map(appRow),q.limit);
  }
  async latestPublicDecision(id: string) {
    const { rows } = await this.client.query(`SELECT d.id,d.decision_type,d.reason,d.created_at,
      coalesce((SELECT json_agg(json_build_object('ruleId',i.rule_id,'documentVersionId',i.document_version_id,
        'locationRef',i.location_ref,'note',i.note) ORDER BY i.id) FROM review_revision_items i WHERE i.decision_id=d.id),'[]'::json) AS items
      FROM review_decisions d WHERE d.application_id=$1 ORDER BY d.created_at DESC,d.id DESC LIMIT 1`,[id]);
    const d = rows[0];
    return d ? { decisionId:d.id,decisionType:d.decision_type,reason:d.reason,items:d.items,createdAt:d.created_at } : null;
  }
  async deadline(departmentId: string, termId: string): Promise<DeadlineSummary> {
    const { rows } = await this.client.query(`SELECT e.event_date::text AS event_date,e.is_published,e.source_ref FROM academic_calendar_events e
      JOIN academic_calendars c ON c.id=e.calendar_id WHERE c.department_id=$1 AND c.term_id=$2 AND e.event_type='application_deadline'`, [departmentId,termId]);
    const r = rows[0];
    return r?.is_published && r.event_date ? { dueDate:r.event_date, isPublished:true, ...(r.source_ref ? {sourceRef:r.source_ref} : {}) } : { dueDate:null,isPublished:false };
  }
  async audit(actor: ActorContext, action: string, a: Application, requestId: string) {
    await this.client.query(`INSERT INTO audit_events(id,actor_user_id,actor_role,action,target_type,target_id,department_id,request_id,metadata)
      VALUES($1,$2,'student',$3,'application',$4,$5,$6,'{}')`, [randomUUID(),actor.userId,action,a.id,a.departmentId,requestId]);
  }
}
