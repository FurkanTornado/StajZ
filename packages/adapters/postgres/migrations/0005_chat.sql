-- Chatbot oturum, mesaj, alıntı ve geri bildirim tabloları.
-- 0003 ve 0004 (internships / knowledge) olmadan da çalışır; yalnız 0001 ve 0002 tablolarına bağlanır.

CREATE TABLE chat_threads (
  id uuid PRIMARY KEY,
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  department_id uuid NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  term_id uuid NOT NULL REFERENCES academic_terms(id) ON DELETE RESTRICT,
  title varchar(200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_threads_owner_updated_idx
  ON chat_threads (owner_user_id, updated_at DESC, id DESC);

CREATE TABLE chat_messages (
  id uuid PRIMARY KEY,
  thread_id uuid NOT NULL REFERENCES chat_threads(id) ON DELETE RESTRICT,
  role varchar(20) NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL CHECK (length(btrim(content)) > 0),
  uncertainty_flag boolean NOT NULL DEFAULT false,
  uncertainty_reason varchar(80),
  tool_names_used text[] NOT NULL DEFAULT '{}'::text[],
  ai_execution jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chat_messages_role_execution_ck CHECK (
    (role = 'user' AND ai_execution IS NULL) OR
    (role = 'assistant' AND ai_execution IS NOT NULL)
  )
);

CREATE INDEX chat_messages_thread_created_idx
  ON chat_messages (thread_id, created_at ASC, id ASC);

CREATE TABLE citations (
  id uuid PRIMARY KEY,
  message_id uuid NOT NULL REFERENCES chat_messages(id) ON DELETE RESTRICT,
  knowledge_version_id uuid NOT NULL REFERENCES knowledge_versions(id) ON DELETE RESTRICT,
  knowledge_chunk_id uuid REFERENCES knowledge_chunks(id) ON DELETE RESTRICT,
  source_title varchar(300) NOT NULL,
  source_version integer NOT NULL CHECK (source_version > 0),
  page_or_section_ref varchar(200) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX citations_message_created_idx
  ON citations (message_id, created_at ASC, id ASC);

CREATE TABLE chat_feedback (
  id uuid PRIMARY KEY,
  message_id uuid NOT NULL REFERENCES chat_messages(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason varchar(40) NOT NULL CHECK (reason IN ('wrong', 'missing_source', 'unanswered')),
  note text,
  queued_for_review boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX chat_feedback_message_created_idx
  ON chat_feedback (message_id, created_at DESC, id DESC);

-- Mesaj ve alıntılar append-only'dir; geçmiş değiştirilmez veya silinmez.
CREATE FUNCTION reject_chat_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER chat_messages_append_only
  BEFORE UPDATE OR DELETE ON chat_messages
  FOR EACH ROW EXECUTE FUNCTION reject_chat_history_mutation();

CREATE TRIGGER chat_messages_no_truncate
  BEFORE TRUNCATE ON chat_messages
  FOR EACH STATEMENT EXECUTE FUNCTION reject_chat_history_mutation();

CREATE TRIGGER citations_append_only
  BEFORE UPDATE OR DELETE ON citations
  FOR EACH ROW EXECUTE FUNCTION reject_chat_history_mutation();

CREATE TRIGGER citations_no_truncate
  BEFORE TRUNCATE ON citations
  FOR EACH STATEMENT EXECUTE FUNCTION reject_chat_history_mutation();
