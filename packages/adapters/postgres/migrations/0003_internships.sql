CREATE TABLE student_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  department_id uuid NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  student_number varchar(80) NOT NULL,
  contact_email varchar(254) NOT NULL,
  phone varchar(40),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (department_id, student_number)
);
CREATE TABLE companies (
  id uuid PRIMARY KEY,
  name varchar(200) NOT NULL CHECK (length(trim(name)) > 0),
  sector varchar(200),
  city varchar(100),
  tax_ref_masked varchar(80)
);
CREATE UNIQUE INDEX companies_normalized_uq ON companies
  (lower(trim(name)), coalesce(lower(trim(sector)), ''), coalesce(lower(trim(city)), ''));
CREATE TABLE internship_applications (
  id uuid PRIMARY KEY,
  student_id uuid NOT NULL REFERENCES student_profiles(user_id) ON DELETE RESTRICT,
  department_id uuid NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  term_id uuid NOT NULL REFERENCES academic_terms(id) ON DELETE RESTRICT,
  company_id uuid REFERENCES companies(id) ON DELETE RESTRICT,
  company_draft jsonb,
  policy_version_id uuid NOT NULL REFERENCES policy_versions(id) ON DELETE RESTRICT,
  rule_set_version_id uuid NOT NULL REFERENCES rule_set_versions(id) ON DELETE RESTRICT,
  internship_type varchar(200) NOT NULL,
  status varchar(32) NOT NULL CHECK (status IN ('TASLAK','GONDERILDI','ON_INCELEMEDE','KOMISYON_INCELEMESINDE','DUZELTME_ISTENDI','ONAYLANDI','REDDEDILDI','IPTAL_EDILDI')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  planned_start_date date,
  planned_end_date date,
  ai_warning_acknowledged_at timestamptz,
  submitted_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (planned_start_date IS NULL OR planned_end_date IS NULL OR planned_end_date >= planned_start_date)
);
CREATE INDEX internship_applications_student_idx ON internship_applications(student_id, id);
CREATE INDEX internship_applications_department_idx ON internship_applications(department_id, id);
CREATE TABLE application_status_events (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES internship_applications(id) ON DELETE RESTRICT,
  transition_id varchar(3) NOT NULL CHECK (transition_id ~ '^T(0[0-9]|1[0-2])$'),
  from_status varchar(32),
  to_status varchar(32) NOT NULL,
  actor_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  actor_role identity_role NOT NULL,
  reason varchar(1000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX application_status_events_application_idx ON application_status_events(application_id, created_at, id);
CREATE FUNCTION reject_application_event_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Application status events are append only';
END;
$$;
CREATE TRIGGER application_status_events_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON application_status_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_application_event_mutation();
