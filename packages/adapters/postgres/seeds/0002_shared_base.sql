-- Tamamı kurgusal. Hiçbir kayıt gerçek bir kurumun kuralı, tarihi veya belgesi değildir.
INSERT INTO academic_terms (id, institution_id, code, name, starts_at, ends_at, active) VALUES
  ('00000000-0000-4000-8000-000000000701', '00000000-0000-4000-8000-000000000601', 'SYN-2026-2027', 'Sentetik Dönem 2026-2027', '2026-09-01', '2027-08-31', true)
ON CONFLICT DO NOTHING;

INSERT INTO policy_profiles (id, department_id, code, name) VALUES
  ('00000000-0000-4000-8000-000000000711', '00000000-0000-4000-8000-000000000611', 'SYN-REF', 'Sentetik referans profil A'),
  ('00000000-0000-4000-8000-000000000712', '00000000-0000-4000-8000-000000000612', 'SYN-REF', 'Sentetik referans profil B')
ON CONFLICT DO NOTHING;

INSERT INTO policy_versions (id, policy_profile_id, version, source_ref, effective_from) VALUES
  ('00000000-0000-4000-8000-000000000721', '00000000-0000-4000-8000-000000000711', 1, 'Sentetik referans profil', '2026-09-01'),
  ('00000000-0000-4000-8000-000000000722', '00000000-0000-4000-8000-000000000712', 1, 'Sentetik referans profil', '2026-09-01')
ON CONFLICT DO NOTHING;

INSERT INTO rule_set_versions (id, policy_version_id, department_id, term_id, internship_type, version, status, accepted_document_types, source_ref) VALUES
  ('00000000-0000-4000-8000-000000000731', '00000000-0000-4000-8000-000000000721', '00000000-0000-4000-8000-000000000611', '00000000-0000-4000-8000-000000000701', 'zorunlu_yaz', 1, 'active', '{pdf,jpeg,png,docx,xlsx}', 'Sentetik referans profil'),
  ('00000000-0000-4000-8000-000000000732', '00000000-0000-4000-8000-000000000722', '00000000-0000-4000-8000-000000000612', '00000000-0000-4000-8000-000000000701', 'zorunlu_yaz', 1, 'active', '{pdf,jpeg,png,docx,xlsx}', 'Sentetik referans profil')
ON CONFLICT DO NOTHING;

-- EK1-21 biriminin takvim günü mü iş günü mü olduğu açık karardır; değer yalnız örnektir.
INSERT INTO calendar_rules (id, rule_set_version_id, parameter_key, value, unit) VALUES
  ('00000000-0000-4000-8000-000000000741', '00000000-0000-4000-8000-000000000731', 'EK1-26', '20', 'business_day'),
  ('00000000-0000-4000-8000-000000000742', '00000000-0000-4000-8000-000000000731', 'EK1-21', '20', 'unconfirmed_day'),
  ('00000000-0000-4000-8000-000000000743', '00000000-0000-4000-8000-000000000732', 'EK1-26', '20', 'business_day'),
  ('00000000-0000-4000-8000-000000000744', '00000000-0000-4000-8000-000000000732', 'EK1-21', '20', 'unconfirmed_day')
ON CONFLICT DO NOTHING;

INSERT INTO academic_calendars (id, department_id, term_id) VALUES
  ('00000000-0000-4000-8000-000000000751', '00000000-0000-4000-8000-000000000611', '00000000-0000-4000-8000-000000000701'),
  ('00000000-0000-4000-8000-000000000752', '00000000-0000-4000-8000-000000000612', '00000000-0000-4000-8000-000000000701')
ON CONFLICT DO NOTHING;

INSERT INTO academic_calendar_events (id, calendar_id, event_type, label, event_date, is_published, published_at, source_ref) VALUES
  ('00000000-0000-4000-8000-000000000761', '00000000-0000-4000-8000-000000000751', 'application_deadline', 'Başvuru için son gün', '2027-05-14', true, '2026-10-01T09:00:00Z', 'Sentetik takvim'),
  ('00000000-0000-4000-8000-000000000762', '00000000-0000-4000-8000-000000000752', 'application_deadline', 'Başvuru için son gün', NULL, false, NULL, NULL)
ON CONFLICT DO NOTHING;

INSERT INTO knowledge_documents (id, institution_id, department_id, term_id, doc_type, title) VALUES
  ('00000000-0000-4000-8000-000000000801', '00000000-0000-4000-8000-000000000601', '00000000-0000-4000-8000-000000000611', '00000000-0000-4000-8000-000000000701', 'guideline', 'Kurgusal Staj Yönergesi'),
  ('00000000-0000-4000-8000-000000000802', '00000000-0000-4000-8000-000000000601', '00000000-0000-4000-8000-000000000611', '00000000-0000-4000-8000-000000000701', 'announcement', 'Kurgusal duyuru A'),
  ('00000000-0000-4000-8000-000000000803', '00000000-0000-4000-8000-000000000601', '00000000-0000-4000-8000-000000000611', '00000000-0000-4000-8000-000000000701', 'announcement', 'Kurgusal duyuru B')
ON CONFLICT DO NOTHING;

INSERT INTO knowledge_versions (id, knowledge_document_id, version, status, effective_from, effective_to, source_ref) VALUES
  ('00000000-0000-4000-8000-000000000814', '00000000-0000-4000-8000-000000000801', 1, 'archived', '2025-09-01', '2026-08-31', 'KN-4'),
  ('00000000-0000-4000-8000-000000000811', '00000000-0000-4000-8000-000000000801', 2, 'published', '2026-09-01', NULL, 'KN-1'),
  ('00000000-0000-4000-8000-000000000812', '00000000-0000-4000-8000-000000000802', 1, 'published', '2026-09-01', NULL, 'KN-2'),
  ('00000000-0000-4000-8000-000000000813', '00000000-0000-4000-8000-000000000803', 1, 'published', '2026-09-01', NULL, 'KN-3')
ON CONFLICT DO NOTHING;

INSERT INTO knowledge_chunks (id, knowledge_version_id, position, page_or_section_ref, content_text) VALUES
  ('00000000-0000-4000-8000-000000000824', '00000000-0000-4000-8000-000000000814', 1, 'Bölüm 3', 'Zorunlu yaz stajı 30 iş günüdür.'),
  ('00000000-0000-4000-8000-000000000821', '00000000-0000-4000-8000-000000000811', 1, 'Bölüm 3', 'Zorunlu yaz stajı 20 iş günüdür.'),
  ('00000000-0000-4000-8000-000000000822', '00000000-0000-4000-8000-000000000812', 1, 'Duyuru metni', 'Staj belgeleri birim sekreterliğine verilir.'),
  ('00000000-0000-4000-8000-000000000823', '00000000-0000-4000-8000-000000000813', 1, 'Duyuru metni', 'Staj belgeleri yalnız sistemden yüklenir.')
ON CONFLICT DO NOTHING;
