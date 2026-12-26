-- Adds the temporary project decision for the 2027 summer internship end date.
SET LOCAL stajz.seed_profile_document_types = 'on';

DO $$
DECLARE
  old_id uuid;
  new_id uuid;
  active_id uuid;
  next_version integer;
  rule_offset integer;
BEGIN
  FOR old_id, new_id, rule_offset IN
    SELECT * FROM (VALUES
      ('00000000-0000-4000-8000-000000000733'::uuid, '00000000-0000-4000-8000-000000000735'::uuid, 920),
      ('00000000-0000-4000-8000-000000000734'::uuid, '00000000-0000-4000-8000-000000000736'::uuid, 940)
    ) AS profiles(old_id, new_id, rule_offset)
  LOOP
    SELECT id INTO active_id FROM rule_set_versions
    WHERE department_id = (SELECT department_id FROM rule_set_versions WHERE id=old_id)
      AND term_id = (SELECT term_id FROM rule_set_versions WHERE id=old_id)
      AND internship_type = (SELECT internship_type FROM rule_set_versions WHERE id=old_id)
      AND status='active';
    IF active_id IS DISTINCT FROM old_id THEN CONTINUE; END IF;

    UPDATE rule_set_versions SET status='archived', revision=revision+1 WHERE id=old_id AND status='active';
    SELECT COALESCE(MAX(version),0)+1 INTO next_version FROM rule_set_versions
      WHERE department_id=(SELECT department_id FROM rule_set_versions WHERE id=old_id)
        AND term_id=(SELECT term_id FROM rule_set_versions WHERE id=old_id)
        AND internship_type=(SELECT internship_type FROM rule_set_versions WHERE id=old_id);
    INSERT INTO rule_set_versions (id,policy_version_id,department_id,term_id,internship_type,version,status,accepted_document_types,is_institution_verified,source_ref,revision)
      SELECT new_id,policy_version_id,department_id,term_id,internship_type,next_version,'active',accepted_document_types,is_institution_verified,
        'EK-1 takvim 2027 bitişi: 01.10.2027 geçici proje kararı (26.12.2026); kurum takvimi yayımlanınca değiştirilecek',1
      FROM rule_set_versions WHERE id=old_id;
    INSERT INTO rule_set_document_types(rule_set_version_id,application_document_type,required,accepted_formats)
      SELECT new_id,application_document_type,required,accepted_formats FROM rule_set_document_types WHERE rule_set_version_id=old_id;
    INSERT INTO calendar_rules(id,rule_set_version_id,parameter_key,value,unit)
      SELECT ('00000000-0000-4000-8000-' || lpad((rule_offset + row_number() OVER (ORDER BY parameter_key))::text,12,'0'))::uuid,
        new_id,parameter_key,
        CASE WHEN parameter_key='EK1-26:calendar:2027' THEN jsonb_set(value::jsonb,'{end}','"2027-10-01"')::text ELSE value END,
        unit
      FROM calendar_rules WHERE rule_set_version_id=old_id;
  END LOOP;
END;
$$;
