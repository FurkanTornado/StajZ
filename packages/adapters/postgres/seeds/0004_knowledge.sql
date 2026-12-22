-- Tamamı kurgusal. Hiçbir kayıt gerçek bir kurumun kuralı, tarihi, ayarı veya belgesi değildir.

INSERT INTO system_settings (id, setting_key, department_id, value_json, version, updated_by_user_id) VALUES
  ('00000000-0000-4000-8000-000000000851', 'ai.external_data_transfer_enabled', NULL, 'false'::jsonb, 1, '00000000-0000-4000-8000-000000000625'),
  ('00000000-0000-4000-8000-000000000852', 'ai.default_mode', NULL, '"mock"'::jsonb, 1, '00000000-0000-4000-8000-000000000625'),
  ('00000000-0000-4000-8000-000000000853', 'knowledge.default_page_size', NULL, '20'::jsonb, 1, '00000000-0000-4000-8000-000000000625'),
  ('00000000-0000-4000-8000-000000000854', 'calendar.unpublished_notice', NULL, '"Takvim tarihi henüz açıklanmadı."'::jsonb, 1, '00000000-0000-4000-8000-000000000625'),
  ('00000000-0000-4000-8000-000000000855', 'review.require_revision_reason', NULL, 'true'::jsonb, 1, '00000000-0000-4000-8000-000000000625')
ON CONFLICT DO NOTHING;

-- Yayımlanmamış taslak tarihli kurgusal etkinlik: açık takvim yanıtında tarih sızmamalıdır.
INSERT INTO academic_calendar_events (id, calendar_id, event_type, label, event_date, is_published, published_at, source_ref) VALUES
  ('00000000-0000-4000-8000-000000000861', '00000000-0000-4000-8000-000000000751', 'internship_start_window', 'Staj başlangıç dönemi', '2027-06-21', false, NULL, NULL)
ON CONFLICT DO NOTHING;

INSERT INTO knowledge_documents (id, institution_id, department_id, term_id, doc_type, title) VALUES
  ('00000000-0000-4000-8000-000000000804', '00000000-0000-4000-8000-000000000601', '00000000-0000-4000-8000-000000000611', '00000000-0000-4000-8000-000000000701', 'form', 'Kurgusal Başvuru Formu Rehberi')
ON CONFLICT DO NOTHING;

INSERT INTO knowledge_versions (id, knowledge_document_id, version, status, effective_from, effective_to, source_ref) VALUES
  ('00000000-0000-4000-8000-000000000815', '00000000-0000-4000-8000-000000000804', 1, 'published', '2026-09-01', NULL, 'KN-FORM-1')
ON CONFLICT DO NOTHING;

INSERT INTO knowledge_chunks (id, knowledge_version_id, position, page_or_section_ref, content_text) VALUES
  ('00000000-0000-4000-8000-000000000825', '00000000-0000-4000-8000-000000000815', 1, 'Bölüm 1', 'Başvuru formunda öğrenci ve firma bilgileri eksiksiz doldurulur.'),
  ('00000000-0000-4000-8000-000000000826', '00000000-0000-4000-8000-000000000815', 2, 'Bölüm 2', 'İmza ve kaşe alanları kurum onayından sonra yüklenir.')
ON CONFLICT DO NOTHING;

INSERT INTO faq_corrections (id, department_id, question_normalized, corrected_answer, source_knowledge_version_id, pii_scrubbed, status, approved_by_user_id, version) VALUES
  ('00000000-0000-4000-8000-000000000871', '00000000-0000-4000-8000-000000000611', 'Zorunlu yaz stajı kaç iş günüdür?', 'Kurgusal yönergeye göre zorunlu yaz stajı 20 iş günüdür.', '00000000-0000-4000-8000-000000000811', true, 'published', '00000000-0000-4000-8000-000000000622', 1),
  ('00000000-0000-4000-8000-000000000872', '00000000-0000-4000-8000-000000000611', 'Başvuru belgeleri nereye teslim edilir?', 'Belgeler sistem üzerinden yüklenir.', '00000000-0000-4000-8000-000000000813', false, 'draft', NULL, 1),
  ('00000000-0000-4000-8000-000000000873', '00000000-0000-4000-8000-000000000612', 'Bölüm B takvimi açıklandı mı?', 'Takvim henüz yayımlanmadığı için kesin tarih belirtilmez.', NULL, false, 'draft', NULL, 1)
ON CONFLICT DO NOTHING;
