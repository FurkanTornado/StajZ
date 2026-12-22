import { randomUUID } from "node:crypto";
import { supportsTask, type EmbeddingPort, type TaskProfile } from "@stajz/ai-core";
import type {
  AppendChatMessageInput,
  ChatFeedbackRecord,
  ChatMessageRecord,
  ChatRepositoryPort,
  ChatScopeResolution,
  ChatThreadRecord,
  KnowledgeRetrievalPort,
  KnowledgeRetrievalQuery,
  MessageOwnershipInfo,
  PaginatedResult,
  RetrievedKnowledgeChunk,
} from "@stajz/ai-chat";
import type { AiExecution, ChatCitation, ChatFeedbackReason, ChatUncertaintyReason } from "@stajz/contracts";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import * as schema from "./schema.js";
import * as sharedSchema from "./schema-shared.js";
import * as chatSchema from "./schema-chat.js";

export * from "./schema-chat.js";

type Database = NodePgDatabase<typeof schema>;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_MIN_COVERAGE = 0.4;

type RetrievalRow = {
  chunk_id: string;
  knowledge_version_id: string;
  title: string;
  version: number;
  page_or_section_ref: string;
  content_text: string;
  score: number;
};

function clampLimit(limit: number): number {
  if (!Number.isFinite(limit) || limit < 1) return 1;
  return Math.min(Math.trunc(limit), 50);
}

function assertIsoDate(value: string): void {
  if (!DATE_PATTERN.test(value)) {
    throw new Error("Geçersiz effectiveDate biçimi; YYYY-MM-DD beklenir.");
  }
}

function mapRetrievalRow(row: RetrievalRow): RetrievedKnowledgeChunk {
  return {
    chunkId: row.chunk_id,
    knowledgeVersionId: row.knowledge_version_id,
    title: row.title,
    version: Number(row.version),
    pageOrSectionRef: row.page_or_section_ref,
    contentText: row.content_text,
    score: Number(row.score),
  };
}

/**
 * Full-text retrieval SQL where scope, status, and effective-date filters are applied
 * strictly BEFORE ranking and LIMIT inside the same query.
 */
export const POSTGRES_TEXT_RETRIEVAL_SQL = `
WITH query_info AS (
  SELECT tsvector_to_array(
    to_tsvector('turkish', lower(translate(normalize($1::text, NFC), 'Iİ', 'ıi')))
  ) AS lexemes
),
query_ts AS (
  SELECT
    qi.lexemes,
    cardinality(qi.lexemes)::double precision AS total_count,
    (
      SELECT to_tsquery('turkish', string_agg(quote_literal(lex), ' | '))
      FROM unnest(qi.lexemes) AS lex
    ) AS or_query
  FROM query_info qi
  WHERE cardinality(qi.lexemes) > 0
),
filtered_candidates AS (
  SELECT
    kc.id AS chunk_id,
    kv.id AS knowledge_version_id,
    kd.title AS title,
    kv.version AS version,
    kc.page_or_section_ref AS page_or_section_ref,
    kc.content_text AS content_text,
    to_tsvector(
      'turkish',
      lower(translate(normalize(kd.title || ' ' || kc.page_or_section_ref || ' ' || kc.content_text, NFC), 'Iİ', 'ıi'))
    ) AS search_vector
  FROM knowledge_chunks kc
  INNER JOIN knowledge_versions kv ON kv.id = kc.knowledge_version_id
  INNER JOIN knowledge_documents kd ON kd.id = kv.knowledge_document_id
  WHERE
    kd.institution_id = $2::uuid
    AND (kd.department_id IS NULL OR kd.department_id = $3::uuid)
    AND (kd.term_id IS NULL OR kd.term_id = $4::uuid)
    AND kv.status = 'published'
    AND kv.effective_from <= $5::date
    AND (kv.effective_to IS NULL OR kv.effective_to >= $5::date)
),
scored AS (
  SELECT
    fc.chunk_id,
    fc.knowledge_version_id,
    fc.title,
    fc.version,
    fc.page_or_section_ref,
    fc.content_text,
    ts_rank_cd(fc.search_vector, qt.or_query) AS raw_rank,
    (
      SELECT array_agg(q_lex ORDER BY q_lex)
      FROM unnest(qt.lexemes) AS q_lex
      WHERE q_lex = ANY(tsvector_to_array(fc.search_vector))
    ) AS matched_lexemes,
    qt.total_count
  FROM filtered_candidates fc
  CROSS JOIN query_ts qt
  WHERE fc.search_vector @@ qt.or_query
)
SELECT
  chunk_id,
  knowledge_version_id,
  title,
  version,
  page_or_section_ref,
  content_text,
  (raw_rank + (coalesce(cardinality(matched_lexemes), 0)::double precision / total_count)) AS score
FROM scored
WHERE
  coalesce(cardinality(matched_lexemes), 0) > 0
  AND (coalesce(cardinality(matched_lexemes), 0)::double precision / total_count) >= $6::double precision
  AND NOT (
    coalesce(cardinality(matched_lexemes), 0) = 1
    AND total_count > 1
    AND matched_lexemes = ARRAY['staj']::text[]
  )
ORDER BY score DESC, version DESC, chunk_id ASC
LIMIT $7::integer
`;

export class PostgresKnowledgeRetrievalRepository implements KnowledgeRetrievalPort {
  private readonly minCoverage: number;

  constructor(
    private readonly pool: Pool,
    options?: { readonly minCoverage?: number },
  ) {
    this.minCoverage = options?.minCoverage ?? DEFAULT_MIN_COVERAGE;
  }

  async retrieve(query: KnowledgeRetrievalQuery): Promise<readonly RetrievedKnowledgeChunk[]> {
    const trimmed = query.query.trim();
    if (trimmed.length === 0) return [];
    assertIsoDate(query.effectiveDate);
    const limit = clampLimit(query.limit);

    const result = await this.pool.query<RetrievalRow>(POSTGRES_TEXT_RETRIEVAL_SQL, [
      trimmed,
      query.institutionId,
      query.departmentId,
      query.termId,
      query.effectiveDate,
      this.minCoverage,
      limit,
    ]);

    return result.rows.map(mapRetrievalRow);
  }
}

/**
 * Optional pgvector retrieval SQL enforcing the exact same scope/status/effective-date
 * pre-filter BEFORE cosine distance ordering and LIMIT.
 */
export const POSTGRES_PGVECTOR_RETRIEVAL_SQL = `
WITH filtered_candidates AS (
  SELECT
    kc.id AS chunk_id,
    kv.id AS knowledge_version_id,
    kd.title AS title,
    kv.version AS version,
    kc.page_or_section_ref AS page_or_section_ref,
    kc.content_text AS content_text,
    (1.0 - (kce.embedding <=> $7::vector)) AS score
  FROM knowledge_chunks kc
  INNER JOIN knowledge_versions kv ON kv.id = kc.knowledge_version_id
  INNER JOIN knowledge_documents kd ON kd.id = kv.knowledge_document_id
  INNER JOIN knowledge_chunk_embeddings kce ON kce.knowledge_chunk_id = kc.id
  WHERE
    kd.institution_id = $1::uuid
    AND (kd.department_id IS NULL OR kd.department_id = $2::uuid)
    AND (kd.term_id IS NULL OR kd.term_id = $3::uuid)
    AND kv.status = 'published'
    AND kv.effective_from <= $4::date
    AND (kv.effective_to IS NULL OR kv.effective_to >= $4::date)
    AND kce.embedding_model_id = $5::varchar
    AND kce.embedding_dimensions = $6::integer
)
SELECT
  chunk_id,
  knowledge_version_id,
  title,
  version,
  page_or_section_ref,
  content_text,
  score
FROM filtered_candidates
WHERE score >= $8::double precision
ORDER BY score DESC, version DESC, chunk_id ASC
LIMIT $9::integer
`;

export function formatPgvectorLiteral(vector: readonly number[]): string {
  if (vector.length === 0) {
    throw new Error("Embedding vektörü boş olamaz.");
  }
  for (const value of vector) {
    if (!Number.isFinite(value)) {
      throw new Error("Embedding vektörü sonlu sayılardan oluşmalıdır.");
    }
  }
  return `[${vector.join(",")}]`;
}

export async function isPgvectorAvailable(pool: Pool): Promise<boolean> {
  const result = await pool.query<{ exists: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') AS exists",
  );
  return result.rows[0]?.exists === true;
}

export async function upsertKnowledgeChunkEmbedding(
  pool: Pool,
  input: {
    readonly knowledgeChunkId: string;
    readonly embeddingModelId: string;
    readonly embeddingDimensions: number;
    readonly vector: readonly number[];
  },
): Promise<void> {
  if (input.vector.length !== input.embeddingDimensions) {
    throw new Error("Embedding vektör boyutu TaskProfile boyutuyla eşleşmiyor.");
  }
  const literal = formatPgvectorLiteral(input.vector);
  await pool.query(
    `INSERT INTO knowledge_chunk_embeddings (knowledge_chunk_id, embedding_model_id, embedding_dimensions, embedding)
     VALUES ($1::uuid, $2::varchar, $3::integer, $4::vector)
     ON CONFLICT (knowledge_chunk_id, embedding_model_id)
     DO UPDATE SET embedding_dimensions = EXCLUDED.embedding_dimensions, embedding = EXCLUDED.embedding`,
    [input.knowledgeChunkId, input.embeddingModelId, input.embeddingDimensions, literal],
  );
}

export type PostgresPgvectorRetrievalOptions = {
  readonly pool: Pool;
  readonly embeddingPort: EmbeddingPort;
  readonly embeddingProfile: TaskProfile;
  readonly minSimilarity?: number;
};

export class PostgresPgvectorKnowledgeRetrievalRepository implements KnowledgeRetrievalPort {
  private readonly pool: Pool;
  private readonly embeddingPort: EmbeddingPort;
  private readonly embeddingProfile: TaskProfile;
  private readonly minSimilarity: number;

  constructor(options: PostgresPgvectorRetrievalOptions) {
    if (options.embeddingProfile.taskType !== "embedding" || options.embeddingProfile.requiredCapability !== "embedding") {
      throw new Error("pgvector adaptörü için embedding türünde bir TaskProfile gereklidir.");
    }
    if (!supportsTask(options.embeddingProfile, options.embeddingPort.capabilities)) {
      throw new Error("EmbeddingPort verilen TaskProfile yeteneğini desteklemiyor.");
    }
    this.pool = options.pool;
    this.embeddingPort = options.embeddingPort;
    this.embeddingProfile = options.embeddingProfile;
    this.minSimilarity = options.minSimilarity ?? 0.2;
  }

  async retrieve(query: KnowledgeRetrievalQuery): Promise<readonly RetrievedKnowledgeChunk[]> {
    const trimmed = query.query.trim();
    if (trimmed.length === 0) return [];
    assertIsoDate(query.effectiveDate);
    const limit = clampLimit(query.limit);

    const embeddingResult = await this.embeddingPort.embed({ texts: [trimmed] }, this.embeddingProfile);
    const vector = embeddingResult.vectors[0];
    if (embeddingResult.status !== "pass" || vector === undefined) {
      return [];
    }

    const expectedDimensions = this.embeddingPort.capabilities.embeddingDimensions ?? embeddingResult.dimensions;
    if (expectedDimensions < 1 || vector.length !== expectedDimensions || embeddingResult.dimensions !== expectedDimensions) {
      throw new Error("Embedding sonucu beklenen boyutla uyuşmuyor.");
    }

    const vectorLiteral = formatPgvectorLiteral(vector);
    const result = await this.pool.query<RetrievalRow>(POSTGRES_PGVECTOR_RETRIEVAL_SQL, [
      query.institutionId,
      query.departmentId,
      query.termId,
      query.effectiveDate,
      this.embeddingProfile.modelId,
      expectedDimensions,
      vectorLiteral,
      this.minSimilarity,
      limit,
    ]);

    return result.rows.map(mapRetrievalRow);
  }
}

function encodeCursor(timestamp: Date, id: string): string {
  return Buffer.from(`${timestamp.toISOString()}|${id}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { readonly timestamp: Date; readonly id: string } | null {
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    const separator = decoded.indexOf("|");
    if (separator <= 0 || separator === decoded.length - 1) return null;
    const iso = decoded.slice(0, separator);
    const id = decoded.slice(separator + 1);
    const timestamp = new Date(iso);
    if (Number.isNaN(timestamp.getTime())) return null;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    return { timestamp, id };
  } catch {
    return null;
  }
}

export class PostgresChatRepository implements ChatRepositoryPort {
  constructor(private readonly db: Database) {}

  async resolveScopeForDepartment(departmentId: string): Promise<ChatScopeResolution | null> {
    const [department] = await this.db
      .select({
        departmentId: schema.departments.id,
        institutionId: schema.departments.institutionId,
      })
      .from(schema.departments)
      .where(eq(schema.departments.id, departmentId))
      .limit(1);

    if (department === undefined) return null;

    const [activeTerm] = await this.db
      .select({ id: sharedSchema.academicTerms.id })
      .from(sharedSchema.academicTerms)
      .where(
        and(
          eq(sharedSchema.academicTerms.institutionId, department.institutionId),
          eq(sharedSchema.academicTerms.active, true),
        ),
      )
      .orderBy(desc(sharedSchema.academicTerms.startsAt), asc(sharedSchema.academicTerms.id))
      .limit(1);

    if (activeTerm === undefined) return null;

    return {
      institutionId: department.institutionId,
      departmentId: department.departmentId,
      termId: activeTerm.id,
    };
  }

  async listThreads(input: {
    readonly ownerUserId: string;
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<PaginatedResult<ChatThreadRecord>> {
    const limit = clampLimit(input.limit);
    const decoded = input.cursor === undefined ? null : decodeCursor(input.cursor);
    if (input.cursor !== undefined && decoded === null) {
      throw new Error("INVALID_CURSOR");
    }

    const conditions = [eq(chatSchema.chatThreads.ownerUserId, input.ownerUserId)];
    if (decoded !== null) {
      conditions.push(
        or(
          sql`${chatSchema.chatThreads.updatedAt} < ${decoded.timestamp}`,
          and(
            eq(chatSchema.chatThreads.updatedAt, decoded.timestamp),
            sql`${chatSchema.chatThreads.id} < ${decoded.id}::uuid`,
          ),
        )!,
      );
    }

    const rows = await this.db
      .select({
        threadId: chatSchema.chatThreads.id,
        ownerUserId: chatSchema.chatThreads.ownerUserId,
        institutionId: schema.departments.institutionId,
        departmentId: chatSchema.chatThreads.departmentId,
        termId: chatSchema.chatThreads.termId,
        title: chatSchema.chatThreads.title,
        createdAt: chatSchema.chatThreads.createdAt,
        updatedAt: chatSchema.chatThreads.updatedAt,
      })
      .from(chatSchema.chatThreads)
      .innerJoin(schema.departments, eq(schema.departments.id, chatSchema.chatThreads.departmentId))
      .where(and(...conditions))
      .orderBy(desc(chatSchema.chatThreads.updatedAt), desc(chatSchema.chatThreads.id))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows[pageRows.length - 1];

    return {
      items: pageRows,
      nextCursor: hasMore && last !== undefined ? encodeCursor(last.updatedAt, last.threadId) : null,
      hasMore,
    };
  }

  async createThread(input: {
    readonly threadId: string;
    readonly ownerUserId: string;
    readonly departmentId: string;
    readonly termId: string;
    readonly title: string | null;
    readonly now: Date;
  }): Promise<ChatThreadRecord> {
    const [department] = await this.db
      .select({ institutionId: schema.departments.institutionId })
      .from(schema.departments)
      .where(eq(schema.departments.id, input.departmentId))
      .limit(1);

    if (department === undefined) {
      throw new Error("Bölüm bulunamadı.");
    }

    await this.db.insert(chatSchema.chatThreads).values({
      id: input.threadId,
      ownerUserId: input.ownerUserId,
      departmentId: input.departmentId,
      termId: input.termId,
      title: input.title,
      createdAt: input.now,
      updatedAt: input.now,
    });

    return {
      threadId: input.threadId,
      ownerUserId: input.ownerUserId,
      institutionId: department.institutionId,
      departmentId: input.departmentId,
      termId: input.termId,
      title: input.title,
      createdAt: input.now,
      updatedAt: input.now,
    };
  }

  async findThreadById(threadId: string): Promise<ChatThreadRecord | null> {
    const [row] = await this.db
      .select({
        threadId: chatSchema.chatThreads.id,
        ownerUserId: chatSchema.chatThreads.ownerUserId,
        institutionId: schema.departments.institutionId,
        departmentId: chatSchema.chatThreads.departmentId,
        termId: chatSchema.chatThreads.termId,
        title: chatSchema.chatThreads.title,
        createdAt: chatSchema.chatThreads.createdAt,
        updatedAt: chatSchema.chatThreads.updatedAt,
      })
      .from(chatSchema.chatThreads)
      .innerJoin(schema.departments, eq(schema.departments.id, chatSchema.chatThreads.departmentId))
      .where(eq(chatSchema.chatThreads.id, threadId))
      .limit(1);

    return row ?? null;
  }

  async listMessages(input: {
    readonly threadId: string;
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<PaginatedResult<ChatMessageRecord>> {
    const limit = clampLimit(input.limit);
    const decoded = input.cursor === undefined ? null : decodeCursor(input.cursor);
    if (input.cursor !== undefined && decoded === null) {
      throw new Error("INVALID_CURSOR");
    }

    const conditions = [eq(chatSchema.chatMessages.threadId, input.threadId)];
    if (decoded !== null) {
      conditions.push(
        or(
          sql`${chatSchema.chatMessages.createdAt} > ${decoded.timestamp}`,
          and(
            eq(chatSchema.chatMessages.createdAt, decoded.timestamp),
            sql`${chatSchema.chatMessages.id} > ${decoded.id}::uuid`,
          ),
        )!,
      );
    }

    const rows = await this.db
      .select({
        messageId: chatSchema.chatMessages.id,
        threadId: chatSchema.chatMessages.threadId,
        role: chatSchema.chatMessages.role,
        content: chatSchema.chatMessages.content,
        uncertaintyFlag: chatSchema.chatMessages.uncertaintyFlag,
        uncertaintyReason: chatSchema.chatMessages.uncertaintyReason,
        toolNamesUsed: chatSchema.chatMessages.toolNamesUsed,
        aiExecution: chatSchema.chatMessages.aiExecution,
        createdAt: chatSchema.chatMessages.createdAt,
      })
      .from(chatSchema.chatMessages)
      .where(and(...conditions))
      .orderBy(asc(chatSchema.chatMessages.createdAt), asc(chatSchema.chatMessages.id))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const messageIds = pageRows.map((row) => row.messageId);

    const citationsByMessage = new Map<string, ChatCitation[]>();
    if (messageIds.length > 0) {
      const citationRows = await this.db
        .select({
          messageId: chatSchema.citations.messageId,
          knowledgeVersionId: chatSchema.citations.knowledgeVersionId,
          knowledgeChunkId: chatSchema.citations.knowledgeChunkId,
          sourceTitle: chatSchema.citations.sourceTitle,
          sourceVersion: chatSchema.citations.sourceVersion,
          pageOrSectionRef: chatSchema.citations.pageOrSectionRef,
        })
        .from(chatSchema.citations)
        .where(inArray(chatSchema.citations.messageId, messageIds))
        .orderBy(asc(chatSchema.citations.createdAt), asc(chatSchema.citations.id));

      for (const citationRow of citationRows) {
        let list = citationsByMessage.get(citationRow.messageId);
        if (list === undefined) {
          list = [];
          citationsByMessage.set(citationRow.messageId, list);
        }
        list.push({
          knowledgeVersionId: citationRow.knowledgeVersionId,
          ...(citationRow.knowledgeChunkId === null ? {} : { knowledgeChunkId: citationRow.knowledgeChunkId }),
          title: citationRow.sourceTitle,
          version: citationRow.sourceVersion,
          pageOrSectionRef: citationRow.pageOrSectionRef,
        });
      }
    }

    const items: ChatMessageRecord[] = pageRows.map((row) => ({
      messageId: row.messageId,
      threadId: row.threadId,
      role: row.role,
      content: row.content,
      citations: citationsByMessage.get(row.messageId) ?? [],
      uncertaintyFlag: row.uncertaintyFlag,
      uncertaintyReason: (row.uncertaintyReason as ChatUncertaintyReason | null) ?? null,
      toolNamesUsed: row.toolNamesUsed,
      aiExecution: (row.aiExecution as AiExecution | null) ?? null,
      createdAt: row.createdAt,
    }));

    const last = pageRows[pageRows.length - 1];
    return {
      items,
      nextCursor: hasMore && last !== undefined ? encodeCursor(last.createdAt, last.messageId) : null,
      hasMore,
    };
  }

  async appendMessage(input: AppendChatMessageInput): Promise<ChatMessageRecord> {
    await this.db.transaction(async (transaction) => {
      await transaction.insert(chatSchema.chatMessages).values({
        id: input.messageId,
        threadId: input.threadId,
        role: input.role,
        content: input.content,
        uncertaintyFlag: input.uncertaintyFlag,
        uncertaintyReason: input.uncertaintyReason,
        toolNamesUsed: [...input.toolNamesUsed],
        aiExecution: input.aiExecution,
        createdAt: input.createdAt,
      });

      if (input.citations.length > 0) {
        await transaction.insert(chatSchema.citations).values(
          input.citations.map((citation) => ({
            id: randomUUID(),
            messageId: input.messageId,
            knowledgeVersionId: citation.knowledgeVersionId,
            knowledgeChunkId: citation.knowledgeChunkId ?? null,
            sourceTitle: citation.title,
            sourceVersion: citation.version,
            pageOrSectionRef: citation.pageOrSectionRef,
            createdAt: input.createdAt,
          })),
        );
      }

      await transaction
        .update(chatSchema.chatThreads)
        .set({ updatedAt: input.createdAt })
        .where(eq(chatSchema.chatThreads.id, input.threadId));
    });

    return {
      messageId: input.messageId,
      threadId: input.threadId,
      role: input.role,
      content: input.content,
      citations: input.citations,
      uncertaintyFlag: input.uncertaintyFlag,
      uncertaintyReason: input.uncertaintyReason,
      toolNamesUsed: input.toolNamesUsed,
      aiExecution: input.aiExecution,
      createdAt: input.createdAt,
    };
  }

  async findMessageOwnership(messageId: string): Promise<MessageOwnershipInfo | null> {
    const [row] = await this.db
      .select({
        messageId: chatSchema.chatMessages.id,
        threadId: chatSchema.chatMessages.threadId,
        ownerUserId: chatSchema.chatThreads.ownerUserId,
        role: chatSchema.chatMessages.role,
      })
      .from(chatSchema.chatMessages)
      .innerJoin(chatSchema.chatThreads, eq(chatSchema.chatThreads.id, chatSchema.chatMessages.threadId))
      .where(eq(chatSchema.chatMessages.id, messageId))
      .limit(1);

    return row ?? null;
  }

  async createFeedback(input: {
    readonly feedbackId: string;
    readonly messageId: string;
    readonly userId: string;
    readonly reason: ChatFeedbackReason;
    readonly note: string | null;
    readonly createdAt: Date;
  }): Promise<ChatFeedbackRecord> {
    // Cevap düzeltme kuyruğuna (FaqCorrection) bağlama birleştirme sonrasındadır.
    const queuedForReview = false;
    await this.db.insert(chatSchema.chatFeedback).values({
      id: input.feedbackId,
      messageId: input.messageId,
      userId: input.userId,
      reason: input.reason,
      note: input.note,
      queuedForReview,
      createdAt: input.createdAt,
    });

    return {
      feedbackId: input.feedbackId,
      messageId: input.messageId,
      userId: input.userId,
      reason: input.reason,
      note: input.note,
      queuedForReview,
      createdAt: input.createdAt,
    };
  }
}
