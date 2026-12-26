-- T05 bildirimindeki uyarı sayısını güncel bulgu tanımına taşır.
CREATE OR REPLACE FUNCTION notify_application_transition() RETURNS trigger LANGUAGE plpgsql AS $$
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
    SELECT count(f.id) FILTER (WHERE f.status='issue' AND NOT f.blocks_submission)::int,
      count(f.id) FILTER (WHERE f.status='uncertain')::int,
      count(DISTINCT dv.id) FILTER (WHERE ar.status IN ('failed','cancelled') OR f.status='technical_error')::int
      INTO ai_count,uncertain_count,technical_count
      FROM documents d JOIN document_versions dv ON dv.id=d.current_version_id AND dv.is_current
      JOIN analysis_runs ar ON ar.document_version_id=dv.id AND ar.is_latest_for_version
      LEFT JOIN findings f ON f.analysis_run_id=ar.id WHERE d.application_id=a.id;
    message := heading || ' · Uyarı: ' || ai_count || ' · Belirsiz: ' || uncertain_count || ' · Teknik hata: ' || technical_count;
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
