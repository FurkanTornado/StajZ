-- Installs a new EK-1 rule-set version only while the corresponding v1 seed is active.
SET LOCAL stajz.seed_profile_document_types = 'on';

DO $$
DECLARE
  seed_profile record;
  active_version_id uuid;
  next_version integer;
BEGIN
  FOR seed_profile IN
    SELECT * FROM (VALUES
      ('00000000-0000-4000-8000-000000000731'::uuid, '00000000-0000-4000-8000-000000000733'::uuid),
      ('00000000-0000-4000-8000-000000000732'::uuid, '00000000-0000-4000-8000-000000000734'::uuid)
    ) AS profiles(old_id, new_id)
  LOOP
    SELECT id INTO active_version_id
    FROM rule_set_versions
    WHERE department_id = (SELECT department_id FROM rule_set_versions WHERE id = seed_profile.old_id)
      AND term_id = (SELECT term_id FROM rule_set_versions WHERE id = seed_profile.old_id)
      AND internship_type = (SELECT internship_type FROM rule_set_versions WHERE id = seed_profile.old_id)
      AND status = 'active';

    IF active_version_id IS DISTINCT FROM seed_profile.old_id THEN
      CONTINUE;
    END IF;

    UPDATE rule_set_versions
    SET status = 'archived', revision = revision + 1
    WHERE id = seed_profile.old_id AND status = 'active';

    SELECT COALESCE(MAX(version), 0) + 1 INTO next_version
    FROM rule_set_versions
    WHERE department_id = (SELECT department_id FROM rule_set_versions WHERE id = seed_profile.old_id)
      AND term_id = (SELECT term_id FROM rule_set_versions WHERE id = seed_profile.old_id)
      AND internship_type = (SELECT internship_type FROM rule_set_versions WHERE id = seed_profile.old_id);

    INSERT INTO rule_set_versions (
      id, policy_version_id, department_id, term_id, internship_type, version, status,
      accepted_document_types, is_institution_verified, source_ref, revision
    )
    SELECT seed_profile.new_id, policy_version_id, department_id, term_id, internship_type, next_version, 'active',
      accepted_document_types, is_institution_verified, 'EK-1 kaynak HTML: kural profili ve akademik takvim', 1
    FROM rule_set_versions WHERE id = seed_profile.old_id;

    INSERT INTO rule_set_document_types (rule_set_version_id, application_document_type, required, accepted_formats)
    SELECT seed_profile.new_id, application_document_type, required, accepted_formats
    FROM rule_set_document_types WHERE rule_set_version_id = seed_profile.old_id;

    INSERT INTO calendar_rules (id, rule_set_version_id, parameter_key, value, unit)
    SELECT CASE id
        WHEN '00000000-0000-4000-8000-000000000741'::uuid THEN '00000000-0000-4000-8000-000000000901'::uuid
        WHEN '00000000-0000-4000-8000-000000000742'::uuid THEN '00000000-0000-4000-8000-000000000902'::uuid
        WHEN '00000000-0000-4000-8000-000000000743'::uuid THEN '00000000-0000-4000-8000-000000000911'::uuid
        WHEN '00000000-0000-4000-8000-000000000744'::uuid THEN '00000000-0000-4000-8000-000000000912'::uuid
      END,
      seed_profile.new_id, parameter_key, value, unit
    FROM calendar_rules WHERE rule_set_version_id = seed_profile.old_id;

    IF seed_profile.old_id = '00000000-0000-4000-8000-000000000731'::uuid THEN
      INSERT INTO calendar_rules (id, rule_set_version_id, parameter_key, value, unit) VALUES
        ('00000000-0000-4000-8000-000000000903', seed_profile.new_id, 'EK1-01:student_number_first_year', '2015', 'year'),
        ('00000000-0000-4000-8000-000000000904', seed_profile.new_id, 'EK1-01:student_number_code', '13709', 'code'),
        ('00000000-0000-4000-8000-000000000905', seed_profile.new_id, 'EK1-26:calendar:2023', '{"start":"2023-07-08","end":"2023-10-01","holidays":["2023-06-27","2023-06-28","2023-06-29","2023-06-30","2023-07-01","2023-07-15","2023-08-30","2023-10-29"],"halfDays":["2023-10-28"]}', 'calendar_json'),
        ('00000000-0000-4000-8000-000000000906', seed_profile.new_id, 'EK1-26:calendar:2024', '{"start":"2024-06-15","end":"2024-09-08","holidays":["2024-06-15","2024-06-16","2024-06-17","2024-06-18","2024-06-19","2024-07-15","2024-08-30","2024-10-29"],"halfDays":["2024-10-28"]}', 'calendar_json'),
        ('00000000-0000-4000-8000-000000000907', seed_profile.new_id, 'EK1-26:calendar:2025', '{"start":"2025-06-21","end":"2025-09-21","holidays":["2025-06-05","2025-06-06","2025-06-07","2025-06-08","2025-06-09","2025-07-15","2025-08-30","2025-10-29"],"halfDays":["2025-10-28"]}', 'calendar_json'),
        ('00000000-0000-4000-8000-000000000908', seed_profile.new_id, 'EK1-26:calendar:2026', '{"start":"2026-07-15","end":"2026-09-13","holidays":["2026-05-26","2026-05-27","2026-05-28","2026-05-29","2026-05-30","2026-07-15","2026-08-30","2026-10-29"],"halfDays":["2026-10-28"]}', 'calendar_json'),
        ('00000000-0000-4000-8000-000000000909', seed_profile.new_id, 'EK1-26:calendar:2027', '{"start":"2027-07-03","holidays":["2027-05-15","2027-05-16","2027-05-17","2027-05-18","2027-05-19","2027-07-15","2027-08-30","2027-10-29"],"halfDays":["2027-10-28"]}', 'calendar_json');
    ELSE
      INSERT INTO calendar_rules (id, rule_set_version_id, parameter_key, value, unit) VALUES
        ('00000000-0000-4000-8000-000000000913', seed_profile.new_id, 'EK1-01:student_number_first_year', '2015', 'year'),
        ('00000000-0000-4000-8000-000000000914', seed_profile.new_id, 'EK1-01:student_number_code', '13709', 'code'),
        ('00000000-0000-4000-8000-000000000915', seed_profile.new_id, 'EK1-26:calendar:2023', '{"start":"2023-07-08","end":"2023-10-01","holidays":["2023-06-27","2023-06-28","2023-06-29","2023-06-30","2023-07-01","2023-07-15","2023-08-30","2023-10-29"],"halfDays":["2023-10-28"]}', 'calendar_json'),
        ('00000000-0000-4000-8000-000000000916', seed_profile.new_id, 'EK1-26:calendar:2024', '{"start":"2024-06-15","end":"2024-09-08","holidays":["2024-06-15","2024-06-16","2024-06-17","2024-06-18","2024-06-19","2024-07-15","2024-08-30","2024-10-29"],"halfDays":["2024-10-28"]}', 'calendar_json'),
        ('00000000-0000-4000-8000-000000000917', seed_profile.new_id, 'EK1-26:calendar:2025', '{"start":"2025-06-21","end":"2025-09-21","holidays":["2025-06-05","2025-06-06","2025-06-07","2025-06-08","2025-06-09","2025-07-15","2025-08-30","2025-10-29"],"halfDays":["2025-10-28"]}', 'calendar_json'),
        ('00000000-0000-4000-8000-000000000918', seed_profile.new_id, 'EK1-26:calendar:2026', '{"start":"2026-07-15","end":"2026-09-13","holidays":["2026-05-26","2026-05-27","2026-05-28","2026-05-29","2026-05-30","2026-07-15","2026-08-30","2026-10-29"],"halfDays":["2026-10-28"]}', 'calendar_json'),
        ('00000000-0000-4000-8000-000000000919', seed_profile.new_id, 'EK1-26:calendar:2027', '{"start":"2027-07-03","holidays":["2027-05-15","2027-05-16","2027-05-17","2027-05-18","2027-05-19","2027-07-15","2027-08-30","2027-10-29"],"halfDays":["2027-10-28"]}', 'calendar_json');
    END IF;
  END LOOP;
END;
$$;
