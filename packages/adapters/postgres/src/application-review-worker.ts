import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";

const mockExecution = { mode: "mock", isMock: true, providerId: "mock", modelId: "mock-document-analysis", modelVersion: "mock-g09-v1", taskProfileId: "mock-document-analysis", taskProfileVersion: "1" };

async function advance(client: PoolClient, id: string, version: number, from: string, to: string, transition: string) {
  const key = transition + ":" + id + ":" + version;
  const inserted = await client.query("INSERT INTO system_transition_keys(key) VALUES($1) ON CONFLICT DO NOTHING RETURNING key", [key]);
  if (!inserted.rowCount) return;
  await client.query("UPDATE internship_applications SET status=$2,version=version+1,updated_at=now() WHERE id=$1", [id,to]);
  await client.query(`INSERT INTO application_status_events(id,application_id,transition_id,from_status,to_status,actor_user_id,actor_role)
    VALUES($1,$2,$3,$4,$5,NULL,'system')`, [randomUUID(),id,transition,from,to]);
  await client.query(`INSERT INTO audit_events(id,actor_role,action,target_type,target_id,department_id,request_id)
    SELECT $1,'system',$2,'application',id::text,department_id,$3 FROM internship_applications WHERE id=$4`,
    [randomUUID(),"application."+transition,key,id]);
}

/** DB is the durable work list, including submissions made before the worker existed. */
export async function reconcileApplications(pool: Pool): Promise<string[]> {
  const ids = await pool.query("SELECT id FROM internship_applications WHERE status IN ('GONDERILDI','ON_INCELEMEDE') ORDER BY updated_at,id");
  for (const { id } of ids.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query(`SELECT id,status,version,rule_set_version_id,policy_version_id FROM internship_applications
        WHERE id=$1 AND status IN ('GONDERILDI','ON_INCELEMEDE') FOR UPDATE SKIP LOCKED`, [id]);
      const app = locked.rows[0];
      if (app) {
        // Only current versions participate; an old run can never open the barrier.
        const versions = await client.query(`SELECT dv.id,ar.id AS run_id,ar.status FROM documents d
          JOIN document_versions dv ON dv.id=d.current_version_id AND dv.is_current
          LEFT JOIN LATERAL (SELECT id,status FROM analysis_runs WHERE document_version_id=dv.id
            AND rule_set_version_id=$2 AND analysis_profile_version=1 ORDER BY run_number DESC LIMIT 1) ar ON true
          WHERE d.application_id=$1`, [id,app.rule_set_version_id]);
        for (const v of versions.rows) {
          if (v.status === "cancelled") {
            await client.query("UPDATE analysis_runs SET is_latest_for_version=false WHERE document_version_id=$1 AND id<>$2 AND is_latest_for_version",[v.id,v.run_id]);
            await client.query("UPDATE analysis_runs SET is_active=false,is_latest_for_version=true,requires_human_review=true WHERE id=$1",[v.run_id]);
          }
          if (!v.run_id) {
            await client.query(`INSERT INTO analysis_runs(id,document_version_id,rule_set_version_id,policy_version_id,
              analysis_profile_version,run_number,trigger_kind,status,is_active,is_latest_for_version,ai_execution)
              VALUES($1,$2,$3,$4,1,1,'auto_submit','queued',true,false,$5)`,
              [randomUUID(),v.id,app.rule_set_version_id,app.policy_version_id,JSON.stringify(mockExecution)]);
          }
        }
        if (app.status === "GONDERILDI") {
          await advance(client,id,app.version,app.status,"ON_INCELEMEDE","T04");
        } else if (versions.rows.every(v => v.run_id && ["completed","failed","cancelled"].includes(v.status))) {
          await advance(client,id,app.version,app.status,"KOMISYON_INCELEMESINDE","T05");
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      const e = error as NodeJS.ErrnoException;
      console.error(JSON.stringify({ event:"application_reconcile_retry", applicationId:id, errorName:e.name || "Error", errorCode:e.code ?? "unknown" }));
    } finally { client.release(); }
  }
  const pending = await pool.query(`SELECT ar.id FROM analysis_runs ar
    JOIN document_versions dv ON dv.id=ar.document_version_id AND dv.is_current
    JOIN documents d ON d.id=dv.document_id JOIN internship_applications a ON a.id=d.application_id
    WHERE ar.status='queued' AND a.status IN ('GONDERILDI','ON_INCELEMEDE')
      AND ar.rule_set_version_id=a.rule_set_version_id`);
  return pending.rows.map(row => row.id as string);
}
