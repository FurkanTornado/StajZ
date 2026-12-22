CREATE TYPE identity_role AS ENUM ('student', 'commission', 'admin');

CREATE TABLE institutions (
  id uuid PRIMARY KEY,
  code varchar(80) NOT NULL UNIQUE,
  name varchar(200) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE departments (
  id uuid PRIMARY KEY,
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE RESTRICT,
  code varchar(80) NOT NULL,
  name varchar(200) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT departments_institution_code_uq UNIQUE (institution_id, code)
);

CREATE TABLE users (
  id uuid PRIMARY KEY,
  account_handle varchar(100) NOT NULL UNIQUE,
  display_name varchar(200) NOT NULL,
  is_synthetic boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE role_assignments (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role identity_role NOT NULL,
  department_id uuid REFERENCES departments(id) ON DELETE RESTRICT,
  CONSTRAINT role_assignments_department_scope_ck CHECK (
    (role = 'admin' AND department_id IS NULL) OR
    (role IN ('student', 'commission') AND department_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX role_assignments_global_uq ON role_assignments(user_id, role) WHERE department_id IS NULL;
CREATE UNIQUE INDEX role_assignments_department_uq ON role_assignments(user_id, role, department_id) WHERE department_id IS NOT NULL;

CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash char(64) NOT NULL UNIQUE,
  csrf_token_hash char(64) NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_expiry_idx ON sessions(user_id, expires_at);

CREATE TABLE audit_events (
  id uuid PRIMARY KEY,
  actor_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  actor_role identity_role NOT NULL,
  action varchar(100) NOT NULL,
  target_type varchar(100) NOT NULL,
  target_id varchar(200) NOT NULL,
  department_id uuid REFERENCES departments(id) ON DELETE RESTRICT,
  request_id varchar(128) NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_created_at_idx ON audit_events(created_at);

CREATE FUNCTION reject_audit_event_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END;
$$;
CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION reject_audit_event_mutation();
CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_event_mutation();
