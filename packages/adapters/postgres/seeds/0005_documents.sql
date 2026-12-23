-- Sentetik örnek kural profillerindeki belge türleri kurumca doğrulanmış değildir.
SET LOCAL stajz.seed_profile_document_types = 'on';
INSERT INTO rule_set_document_types(rule_set_version_id, application_document_type, required, accepted_formats) VALUES
  ('00000000-0000-4000-8000-000000000731', 'EK-1', true, ARRAY['pdf','jpeg','png']),
  ('00000000-0000-4000-8000-000000000731', 'DESTEKLEYICI', false, ARRAY['pdf','jpeg','png','docx','xlsx']),
  ('00000000-0000-4000-8000-000000000732', 'EK-1', true, ARRAY['pdf','jpeg','png']),
  ('00000000-0000-4000-8000-000000000732', 'DESTEKLEYICI', false, ARRAY['pdf','jpeg','png','docx','xlsx'])
ON CONFLICT DO NOTHING;
