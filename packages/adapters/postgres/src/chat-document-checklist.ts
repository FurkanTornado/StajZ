import type { DocumentChecklistPort, DocumentChecklistResult } from "@stajz/ai-chat";
import type { Pool } from "pg";

type ChecklistRow = {
  application_id: string;
  document_type: string | null;
  required: boolean | null;
  version_number: number | null;
  analysis_status: string | null;
  blocking_count: number;
  warning_count: number;
  uncertain_count: number;
  technical_count: number;
};

export class PostgresDocumentChecklistPort implements DocumentChecklistPort {
  constructor(private readonly pool: Pool) {}

  async getMyDocumentChecklist(input: {
    readonly studentUserId: string;
    readonly departmentId: string;
    readonly termId: string;
    readonly applicationId?: string;
  }): Promise<DocumentChecklistResult> {
    try {
      const { rows } = await this.pool.query<ChecklistRow>(`
        WITH owned AS (
          SELECT a.id, a.rule_set_version_id
          FROM internship_applications a
          JOIN rule_set_versions r ON r.id=a.rule_set_version_id
            AND r.department_id=a.department_id AND r.term_id=a.term_id
          WHERE a.student_id=$1::uuid AND a.department_id=$2::uuid
            AND a.term_id=$3::uuid AND ($4::uuid IS NULL OR a.id=$4::uuid)
          ORDER BY a.updated_at DESC, a.id DESC LIMIT 1
        )
        SELECT a.id AS application_id, r.application_document_type AS document_type, r.required,
          dv.version_number, COALESCE(active.status, terminal.status) AS analysis_status,
          COALESCE(counts.blocking_count,0)::int AS blocking_count,
          COALESCE(counts.warning_count,0)::int AS warning_count,
          COALESCE(counts.uncertain_count,0)::int AS uncertain_count,
          (COALESCE(counts.technical_count,0) + CASE WHEN terminal.status IN ('failed','cancelled') THEN 1 ELSE 0 END)::int AS technical_count
        FROM owned a
        LEFT JOIN rule_set_document_types r ON r.rule_set_version_id=a.rule_set_version_id
        LEFT JOIN documents d ON d.application_id=a.id AND d.application_document_type=r.application_document_type
        LEFT JOIN document_versions dv ON dv.id=d.current_version_id AND dv.document_id=d.id AND dv.is_current AND dv.scan_status='clean'
        LEFT JOIN LATERAL (
          SELECT status FROM analysis_runs x WHERE x.document_version_id=dv.id
            AND x.status IN ('queued','running') ORDER BY x.run_number DESC LIMIT 1
        ) active ON true
        LEFT JOIN LATERAL (
          SELECT id,status FROM analysis_runs x WHERE x.document_version_id=dv.id
            AND x.status IN ('completed','failed','cancelled') ORDER BY x.run_number DESC LIMIT 1
        ) terminal ON true
        LEFT JOIN LATERAL (
          SELECT count(*) FILTER (WHERE f.blocks_submission AND f.status='issue') AS blocking_count,
            count(*) FILTER (WHERE f.ai_execution IS NOT NULL AND f.status='issue') AS warning_count,
            count(*) FILTER (WHERE f.status='uncertain') AS uncertain_count,
            count(*) FILTER (WHERE f.status='technical_error' AND terminal.status<>'failed') AS technical_count
          FROM findings f WHERE f.analysis_run_id=terminal.id
        ) counts ON true
        ORDER BY r.application_document_type
      `, [input.studentUserId, input.departmentId, input.termId, input.applicationId ?? null]);
      if (rows.length === 0) return { status: "no_application" };
      if (rows.some(row => row.document_type === null || row.required === null)) {
        return { status: "unavailable", reason: "Belge kontrol listesi şu an kullanılamıyor." };
      }
      return {
        status: "available",
        applicationId: rows[0]!.application_id,
        items: rows.map(row => ({
          documentType: row.document_type!,
          required: row.required!,
          uploaded: row.version_number !== null,
          currentVersionNumber: row.version_number,
          analysisStatus: row.analysis_status,
          blockingIssuesCount: row.blocking_count,
          aiWarningsCount: row.warning_count,
          uncertainCount: row.uncertain_count,
          technicalErrorCount: row.technical_count,
        })),
      };
    } catch {
      return { status: "unavailable", reason: "Belge kontrol listesi şu an kullanılamıyor." };
    }
  }
}
