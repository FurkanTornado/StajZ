-- Birden çok modülün ortak kullandığı tablolar. Modüle özel tablolar 0003 ve sonrasındadır.
CREATE TABLE academic_terms (
  id uuid PRIMARY KEY,
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE RESTRICT,
  code varchar(80) NOT NULL,
  name varchar(200) NOT NULL,
  starts_at date NOT NULL,
  ends_at date NOT NULL,
  active boolean NOT NULL DEFAULT false,
  CONSTRAINT academic_terms_code_uq UNIQUE (institution_id, code),
  CONSTRAINT academic_terms_range_ck CHECK (ends_at > starts_at)
);

CREATE TABLE policy_profiles (
  id uuid PRIMARY KEY,
  department_id uuid NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  code varchar(80) NOT NULL,
  name varchar(200) NOT NULL,
  CONSTRAINT policy_profiles_code_uq UNIQUE (department_id, code)
);

CREATE TABLE policy_versions (
  id uuid PRIMARY KEY,
  policy_profile_id uuid NOT NULL REFERENCES policy_profiles(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  source_ref varchar(500) NOT NULL,
  is_institution_verified boolean NOT NULL DEFAULT false,
  effective_from date NOT NULL,
  effective_to date,
  CONSTRAINT policy_versions_version_uq UNIQUE (policy_profile_id, version),
  CONSTRAINT policy_versions_range_ck CHECK (effective_to IS NULL OR effective_to >= effective_from)
);

CREATE TABLE rule_set_versions (
  id uuid PRIMARY KEY,
  policy_version_id uuid NOT NULL REFERENCES policy_versions(id) ON DELETE RESTRICT,
  department_id uuid NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  term_id uuid NOT NULL REFERENCES academic_terms(id) ON DELETE RESTRICT,
  internship_type varchar(80) NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  status varchar(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  is_active boolean GENERATED ALWAYS AS (status = 'active') STORED,
  accepted_document_types text[] NOT NULL,
  is_institution_verified boolean NOT NULL DEFAULT false,
  source_ref varchar(500) NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rule_set_versions_version_uq UNIQUE (department_id, term_id, internship_type, version)
);
CREATE UNIQUE INDEX rule_set_versions_active_uq
  ON rule_set_versions(department_id, term_id, internship_type) WHERE status = 'active';

CREATE TABLE calendar_rules (
  id uuid PRIMARY KEY,
  rule_set_version_id uuid NOT NULL REFERENCES rule_set_versions(id) ON DELETE RESTRICT,
  parameter_key varchar(80) NOT NULL,
  value varchar(200) NOT NULL,
  unit varchar(40) NOT NULL,
  CONSTRAINT calendar_rules_parameter_uq UNIQUE (rule_set_version_id, parameter_key)
);

CREATE TABLE academic_calendars (
  id uuid PRIMARY KEY,
  department_id uuid NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  term_id uuid NOT NULL REFERENCES academic_terms(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CONSTRAINT academic_calendars_scope_uq UNIQUE (department_id, term_id)
);

CREATE TABLE academic_calendar_events (
  id uuid PRIMARY KEY,
  calendar_id uuid NOT NULL REFERENCES academic_calendars(id) ON DELETE CASCADE,
  event_type varchar(80) NOT NULL,
  label varchar(200) NOT NULL,
  event_date date,
  is_published boolean NOT NULL DEFAULT false,
  published_at timestamptz,
  source_ref varchar(500),
  CONSTRAINT academic_calendar_events_type_uq UNIQUE (calendar_id, event_type),
  CONSTRAINT academic_calendar_events_published_ck CHECK (NOT is_published OR (event_date IS NOT NULL AND published_at IS NOT NULL))
);

CREATE TABLE knowledge_documents (
  id uuid PRIMARY KEY,
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE RESTRICT,
  department_id uuid REFERENCES departments(id) ON DELETE RESTRICT,
  term_id uuid REFERENCES academic_terms(id) ON DELETE RESTRICT,
  doc_type varchar(80) NOT NULL,
  title varchar(300) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE knowledge_versions (
  id uuid PRIMARY KEY,
  knowledge_document_id uuid NOT NULL REFERENCES knowledge_documents(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  status varchar(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  effective_from date NOT NULL,
  effective_to date,
  source_ref varchar(500) NOT NULL,
  is_institution_verified boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT knowledge_versions_version_uq UNIQUE (knowledge_document_id, version),
  CONSTRAINT knowledge_versions_range_ck CHECK (effective_to IS NULL OR effective_to >= effective_from)
);

CREATE TABLE knowledge_chunks (
  id uuid PRIMARY KEY,
  knowledge_version_id uuid NOT NULL REFERENCES knowledge_versions(id) ON DELETE RESTRICT,
  position integer NOT NULL CHECK (position > 0),
  page_or_section_ref varchar(200) NOT NULL,
  content_text text NOT NULL CHECK (length(content_text) > 0),
  CONSTRAINT knowledge_chunks_position_uq UNIQUE (knowledge_version_id, position)
);

CREATE TABLE idempotency_records (
  id uuid PRIMARY KEY,
  scope_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint_key varchar(200) NOT NULL,
  idempotency_key varchar(200) NOT NULL,
  request_hash char(64) NOT NULL,
  response_status integer NOT NULL,
  response_body jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT idempotency_records_scope_uq UNIQUE (scope_user_id, endpoint_key, idempotency_key)
);
