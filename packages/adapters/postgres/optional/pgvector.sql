-- Opsiyonel pgvector kurulumu.
-- Numaralı migration'lara eklenmez; yalnızca pgvector eklentisi kurulu PostgreSQL örneklerinde uygulanır.
-- Embedding boyutu ve model kimliği sabitlenmez; çalışma anında TaskProfile üzerinden belirlenir.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS knowledge_chunk_embeddings (
  knowledge_chunk_id uuid NOT NULL REFERENCES knowledge_chunks(id) ON DELETE RESTRICT,
  embedding_model_id varchar(200) NOT NULL,
  embedding_dimensions integer NOT NULL CHECK (embedding_dimensions > 0),
  embedding vector NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (knowledge_chunk_id, embedding_model_id)
);

CREATE INDEX IF NOT EXISTS knowledge_chunk_embeddings_model_dim_idx
  ON knowledge_chunk_embeddings (embedding_model_id, embedding_dimensions);
