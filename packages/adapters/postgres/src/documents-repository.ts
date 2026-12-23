import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { AiExecution, DocumentType, Finding } from "@stajz/contracts";
import type { DocumentRepository, DocumentTransaction, DocumentTypePolicy, DocumentVersionRecord } from "@stajz/documents";
import { DocumentFailure } from "@stajz/documents";
import type { DocumentStoragePort } from "@stajz/adapter-documents";

type Row = Record<string, any>;
function mapVersion(row: Row): DocumentVersionRecord {
  return { id: row.version_id, documentId: row.document_id, applicationId: row.application_id, studentId: row.student_id,
    departmentId: row.department_id, applicationDocumentType: row.application_document_type, documentType: row.document_type, versionNumber: row.version_number,
    storageObjectId: row.storage_object_id, bucket: row.bucket, storageKey: row.storage_key, sha256: row.sha256,
    mimeType: row.mime_type, byteSize: Number(row.byte_size), fileNameSafe: row.file_name_safe, scanStatus: row.scan_status,
    isCurrent: row.is_current, createdAt: row.created_at.toISOString(), status: row.application_status,
    ruleSetVersionId: row.rule_set_version_id, policyVersionId: row.policy_version_id };
}
const VERSION_SELECT = `SELECT dv.id AS version_id,d.id AS document_id,d.application_id,d.application_document_type,
  a.student_id,a.department_id,a.status AS application_status,a.rule_set_version_id,a.policy_version_id,
  dv.version_number,dv.storage_object_id,so.bucket,so.storage_key,dv.sha256,dv.mime_type,dv.byte_size,
  dv.file_name_safe,dv.scan_status,dv.document_type,dv.is_current,dv.created_at
  FROM document_versions dv JOIN documents d ON d.id=dv.document_id
  JOIN internship_applications a ON a.id=d.application_id JOIN storage_objects so ON so.id=dv.storage_object_id`;

export class PostgresDocumentsRepository implements DocumentRepository {
  constructor(private readonly pool: Pool) {}
  async transaction<T>(work: (tx: DocumentTransaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const tx = new PostgresDocumentsTransaction(client);
    try {
      await client.query("BEGIN");
      const result = await work(tx);
      await client.query("COMMIT");
      tx.commitCleanup();
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      await tx.cleanupAfterRollback();
      throw error;
    } finally { client.release(); }
  }
  async version(versionId: string): Promise<DocumentVersionRecord | null> {
    const { rows } = await this.pool.query(`${VERSION_SELECT} WHERE dv.id=$1`, [versionId]);
    return rows[0] ? mapVersion(rows[0]) : null;
  }
  async readiness(applicationId: string) { return (await this.readinessMany([applicationId])).get(applicationId) ?? emptyReadiness(); }
  async readinessMany(applicationIds: readonly string[]) {
    const result = new Map<string, any>();
    if (applicationIds.length === 0) return result;
    const { rows } = await this.pool.query(`SELECT a.id AS application_id,
      (SELECT count(*)::int FROM rule_set_document_types rdt WHERE rdt.rule_set_version_id=a.rule_set_version_id AND rdt.required
        AND NOT EXISTS (SELECT 1 FROM documents d JOIN document_versions dv ON dv.id=d.current_version_id AND dv.is_current
          WHERE d.application_id=a.id AND d.application_document_type=rdt.application_document_type AND dv.scan_status='clean')) AS missing_required,
      COALESCE(doc_summary.items,'[]'::json) AS documents_summary,
      COALESCE(finding_counts.blocking_count,0)::int AS blocking_count,
      COALESCE(finding_counts.ai_count,0)::int AS ai_count,
      COALESCE(finding_counts.uncertain_count,0)::int AS uncertain_count,
      COALESCE(finding_counts.technical_count,0)::int AS technical_count
      FROM internship_applications a
      LEFT JOIN LATERAL (
        SELECT json_agg(json_build_object('documentId',d.id,'applicationDocumentType',d.application_document_type,
          'currentVersionId',dv.id,'versionNumber',dv.version_number,'analysisStatus',ar.status) ORDER BY d.application_document_type) AS items
        FROM documents d LEFT JOIN document_versions dv ON dv.id=d.current_version_id AND dv.is_current
        LEFT JOIN LATERAL (SELECT * FROM analysis_runs ax WHERE ax.document_version_id=dv.id AND ax.is_latest_for_version ORDER BY ax.run_number DESC LIMIT 1) ar ON true
        WHERE d.application_id=a.id
      ) doc_summary ON true
      LEFT JOIN LATERAL (
        SELECT count(*) FILTER (WHERE f.blocks_submission AND f.status='issue') AS blocking_count,
          count(*) FILTER (WHERE f.ai_execution IS NOT NULL AND f.status='issue') AS ai_count,
          count(*) FILTER (WHERE f.status='uncertain') AS uncertain_count,
          count(*) FILTER (WHERE f.status='technical_error') + count(DISTINCT dv.id) FILTER (WHERE ar.status='failed') AS technical_count
        FROM documents d JOIN document_versions dv ON dv.id=d.current_version_id AND dv.is_current
        JOIN analysis_runs ar ON ar.document_version_id=dv.id AND ar.is_latest_for_version
        LEFT JOIN findings f ON f.analysis_run_id=ar.id WHERE d.application_id=a.id
      ) finding_counts ON true
      WHERE a.id=ANY($1::uuid[])`, [applicationIds]);
    for (const row of rows) {
      const missing = Number(row.missing_required);
      result.set(row.application_id, { documentsSummary: row.documents_summary, documentsReady: missing === 0,
        blocksSubmission: Number(row.blocking_count) > 0, blockingIssuesCount: Number(row.blocking_count),
        aiWarningsCount: Number(row.ai_count), uncertainCount: Number(row.uncertain_count), technicalErrorCount: Number(row.technical_count) });
    }
    for (const id of applicationIds) if (!result.has(id)) result.set(id, emptyReadiness());
    return result;
  }
  async markAnalysisQueued(runId: string, jobId: string): Promise<void> {
    await this.pool.query("UPDATE analysis_runs SET background_job_id=$2 WHERE id=$1 AND status='queued'", [runId, jobId]);
  }
  async markAnalysisFailed(runId: string, message: string): Promise<void> {
    await this.pool.query("UPDATE analysis_runs SET status='failed',is_active=false,requires_human_review=true,error_summary=$2,completed_at=now() WHERE id=$1 AND status='queued'", [runId, message.slice(0, 300)]);
  }
  async analysisByJobId(jobId: string): Promise<any | null> {
    const { rows } = await this.pool.query(`SELECT ar.*,dv.is_current FROM analysis_runs ar JOIN document_versions dv ON dv.id=ar.document_version_id WHERE ar.background_job_id=$1`, [jobId]);
    return rows[0] ? mapAnalysis(rows[0]) : null;
  }
  async findingsForApplication(applicationId: string): Promise<unknown[]> {
    const { rows } = await this.pool.query(`SELECT d.id AS document_id,d.application_document_type,d.current_version_id,dv.id AS version_id,
      ar.id AS analysis_run_id,ar.rule_set_version_id,f.id AS finding_id,f.rule_id,f.rule_version,f.status AS finding_status,f.source_type,
      f.blocks_submission,f.requires_human_review,f.ai_execution AS finding_ai_execution,f.expected,f.observed,f.explanation,
      el.location_json,dv.document_type,dv.version_number,dv.is_current
      FROM documents d LEFT JOIN document_versions dv ON dv.id=d.current_version_id AND dv.is_current
      LEFT JOIN LATERAL (SELECT * FROM analysis_runs ax WHERE ax.document_version_id=dv.id AND ax.is_latest_for_version ORDER BY ax.run_number DESC LIMIT 1) ar ON true
      LEFT JOIN findings f ON f.analysis_run_id=ar.id LEFT JOIN evidence_locations el ON el.id=f.evidence_location_id
      WHERE d.application_id=$1 ORDER BY d.application_document_type,f.rule_id`, [applicationId]);
    const grouped = new Map<string, any>();
    for (const row of rows) {
      let item = grouped.get(row.document_id);
      if (!item) {
        item = { documentId: row.document_id, applicationDocumentType: row.application_document_type, currentVersionId: row.current_version_id,
          findings: { documentVersionId: row.version_id, isCurrentVersion: row.is_current ?? false,
            ...(row.analysis_run_id ? { analysisRunId: row.analysis_run_id, ruleSetVersionId: row.rule_set_version_id } : {}), items: [] } };
        grouped.set(row.document_id,item);
      }
      if (row.finding_id) {
        const finding: Finding = { id: row.finding_id, ruleId: row.rule_id, ruleVersion: row.rule_version,
          document: { id: row.document_id, type: row.document_type, version: row.version_number }, status: row.finding_status,
          sourceType: row.source_type, blocksSubmission: row.blocks_submission, ...(row.finding_ai_execution ? { aiExecution: row.finding_ai_execution } : {}),
          ...(row.expected === null ? {} : { expected: row.expected }), ...(row.observed === null ? {} : { observed: row.observed }),
          explanation: row.explanation, location: row.location_json ?? { kind: "document" } };
        item.findings.items.push({ findingId: row.finding_id, finding, requiresHumanReview: row.requires_human_review });
      }
    }
    return [...grouped.values()];
  }
  async analysisInput(runId: string): Promise<any | null> {
    const { rows } = await this.pool.query(`SELECT ar.id AS run_id,ar.status AS run_status,ar.document_version_id,ar.rule_set_version_id,ar.policy_version_id,ar.analysis_profile_version,ar.run_number,ar.trigger_kind,
      dv.document_id,dv.document_type,dv.version_number,dv.file_name_safe,dv.mime_type,dv.created_at AS uploaded_at,dv.is_current,so.bucket,so.storage_key,
      a.department_id,a.term_id,a.internship_type,COALESCE((SELECT json_agg(json_build_object('parameterKey',cr.parameter_key,'value',cr.value,'unit',cr.unit)) FROM calendar_rules cr WHERE cr.rule_set_version_id=ar.rule_set_version_id),'[]'::json) AS calendar_rules
      FROM analysis_runs ar JOIN document_versions dv ON dv.id=ar.document_version_id JOIN storage_objects so ON so.id=dv.storage_object_id
      JOIN documents d ON d.id=dv.document_id JOIN internship_applications a ON a.id=d.application_id WHERE ar.id=$1`, [runId]);
    return rows[0] ?? null;
  }
  async beginAnalysis(runId: string, jobId: string): Promise<boolean> {
    const result = await this.pool.query(`UPDATE analysis_runs SET status='running',started_at=COALESCE(started_at,now()),background_job_id=COALESCE(background_job_id,$2)
      WHERE id=$1 AND (status='queued' OR (status='running' AND background_job_id=$2))`, [runId,jobId]);
    return result.rowCount === 1;
  }
  async completeAnalysis(runId: string, findings: readonly Finding[], requiresHumanReview: boolean): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query("SELECT status,document_version_id FROM analysis_runs WHERE id=$1 FOR UPDATE", [runId]);
      const run = selected.rows[0];
      if (!run || run.status === "completed") { await client.query("COMMIT"); return; }
      for (const finding of findings) {
        const locationId = randomUUID();
        await client.query("INSERT INTO evidence_locations(id,document_version_id,kind,location_json) VALUES($1,$2,$3,$4::jsonb)", [locationId,run.document_version_id,finding.location.kind,JSON.stringify(finding.location)]);
        await client.query(`INSERT INTO findings(id,analysis_run_id,document_version_id,rule_id,rule_version,status,source_type,blocks_submission,requires_human_review,ai_execution,expected,observed,explanation,evidence_location_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14) ON CONFLICT (analysis_run_id,rule_id) DO NOTHING`,
          [randomUUID(),runId,run.document_version_id,finding.ruleId,finding.ruleVersion,finding.status,finding.sourceType,finding.blocksSubmission,
            requiresHumanReview && (finding.status === "uncertain" || finding.status === "technical_error" || finding.sourceType === "ai"),
            finding.aiExecution ? JSON.stringify(finding.aiExecution) : null,finding.expected ?? null,finding.observed ?? null,finding.explanation,locationId]);
      }
      await client.query("UPDATE analysis_runs SET status='completed',is_active=false,requires_human_review=$2,completed_at=now(),error_summary=NULL WHERE id=$1", [runId,requiresHumanReview]);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }
  async failAnalysis(runId: string, message: string): Promise<void> {
    await this.pool.query("UPDATE analysis_runs SET status='failed',is_active=false,requires_human_review=true,error_summary=$2,completed_at=now() WHERE id=$1 AND status IN ('queued','running')", [runId,message.slice(0,300)]);
  }
}
function emptyReadiness() { return { documentsSummary: [], documentsReady: false, blocksSubmission: false, blockingIssuesCount: 0, aiWarningsCount: 0, uncertainCount: 0, technicalErrorCount: 0 }; }

export class PostgresDocumentsTransaction implements DocumentTransaction {
  readonly cleanups: Array<() => Promise<void>> = [];
  constructor(readonly client: PoolClient) {}
  registerRollbackCleanup(cleanup: () => Promise<void>) { this.cleanups.push(cleanup); }
  commitCleanup() { this.cleanups.length = 0; }
  async cleanupAfterRollback() { for (const cleanup of this.cleanups.reverse()) await cleanup().catch(() => undefined); }
  async application(id: string, lock = false) {
    const { rows } = await this.client.query(`SELECT id,student_id,department_id,status,rule_set_version_id,policy_version_id FROM internship_applications WHERE id=$1${lock ? " FOR UPDATE" : ""}`, [id]);
    const row = rows[0];
    return row ? { id: row.id, studentId: row.student_id, departmentId: row.department_id, status: row.status, ruleSetVersionId: row.rule_set_version_id, policyVersionId: row.policy_version_id } : null;
  }
  async startAnalysis(versionId: string, forceRerun: boolean, reason?: string): Promise<any> {
    await this.client.query("SELECT id FROM document_versions WHERE id=$1 FOR UPDATE", [versionId]);
    const { rows } = await this.client.query("SELECT * FROM analysis_runs WHERE document_version_id=$1 AND analysis_profile_version=1 ORDER BY run_number DESC LIMIT 1", [versionId]);
    const previous = rows[0];
    if (previous && (previous.status === "queued" || previous.status === "running")) {
      if (forceRerun) throw new DocumentFailure(409,"ANALYSIS_ALREADY_RUNNING","Bu sürüm zaten analiz ediliyor.");
      return { ...mapAnalysis(previous), reused: true };
    }
    if (previous && !forceRerun) throw new DocumentFailure(409,"ANALYSIS_RERUN_REQUIRED","Bu sürümdeki analiz tamamlandı. Yeniden başlatmak için forceRerun ve nedeni gönderin.");
    const version = await this.version(versionId);
    if (!version) throw new DocumentFailure(404,"NOT_FOUND","Kayıt bulunamadı.");
    const runNumber = Number(previous?.run_number ?? 0) + 1;
    if (previous) await this.client.query("UPDATE analysis_runs SET is_latest_for_version=false WHERE id=$1", [previous.id]);
    const id = randomUUID();
    const aiExecution: AiExecution = { mode: "mock", isMock: true, providerId: "mock", modelId: "mock-document-analysis", modelVersion: "mock-g09-v1", taskProfileId: "mock-document-analysis", taskProfileVersion: "1" };
    const triggerKind = reason === "model_profile_change" ? "model_profile_change" : "manual_retry";
    await this.client.query(`INSERT INTO analysis_runs(id,document_version_id,rule_set_version_id,policy_version_id,analysis_profile_version,run_number,trigger_kind,status,is_active,is_latest_for_version,ai_execution)
      VALUES($1,$2,$3,$4,1,$5,$6,'queued',true,true,$7::jsonb)`, [id,versionId,version.ruleSetVersionId,version.policyVersionId,runNumber,triggerKind,JSON.stringify(aiExecution)]);
    return { id, documentVersionId: versionId, runNumber, status: "queued", ruleSetVersionId: version.ruleSetVersionId, policyVersionId: version.policyVersionId,
      analysisProfileVersion: 1, triggerKind, requiresHumanReview: false, aiExecution, backgroundJobId: null, isLatestForVersion: true, reused: false };
  }
  async policies(ruleSetVersionId: string): Promise<DocumentTypePolicy[]> {
    const { rows } = await this.client.query("SELECT application_document_type,required,accepted_formats FROM rule_set_document_types WHERE rule_set_version_id=$1 ORDER BY required DESC,application_document_type", [ruleSetVersionId]);
    return rows.map(row => ({ applicationDocumentType: row.application_document_type, required: row.required, acceptedFormats: row.accepted_formats as DocumentType[] }));
  }
  async document(documentId: string) {
    const { rows } = await this.client.query("SELECT id,application_id,application_document_type,current_version_id FROM documents WHERE id=$1", [documentId]);
    const row = rows[0];
    return row ? { id: row.id, applicationId: row.application_id, applicationDocumentType: row.application_document_type, currentVersionId: row.current_version_id } : null;
  }
  async createVersion(input: { applicationId: string; applicationDocumentType: string; requestedDocumentId?: string; userId: string; type: DocumentType; filename: string; mimeType: string; bytes: Uint8Array; sha256: string; storage: DocumentStoragePort }) {
    const app = await this.application(input.applicationId, true);
    if (!app) throw new Error("application missing");
    let documentId = input.requestedDocumentId;
    if (documentId) {
      const requested = await this.document(documentId);
      if (!requested || requested.applicationId !== input.applicationId || requested.applicationDocumentType !== input.applicationDocumentType) throw new Error("document scope mismatch");
      await this.client.query("SELECT id FROM documents WHERE id=$1 FOR UPDATE", [documentId]);
    } else {
      const existing = await this.client.query("SELECT id FROM documents WHERE application_id=$1 AND application_document_type=$2 FOR UPDATE", [input.applicationId, input.applicationDocumentType]);
      documentId = existing.rows[0]?.id;
    }
    if (!documentId) {
      documentId = randomUUID();
      await this.client.query("INSERT INTO documents(id,application_id,application_document_type) VALUES($1,$2,$3)", [documentId,input.applicationId,input.applicationDocumentType]);
    } else {
      const scope = await this.document(documentId);
      if (!scope || scope.applicationId !== input.applicationId || scope.applicationDocumentType !== input.applicationDocumentType) throw new Error("document scope mismatch");
    }
    const current = await this.client.query("SELECT COALESCE(MAX(version_number),0)::int AS current FROM document_versions WHERE document_id=$1", [documentId]);
    const versionNumber = Number(current.rows[0]?.current ?? 0) + 1;
    const object = await input.storage.put(input.bytes, input.sha256, input.mimeType);
    this.registerRollbackCleanup(() => input.storage.delete(object));
    const storageId = randomUUID();
    await this.client.query("INSERT INTO storage_objects(id,bucket,storage_key,checksum,byte_size) VALUES($1,$2,$3,$4,$5)", [storageId,object.bucket,object.key,input.sha256,input.bytes.byteLength]);
    if (versionNumber > 1) await this.client.query("UPDATE document_versions SET is_current=false WHERE document_id=$1 AND is_current", [documentId]);
    const versionId = randomUUID();
    await this.client.query(`INSERT INTO document_versions(id,document_id,version_number,storage_object_id,sha256,document_type,mime_type,byte_size,file_name_safe,scan_status,is_current,uploaded_by_user_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'clean',true,$10)`, [versionId,documentId,versionNumber,storageId,input.sha256,input.type,input.mimeType,input.bytes.byteLength,input.filename,input.userId]);
    await this.client.query("UPDATE documents SET current_version_id=$2 WHERE id=$1", [documentId,versionId]);
    const analysisRunId = randomUUID();
    const aiExecution: AiExecution = { mode: "mock", isMock: true, providerId: "mock", modelId: "mock-document-analysis", modelVersion: "mock-g09-v1", taskProfileId: "mock-document-analysis", taskProfileVersion: "1" };
    await this.client.query(`UPDATE analysis_runs SET is_latest_for_version=false WHERE document_version_id=$1`, [versionId]);
    await this.client.query(`INSERT INTO analysis_runs(id,document_version_id,rule_set_version_id,policy_version_id,analysis_profile_version,run_number,trigger_kind,status,is_active,is_latest_for_version,ai_execution)
      VALUES($1,$2,$3,$4,1,1,'auto_upload','queued',true,true,$5::jsonb)`, [analysisRunId,versionId,app.ruleSetVersionId,app.policyVersionId,JSON.stringify(aiExecution)]);
    return { documentId, versionId, versionNumber, analysisRunId };
  }
  async documentsForApplication(applicationId: string) {
    const { rows } = await this.client.query(`SELECT d.id AS document_id,d.application_document_type,d.current_version_id,
      dv.id AS version_id,dv.version_number,dv.file_name_safe,dv.mime_type,dv.byte_size,dv.scan_status,dv.is_current,dv.created_at,
      ar.id AS analysis_run_id,ar.background_job_id,ar.status AS analysis_status
      FROM documents d LEFT JOIN document_versions dv ON dv.document_id=d.id
      LEFT JOIN LATERAL (SELECT * FROM analysis_runs ax WHERE ax.document_version_id=dv.id AND ax.is_latest_for_version ORDER BY ax.run_number DESC LIMIT 1) ar ON true
      WHERE d.application_id=$1 ORDER BY d.application_document_type,dv.version_number DESC`, [applicationId]);
    const byId = new Map<string, any>();
    for (const row of rows) {
      let entry = byId.get(row.document_id);
      if (!entry) { entry = { documentId: row.document_id, applicationDocumentType: row.application_document_type, currentVersionId: row.current_version_id, versions: [] }; byId.set(row.document_id, entry); }
      if (row.version_id) entry.versions.push({ versionId: row.version_id, versionNumber: row.version_number, fileNameSafe: row.file_name_safe,
        mimeType: row.mime_type, byteSize: Number(row.byte_size), scanStatus: row.scan_status, isCurrent: row.is_current,
        ...(row.analysis_run_id ? { latestAnalysisRunId: row.analysis_run_id } : {}), ...(row.background_job_id && (row.analysis_status === "queued" || row.analysis_status === "running") ? { activeJobId: row.background_job_id } : {}),
        ...(row.analysis_status ? { analysisStatus: row.analysis_status } : {}), createdAt: row.created_at.toISOString() });
    }
    return [...byId.values()];
  }
  async version(versionId: string): Promise<DocumentVersionRecord | null> {
    const { rows } = await this.client.query(`${VERSION_SELECT} WHERE dv.id=$1`, [versionId]);
    return rows[0] ? mapVersion(rows[0]) : null;
  }
  async versionHistory(documentId: string) {
    const { rows } = await this.client.query(`SELECT d.id AS document_id,d.application_document_type,d.current_version_id,dv.id AS version_id,dv.version_number,dv.is_current,dv.sha256,dv.mime_type,dv.byte_size,dv.scan_status,dv.created_at,ar.id AS analysis_run_id,ar.status AS analysis_status,ar.ai_execution
      FROM documents d JOIN document_versions dv ON dv.document_id=d.id LEFT JOIN LATERAL (SELECT * FROM analysis_runs ax WHERE ax.document_version_id=dv.id AND ax.is_latest_for_version ORDER BY ax.run_number DESC LIMIT 1) ar ON true
      WHERE d.id=$1 ORDER BY dv.version_number DESC`, [documentId]);
    const first = rows[0];
    if (!first) return null;
    return { documentId: first.document_id, applicationDocumentType: first.application_document_type, currentVersionId: first.current_version_id,
      items: rows.map(row => ({ versionId: row.version_id, versionNumber: row.version_number, isCurrent: row.is_current, sha256: row.sha256.trim(), mimeType: row.mime_type, byteSize: Number(row.byte_size), scanStatus: row.scan_status, ...(row.analysis_run_id ? { latestAnalysisRunId: row.analysis_run_id } : {}), ...(row.analysis_status ? { analysisStatus: row.analysis_status } : {}), ...(row.ai_execution ? { aiExecution: row.ai_execution } : {}), createdAt: row.created_at.toISOString() })) };
  }
  async findings(versionId: string) {
    const head = await this.client.query(`${VERSION_SELECT} WHERE dv.id=$1`, [versionId]);
    const version = head.rows[0];
    if (!version) return null;
    const { rows } = await this.client.query(`SELECT ar.id AS analysis_run_id,ar.rule_set_version_id,ar.is_latest_for_version,
      f.*,el.location_json FROM analysis_runs ar LEFT JOIN findings f ON f.analysis_run_id=ar.id
      LEFT JOIN evidence_locations el ON el.id=f.evidence_location_id
      WHERE ar.document_version_id=$1 ORDER BY ar.run_number DESC,f.rule_id`, [versionId]);
    const runId = rows[0]?.analysis_run_id;
    const latestRun = rows.find(row => row.is_latest_for_version) ?? rows[0];
    const items = latestRun ? rows.filter(row => row.analysis_run_id === latestRun.analysis_run_id && row.id).map(row => {
      const finding: Finding = { id: row.id, ruleId: row.rule_id, ruleVersion: row.rule_version, document: { id: version.document_id, type: version.document_type, version: version.version_number }, status: row.status, sourceType: row.source_type, blocksSubmission: row.blocks_submission,
        ...(row.ai_execution ? { aiExecution: row.ai_execution } : {}), ...(row.expected === null ? {} : { expected: row.expected }), ...(row.observed === null ? {} : { observed: row.observed }), explanation: row.explanation, location: row.location_json ?? { kind: "document" } };
      return { findingId: row.id, finding, requiresHumanReview: row.requires_human_review };
    }) : [];
    return { documentVersionId: versionId, isCurrentVersion: version.is_current, ...(latestRun ? { analysisRunId: latestRun.analysis_run_id, ruleSetVersionId: latestRun.rule_set_version_id } : runId ? { analysisRunId: runId } : {}), items };
  }
  async analysisRun(runId: string) {
    const { rows } = await this.client.query("SELECT * FROM analysis_runs WHERE id=$1", [runId]);
    const row = rows[0];
    return row ? mapAnalysis(row) : null;
  }
  async markAnalysisQueued(runId: string, jobId: string) { await this.client.query("UPDATE analysis_runs SET background_job_id=$2 WHERE id=$1 AND status='queued'", [runId,jobId]); }
  async markAnalysisFailed(runId: string, message: string) { await this.client.query("UPDATE analysis_runs SET status='failed',is_active=false,requires_human_review=true,error_summary=$2,completed_at=now() WHERE id=$1 AND status='queued'", [runId,message.slice(0,300)]); }
}
function mapAnalysis(row: Row): any {
  return { id: row.id, documentVersionId: row.document_version_id, runNumber: row.run_number, status: row.status,
    ruleSetVersionId: row.rule_set_version_id, policyVersionId: row.policy_version_id, analysisProfileVersion: row.analysis_profile_version,
    triggerKind: row.trigger_kind, requiresHumanReview: row.requires_human_review, aiExecution: row.ai_execution,
    backgroundJobId: row.background_job_id, isLatestForVersion: row.is_latest_for_version,
    ...(row.is_current === undefined ? {} : { isCurrentVersion: row.is_current }),
    ...(row.started_at ? { startedAt: row.started_at.toISOString() } : {}),
    ...(row.completed_at ? { completedAt: row.completed_at.toISOString() } : {}), ...(row.error_summary ? { errorSummary: row.error_summary } : {}) };
}
