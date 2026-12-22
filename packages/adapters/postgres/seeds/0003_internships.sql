-- Yalnız sentetik senaryo hesapları.
INSERT INTO student_profiles (user_id, department_id, student_number, contact_email, phone) VALUES
 ('00000000-0000-4000-8000-000000000621','00000000-0000-4000-8000-000000000611','SYN-A-001','student-a@example.invalid',NULL),
 ('00000000-0000-4000-8000-000000000623','00000000-0000-4000-8000-000000000612','SYN-B-001','student-b@example.invalid',NULL)
ON CONFLICT DO NOTHING;
