-- Chatbot 2. faz (1. aşama): değiştirilemez araç çağrısı denetimi, kalıcı tur/idempotency kilidi ve komisyon geri bildirim kuyruğu.
-- 0006 (documents) olmadan da uygulanır; yalnızca 0001–0005 tablolarına bağlanır.

CREATE TABLE tool_call_audits (
  id uuid PRIMARY KEY,
  thread_id uuid NOT NULL REFERENCES chat_threads(id) ON DELETE RESTRICT,
  message_id uuid,
  tool_name varchar(120) NOT NULL CHECK (length(btrim(tool_name)) > 0),
  session_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  decision varchar(20) NOT NULL CHECK (decision IN ('allowed', 'denied')),
  policy_reason varchar(120) NOT NULL CHECK (length(btrim(policy_reason)) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX tool_call_audits_thread_created_idx
  ON tool_call_audits (thread_id, created_at DESC, id DESC);

CREATE INDEX tool_call_audits_user_created_idx
  ON tool_call_audits (session_user_id, created_at DESC, id DESC);

-- ToolCallAudit değiştirilemez (append-only); soru metni, parametre ve kişisel veri içermez.
CREATE TRIGGER tool_call_audits_append_only
  BEFORE UPDATE OR DELETE ON tool_call_audits
  FOR EACH ROW EXECUTE FUNCTION reject_chat_history_mutation();

CREATE TRIGGER tool_call_audits_no_truncate
  BEFORE TRUNCATE ON tool_call_audits
  FOR EACH STATEMENT EXECUTE FUNCTION reject_chat_history_mutation();

-- Kalıcı sohbet tur kaydı: Idempotency-Key tekrar koruması ve süreçler arası tek etkin tur kilidi.
CREATE TABLE chat_turns (
  id uuid PRIMARY KEY,
  thread_id uuid NOT NULL REFERENCES chat_threads(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  idempotency_key varchar(200) NOT NULL CHECK (length(btrim(idempotency_key)) > 0),
  request_hash char(64) NOT NULL,
  status varchar(24) NOT NULL CHECK (status IN ('in_progress', 'completed', 'failed')),
  lock_token uuid,
  lock_expires_at timestamptz,
  user_message_id uuid REFERENCES chat_messages(id) ON DELETE RESTRICT,
  assistant_message_id uuid REFERENCES chat_messages(id) ON DELETE RESTRICT,
  tool_status_events jsonb NOT NULL DEFAULT '[]'::jsonb,
  error_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT chat_turns_user_thread_key_uq UNIQUE (user_id, thread_id, idempotency_key),
  CONSTRAINT chat_turns_status_lock_ck CHECK (
    (status = 'in_progress' AND lock_token IS NOT NULL AND lock_expires_at IS NOT NULL) OR
    (status <> 'in_progress' AND lock_token IS NULL AND lock_expires_at IS NULL)
  )
);

CREATE UNIQUE INDEX chat_turns_thread_active_uq
  ON chat_turns (thread_id)
  WHERE status = 'in_progress';

CREATE INDEX chat_turns_assistant_message_idx
  ON chat_turns (assistant_message_id)
  WHERE assistant_message_id IS NOT NULL;

-- Olumsuz geri bildirim kuyruğu alanları (yalnız ilgili bölümün komisyonuna görünür).
ALTER TABLE chat_feedback
  ADD COLUMN department_id uuid REFERENCES departments(id) ON DELETE RESTRICT,
  ADD COLUMN queue_status varchar(24) NOT NULL DEFAULT 'open' CHECK (queue_status IN ('open', 'resolved')),
  ADD COLUMN contains_personal_tool boolean NOT NULL DEFAULT false,
  ADD COLUMN pii_warning boolean NOT NULL DEFAULT true CHECK (pii_warning = true),
  ADD COLUMN resolved_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN resolved_at timestamptz,
  ADD COLUMN resolved_faq_correction_id uuid REFERENCES faq_corrections(id) ON DELETE RESTRICT;

UPDATE chat_feedback AS cf
SET
  department_id = ct.department_id,
  contains_personal_tool = (coalesce(cardinality(cm.tool_names_used), 0) > 0)
FROM chat_messages AS cm
INNER JOIN chat_threads AS ct ON ct.id = cm.thread_id
WHERE cf.message_id = cm.id
  AND cf.department_id IS NULL;

ALTER TABLE chat_feedback
  ALTER COLUMN department_id SET NOT NULL;

CREATE INDEX chat_feedback_queue_dept_status_idx
  ON chat_feedback (department_id, queue_status, created_at DESC, id DESC)
  WHERE queued_for_review = true;
