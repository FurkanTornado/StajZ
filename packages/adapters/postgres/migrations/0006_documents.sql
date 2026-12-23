-- Belge sürümleri, güvenli depo kayıtları ve analiz geçmişi.
CREATE TABLE storage_objects (
  id uuid PRIMARY KEY,
  bucket varchar(120) NOT NULL,
  storage_key varchar(500) NOT NULL,
  checksum char(64) NOT NULL,
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  encryption_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bucket, storage_key)
);

CREATE TABLE rule_set_document_types (
  rule_set_version_id uuid NOT NULL REFERENCES rule_set_versions(id) ON DELETE RESTRICT,
  application_document_type varchar(80) NOT NULL CHECK (length(btrim(application_document_type)) > 0),
  required boolean NOT NULL DEFAULT false,
  accepted_formats text[] NOT NULL CHECK (cardinality(accepted_formats) > 0),
  PRIMARY KEY (rule_set_version_id, application_document_type),
  CHECK (accepted_formats <@ ARRAY['pdf','jpeg','png','docx','xlsx']::text[])
);
CREATE FUNCTION protect_rule_set_document_type_immutability() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_status varchar(20);
  profile_id uuid;
BEGIN
  profile_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.rule_set_version_id ELSE NEW.rule_set_version_id END;
  SELECT status INTO parent_status FROM rule_set_versions WHERE id=profile_id;
  IF parent_status <> 'draft' AND current_setting('stajz.seed_profile_document_types', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'document types of non-draft rule profiles are immutable';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rule_set_document_types_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON rule_set_document_types
  FOR EACH ROW EXECUTE FUNCTION protect_rule_set_document_type_immutability();

CREATE TABLE documents (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES internship_applications(id) ON DELETE RESTRICT,
  application_document_type varchar(80) NOT NULL CHECK (length(btrim(application_document_type)) > 0),
  current_version_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (application_id, application_document_type)
);

CREATE TABLE document_versions (
  id uuid PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
  version_number integer NOT NULL CHECK (version_number > 0),
  storage_object_id uuid NOT NULL UNIQUE REFERENCES storage_objects(id) ON DELETE RESTRICT,
  sha256 char(64) NOT NULL,
  document_type varchar(20) NOT NULL CHECK (document_type IN ('pdf','jpeg','png','docx','xlsx')),
  mime_type varchar(160) NOT NULL,
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  file_name_safe varchar(255) NOT NULL,
  scan_status varchar(20) NOT NULL CHECK (scan_status IN ('clean','infected')),
  is_current boolean NOT NULL DEFAULT true,
  uploaded_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version_number)
);
CREATE UNIQUE INDEX document_versions_current_uq ON document_versions(document_id) WHERE is_current;
ALTER TABLE documents ADD CONSTRAINT documents_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES document_versions(id) ON DELETE RESTRICT;
CREATE INDEX documents_application_idx ON documents(application_id, application_document_type);

CREATE TABLE analysis_runs (
  id uuid PRIMARY KEY,
  document_version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE RESTRICT,
  rule_set_version_id uuid NOT NULL REFERENCES rule_set_versions(id) ON DELETE RESTRICT,
  policy_version_id uuid NOT NULL REFERENCES policy_versions(id) ON DELETE RESTRICT,
  analysis_profile_version integer NOT NULL CHECK (analysis_profile_version > 0),
  run_number integer NOT NULL CHECK (run_number > 0),
  trigger_kind varchar(40) NOT NULL CHECK (trigger_kind IN ('auto_upload','auto_submit','manual_retry','model_profile_change')),
  background_job_id text,
  status varchar(20) NOT NULL CHECK (status IN ('queued','running','completed','failed','cancelled')),
  is_active boolean NOT NULL DEFAULT true,
  is_latest_for_version boolean NOT NULL DEFAULT true,
  requires_human_review boolean NOT NULL DEFAULT false,
  ai_execution jsonb NOT NULL,
  error_summary varchar(300),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  UNIQUE (document_version_id, rule_set_version_id, analysis_profile_version, run_number),
  UNIQUE (background_job_id)
);
CREATE UNIQUE INDEX analysis_runs_active_uq
  ON analysis_runs(document_version_id, rule_set_version_id, analysis_profile_version) WHERE is_active;
CREATE UNIQUE INDEX analysis_runs_latest_uq ON analysis_runs(document_version_id) WHERE is_latest_for_version;
CREATE INDEX analysis_runs_version_created_idx ON analysis_runs(document_version_id, created_at DESC, id DESC);

CREATE TABLE evidence_locations (
  id uuid PRIMARY KEY,
  document_version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE RESTRICT,
  kind varchar(30) NOT NULL CHECK (kind IN ('document','page_region','docx_paragraph','docx_table_cell','xlsx_cell')),
  location_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE findings (
  id uuid PRIMARY KEY,
  analysis_run_id uuid NOT NULL REFERENCES analysis_runs(id) ON DELETE RESTRICT,
  document_version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE RESTRICT,
  rule_id varchar(80) NOT NULL,
  rule_version varchar(80) NOT NULL,
  status varchar(30) NOT NULL CHECK (status IN ('pass','issue','uncertain','not_applicable','technical_error')),
  source_type varchar(30) NOT NULL CHECK (source_type IN ('deterministic_rule','ai','system')),
  blocks_submission boolean NOT NULL DEFAULT false,
  requires_human_review boolean NOT NULL DEFAULT false,
  ai_execution jsonb,
  expected text,
  observed text,
  explanation text NOT NULL,
  evidence_location_id uuid REFERENCES evidence_locations(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (analysis_run_id, rule_id),
  CHECK (NOT blocks_submission OR (source_type = 'deterministic_rule' AND status = 'issue'))
);
CREATE INDEX findings_version_run_idx ON findings(document_version_id, analysis_run_id, rule_id);

CREATE FUNCTION protect_document_version_immutability() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.document_id IS DISTINCT FROM OLD.document_id
    OR NEW.version_number IS DISTINCT FROM OLD.version_number
    OR NEW.storage_object_id IS DISTINCT FROM OLD.storage_object_id
    OR NEW.sha256 IS DISTINCT FROM OLD.sha256
    OR NEW.mime_type IS DISTINCT FROM OLD.mime_type
    OR NEW.byte_size IS DISTINCT FROM OLD.byte_size
    OR NEW.file_name_safe IS DISTINCT FROM OLD.file_name_safe
    OR NEW.scan_status IS DISTINCT FROM OLD.scan_status
    OR NEW.uploaded_by_user_id IS DISTINCT FROM OLD.uploaded_by_user_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'document versions are immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER document_versions_immutable BEFORE UPDATE OR DELETE ON document_versions
  FOR EACH ROW EXECUTE FUNCTION protect_document_version_immutability();

CREATE FUNCTION protect_document_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END;
$$;
CREATE TRIGGER rule_set_document_types_no_truncate BEFORE TRUNCATE ON rule_set_document_types
  FOR EACH STATEMENT EXECUTE FUNCTION protect_document_history_mutation();
CREATE TRIGGER document_versions_no_truncate BEFORE TRUNCATE ON document_versions
  FOR EACH STATEMENT EXECUTE FUNCTION protect_document_history_mutation();
CREATE TRIGGER evidence_locations_immutable BEFORE UPDATE OR DELETE ON evidence_locations
  FOR EACH ROW EXECUTE FUNCTION protect_document_history_mutation();
CREATE TRIGGER evidence_locations_no_truncate BEFORE TRUNCATE ON evidence_locations
  FOR EACH STATEMENT EXECUTE FUNCTION protect_document_history_mutation();
CREATE TRIGGER findings_immutable BEFORE UPDATE OR DELETE ON findings
  FOR EACH ROW EXECUTE FUNCTION protect_document_history_mutation();
CREATE TRIGGER findings_no_truncate BEFORE TRUNCATE ON findings
  FOR EACH STATEMENT EXECUTE FUNCTION protect_document_history_mutation();

ALTER TABLE knowledge_versions
  ADD COLUMN storage_object_id uuid REFERENCES storage_objects(id) ON DELETE RESTRICT;
