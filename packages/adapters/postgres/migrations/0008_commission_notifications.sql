-- Sistem aktörleri kullanıcı rolü atamalarından ayrı tutulur.
ALTER TABLE application_status_events ALTER COLUMN actor_role TYPE text USING actor_role::text;
ALTER TABLE application_status_events ADD CONSTRAINT application_event_actor_ck CHECK (
  (actor_role='system' AND actor_user_id IS NULL) OR
  (actor_role IN ('student','commission','admin') AND actor_user_id IS NOT NULL)
);
ALTER TABLE audit_events ALTER COLUMN actor_role TYPE text USING actor_role::text;
ALTER TABLE audit_events ADD CONSTRAINT audit_actor_role_ck CHECK (actor_role IN ('student','commission','admin','system'));

CREATE TABLE review_decisions (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES internship_applications(id),
  decision_type varchar(20) NOT NULL CHECK (decision_type IN ('revision','approve','reject','cancel')),
  actor_user_id uuid NOT NULL REFERENCES users(id),
  reason varchar(1000) NOT NULL CHECK (length(btrim(reason)) > 0),
  internal_note varchar(1000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_decisions_application_idx ON review_decisions(application_id,created_at,id);
ALTER TABLE document_versions ADD CONSTRAINT document_versions_id_document_uq UNIQUE(id,document_id);
CREATE TABLE review_decision_document_versions (
  decision_id uuid NOT NULL REFERENCES review_decisions(id),
  document_id uuid NOT NULL REFERENCES documents(id),
  version_id uuid NOT NULL REFERENCES document_versions(id),
  PRIMARY KEY(decision_id,document_id),
  UNIQUE(decision_id,version_id),
  FOREIGN KEY(version_id,document_id) REFERENCES document_versions(id,document_id)
);
CREATE TABLE review_revision_items (
  id uuid PRIMARY KEY,
  decision_id uuid NOT NULL REFERENCES review_decisions(id),
  rule_id varchar(80),
  document_version_id uuid REFERENCES document_versions(id),
  location_ref jsonb,
  note varchar(1000) NOT NULL CHECK (length(btrim(note)) > 0)
);
CREATE TRIGGER review_decisions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON review_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION protect_document_history_mutation();
CREATE TRIGGER review_snapshot_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON review_decision_document_versions
  FOR EACH STATEMENT EXECUTE FUNCTION protect_document_history_mutation();
CREATE TRIGGER review_items_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON review_revision_items
  FOR EACH STATEMENT EXECUTE FUNCTION protect_document_history_mutation();

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id uuid NOT NULL REFERENCES users(id),
  status_event_id uuid NOT NULL REFERENCES application_status_events(id),
  event_type varchar(40) NOT NULL,
  title varchar(200) NOT NULL,
  body varchar(1000) NOT NULL,
  target_type varchar(40) NOT NULL DEFAULT 'application',
  target_id uuid NOT NULL REFERENCES internship_applications(id),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recipient_user_id,status_event_id)
);
CREATE INDEX notifications_recipient_idx ON notifications(recipient_user_id,created_at DESC,id DESC);

-- Durum olayı ve alıcılar aynı transaction içinde kaydedilir.
CREATE FUNCTION notify_application_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a internship_applications%ROWTYPE; heading text; message text; technical_count integer; ai_count integer; uncertain_count integer; company_name text; commission_message text;
BEGIN
  SELECT * INTO a FROM internship_applications WHERE id=NEW.application_id;
  IF NEW.transition_id NOT IN ('T02','T03','T05','T06','T08','T09','T10','T11','T12') THEN RETURN NEW; END IF;
  heading := CASE NEW.transition_id
    WHEN 'T02' THEN 'Başvuru alındı' WHEN 'T03' THEN 'Taslak iptal edildi'
    WHEN 'T05' THEN 'Komisyon incelemesine hazır' WHEN 'T06' THEN 'Düzeltme istendi'
    WHEN 'T08' THEN 'Düzeltme yanıtı alındı' WHEN 'T09' THEN 'Başvuru onaylandı'
    WHEN 'T10' THEN 'Başvuru reddedildi' ELSE 'Başvuru iptal edildi' END;
  message := heading;
  IF NEW.transition_id='T05' THEN
    SELECT count(f.id) FILTER (WHERE f.source_type='ai' AND f.status='issue')::int,
      count(f.id) FILTER (WHERE f.status='uncertain')::int,
      count(DISTINCT dv.id) FILTER (WHERE ar.status IN ('failed','cancelled') OR f.status='technical_error')::int
      INTO ai_count,uncertain_count,technical_count
      FROM documents d JOIN document_versions dv ON dv.id=d.current_version_id AND dv.is_current
      JOIN analysis_runs ar ON ar.document_version_id=dv.id AND ar.is_latest_for_version
      LEFT JOIN findings f ON f.analysis_run_id=ar.id WHERE d.application_id=a.id;
    message := heading || ' · AI uyarısı: ' || ai_count || ' · Belirsiz: ' || uncertain_count || ' · Teknik hata: ' || technical_count;
  END IF;
  IF NEW.transition_id IN ('T06','T10','T11','T12') AND NEW.reason IS NOT NULL THEN
    message := left(heading || ': ' || NEW.reason,1000);
  END IF;
  IF NEW.transition_id <> 'T12' OR NEW.actor_role='commission' THEN
    INSERT INTO notifications(recipient_user_id,status_event_id,event_type,title,body,target_id)
      VALUES(a.student_id,NEW.id,NEW.transition_id,heading,message,a.id) ON CONFLICT DO NOTHING;
  END IF;
  IF NEW.transition_id IN ('T02','T05','T08') OR (NEW.transition_id='T12' AND NEW.actor_role='student') THEN
    SELECT name INTO company_name FROM companies WHERE id=a.company_id;
    commission_message := left(message || coalesce(' · Firma: ' || company_name,''),1000);
    INSERT INTO notifications(recipient_user_id,status_event_id,event_type,title,body,target_id)
      SELECT DISTINCT u.id,NEW.id,NEW.transition_id,heading,commission_message,a.id
      FROM role_assignments r JOIN users u ON u.id=r.user_id
      WHERE r.role='commission' AND r.department_id=a.department_id AND u.active
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER application_transition_notifications AFTER INSERT ON application_status_events
  FOR EACH ROW EXECUTE FUNCTION notify_application_transition();

CREATE TABLE system_transition_keys (key text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
