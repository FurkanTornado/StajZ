-- Bilgi merkezi cevap düzeltmeleri, temel sistem ayarları ve değişmezlik koruma kuralları.
-- 0003 migration'ına bağlı değildir; yalnız 0001 ve 0002 tablolarına referans verir.

CREATE TABLE faq_corrections (
  id uuid PRIMARY KEY,
  department_id uuid NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  question_normalized text NOT NULL CHECK (length(btrim(question_normalized)) > 0),
  corrected_answer text NOT NULL CHECK (length(btrim(corrected_answer)) > 0),
  source_knowledge_version_id uuid REFERENCES knowledge_versions(id) ON DELETE RESTRICT,
  pii_scrubbed boolean NOT NULL DEFAULT false,
  status varchar(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  approved_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT faq_corrections_published_pii_ck CHECK (status <> 'published' OR pii_scrubbed = true)
);
CREATE INDEX faq_corrections_dept_status_idx ON faq_corrections(department_id, status, updated_at DESC, id DESC);

CREATE TABLE system_settings (
  id uuid PRIMARY KEY,
  setting_key varchar(100) NOT NULL CHECK (setting_key IN (
    'ai.external_data_transfer_enabled',
    'ai.default_mode',
    'knowledge.default_page_size',
    'calendar.unpublished_notice',
    'review.require_revision_reason'
  )),
  department_id uuid REFERENCES departments(id) ON DELETE RESTRICT,
  value_json jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT system_settings_external_ai_disabled_ck CHECK (
    setting_key <> 'ai.external_data_transfer_enabled' OR value_json = 'false'::jsonb
  )
);
CREATE UNIQUE INDEX system_settings_global_uq ON system_settings(setting_key) WHERE department_id IS NULL;
CREATE UNIQUE INDEX system_settings_department_uq ON system_settings(setting_key, department_id) WHERE department_id IS NOT NULL;

CREATE FUNCTION protect_knowledge_version_immutability() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('published', 'archived') THEN
      RAISE EXCEPTION 'published or archived knowledge_versions cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'draft' AND NEW.status = 'archived' THEN
    RAISE EXCEPTION 'draft knowledge_versions cannot transition directly to archived';
  END IF;

  IF OLD.status IN ('published', 'archived') THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.knowledge_document_id IS DISTINCT FROM OLD.knowledge_document_id
      OR NEW.version IS DISTINCT FROM OLD.version
      OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
      OR NEW.effective_to IS DISTINCT FROM OLD.effective_to
      OR NEW.source_ref IS DISTINCT FROM OLD.source_ref
      OR NEW.is_institution_verified IS DISTINCT FROM OLD.is_institution_verified
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'published or archived knowledge_versions content is immutable';
    END IF;

    IF OLD.status = 'published' AND NEW.status NOT IN ('published', 'archived') THEN
      RAISE EXCEPTION 'published knowledge_versions cannot revert to draft';
    END IF;

    IF OLD.status = 'archived' AND NEW.status IS DISTINCT FROM 'archived' THEN
      RAISE EXCEPTION 'archived knowledge_versions status cannot be changed';
    END IF;

    IF NEW.revision < OLD.revision THEN
      RAISE EXCEPTION 'knowledge_versions revision cannot decrease';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER knowledge_versions_immutability
  BEFORE UPDATE OR DELETE ON knowledge_versions
  FOR EACH ROW EXECUTE FUNCTION protect_knowledge_version_immutability();

CREATE FUNCTION protect_knowledge_chunk_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  old_status varchar(20);
  new_status varchar(20);
BEGIN
  SELECT status INTO old_status FROM knowledge_versions WHERE id = OLD.knowledge_version_id;
  IF old_status IN ('published', 'archived') THEN
    RAISE EXCEPTION 'knowledge_chunks of published or archived versions are immutable';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.knowledge_version_id IS DISTINCT FROM OLD.knowledge_version_id THEN
    SELECT status INTO new_status FROM knowledge_versions WHERE id = NEW.knowledge_version_id;
    IF new_status IN ('published', 'archived') THEN
      RAISE EXCEPTION 'cannot move knowledge_chunks into published or archived version';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER knowledge_chunks_protect_mutation
  BEFORE UPDATE OR DELETE ON knowledge_chunks
  FOR EACH ROW EXECUTE FUNCTION protect_knowledge_chunk_mutation();

CREATE FUNCTION protect_knowledge_chunk_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_status varchar(20);
  parent_revision integer;
  parent_xmin xid;
  current_xid xid;
BEGIN
  SELECT status, revision, xmin INTO parent_status, parent_revision, parent_xmin
  FROM knowledge_versions
  WHERE id = NEW.knowledge_version_id;

  current_xid := ((pg_current_xact_id()::text::bigint % 4294967296)::text)::xid;
  IF parent_status IN ('published', 'archived') AND NOT (parent_xmin = current_xid AND parent_revision = 1) THEN
    RAISE EXCEPTION 'cannot insert knowledge_chunks into published or archived version';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER knowledge_chunks_protect_insert
  AFTER INSERT ON knowledge_chunks
  FOR EACH ROW EXECUTE FUNCTION protect_knowledge_chunk_insert();

CREATE FUNCTION protect_rule_set_version_immutability() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'non-draft rule_set_versions cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status <> 'draft' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.policy_version_id IS DISTINCT FROM OLD.policy_version_id
      OR NEW.department_id IS DISTINCT FROM OLD.department_id
      OR NEW.term_id IS DISTINCT FROM OLD.term_id
      OR NEW.internship_type IS DISTINCT FROM OLD.internship_type
      OR NEW.version IS DISTINCT FROM OLD.version
      OR NEW.accepted_document_types IS DISTINCT FROM OLD.accepted_document_types
      OR NEW.is_institution_verified IS DISTINCT FROM OLD.is_institution_verified
      OR NEW.source_ref IS DISTINCT FROM OLD.source_ref
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'non-draft rule_set_versions content is immutable';
    END IF;

    IF OLD.status = 'active' AND NEW.status NOT IN ('active', 'archived') THEN
      RAISE EXCEPTION 'active rule_set_versions can only transition to archived';
    END IF;

    IF OLD.status = 'archived' AND NEW.status IS DISTINCT FROM 'archived' THEN
      RAISE EXCEPTION 'archived rule_set_versions status cannot be changed';
    END IF;

    IF NEW.revision < OLD.revision THEN
      RAISE EXCEPTION 'rule_set_versions revision cannot decrease';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER rule_set_versions_immutability
  BEFORE UPDATE OR DELETE ON rule_set_versions
  FOR EACH ROW EXECUTE FUNCTION protect_rule_set_version_immutability();

CREATE FUNCTION protect_calendar_rule_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  old_status varchar(20);
  new_status varchar(20);
BEGIN
  SELECT status INTO old_status FROM rule_set_versions WHERE id = OLD.rule_set_version_id;
  IF old_status <> 'draft' THEN
    RAISE EXCEPTION 'calendar_rules of non-draft rule_set_versions are immutable';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.rule_set_version_id IS DISTINCT FROM OLD.rule_set_version_id THEN
    SELECT status INTO new_status FROM rule_set_versions WHERE id = NEW.rule_set_version_id;
    IF new_status <> 'draft' THEN
      RAISE EXCEPTION 'cannot move calendar_rules into non-draft rule_set_versions';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER calendar_rules_protect_mutation
  BEFORE UPDATE OR DELETE ON calendar_rules
  FOR EACH ROW EXECUTE FUNCTION protect_calendar_rule_mutation();

CREATE FUNCTION protect_calendar_rule_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_status varchar(20);
  parent_revision integer;
  parent_xmin xid;
  current_xid xid;
BEGIN
  SELECT status, revision, xmin INTO parent_status, parent_revision, parent_xmin
  FROM rule_set_versions
  WHERE id = NEW.rule_set_version_id;

  current_xid := ((pg_current_xact_id()::text::bigint % 4294967296)::text)::xid;
  IF parent_status <> 'draft' AND NOT (parent_xmin = current_xid AND parent_revision = 1) THEN
    RAISE EXCEPTION 'cannot insert calendar_rules into non-draft rule_set_versions';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER calendar_rules_protect_insert
  AFTER INSERT ON calendar_rules
  FOR EACH ROW EXECUTE FUNCTION protect_calendar_rule_insert();

CREATE FUNCTION reject_versioned_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'versioned history tables cannot be truncated';
END;
$$;

CREATE TRIGGER knowledge_versions_no_truncate
  BEFORE TRUNCATE ON knowledge_versions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_versioned_truncate();

CREATE TRIGGER knowledge_chunks_no_truncate
  BEFORE TRUNCATE ON knowledge_chunks
  FOR EACH STATEMENT EXECUTE FUNCTION reject_versioned_truncate();

CREATE TRIGGER rule_set_versions_no_truncate
  BEFORE TRUNCATE ON rule_set_versions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_versioned_truncate();

CREATE TRIGGER calendar_rules_no_truncate
  BEFORE TRUNCATE ON calendar_rules
  FOR EACH STATEMENT EXECUTE FUNCTION reject_versioned_truncate();
