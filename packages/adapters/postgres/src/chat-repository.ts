import { randomUUID } from "node:crypto";
import { supportsTask, type EmbeddingPort, type TaskProfile } from "@stajz/ai-core";
import type {
  AppendChatMessageInput,
  BeginChatTurnInput,
  BeginChatTurnResult,
  ChatFeedbackRecord,
  ChatMessageRecord,
  ChatRepositoryPort,
  ChatScopeResolution,
  ChatThreadRecord,
  CompleteChatTurnInput,
  DeadlineSummaryResult,
  DocumentChecklistPort,
  FailChatTurnInput,
  KnowledgeRetrievalPort,
  KnowledgeRetrievalQuery,
  MessageOwnershipInfo,
  PaginatedResult,
  PersonalToolsDataPort,
  ResolveFeedbackQueueInput,
  ResolveFeedbackQueueResult,
  RetrievedKnowledgeChunk,
  StudentApplicationStatusResult,
  ToolCallAuditEntry,
  ToolCallAuditPort,
} from "@stajz/ai-chat";
import { PostgresDocumentChecklistPort } from "./chat-document-checklist.js";
import type {
  AiExecution,
  ChatCitation,
  ChatFeedbackQueueItem,
  ChatFeedbackQueueStatus,
  ChatFeedbackReason,
  ChatSseToolStatusEvent,
  ChatUncertaintyReason,
} from "@stajz/contracts";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import * as schema from "./schema.js";
import * as sharedSchema from "./schema-shared.js";
import * as knowledgeSchema from "./schema-knowledge.js";
import * as chatSchema from "./schema-chat.js";

export * from "./schema-chat.js";

type Database = NodePgDatabase<typeof schema>;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_MIN_COVERAGE = 0.4;

const TURKISH_QUERY_STOPWORDS = new Set([
  // Question / interrogative words
  "ne",
  "nedir",
  "neler",
  "nelerdir",
  "kac",
  "kactir",
  "kadar",
  "nere",
  "nereye",
  "nerede",
  "nereden",
  "neresi",
  "nasil",
  "hangi",
  "hangisi",
  "hangileri",
  "kim",
  "kime",
  "kimi",
  "kimin",
  "niye",
  "neden",
  "nicin",
  // Question particles, connectors, pronouns, and conversational fillers
  "mi",
  "misin",
  "misiniz",
  "midir",
  "mu",
  "musun",
  "musunuz",
  "mudur",
  "ve",
  "veya",
  "ya",
  "da",
  "de",
  "ile",
  "icin",
  "bir",
  "bu",
  "su",
  "o",
  "bana",
  "ben",
  "benim",
  "biz",
  "siz",
  "acaba",
  "lutfen",
  "hakkinda",
  "ilgili",
  "konusunda",
  // Pure light/auxiliary verbs in questions (e.g. "teslim edeceğim", "nasıl yapılır")
  "etmek",
  "eder",
  "ederim",
  "edecegim",
  "edebilir",
  "edebilirim",
  "edilir",
  "ediliyor",
  "etmeliyim",
  "etmeli",
  "olur",
  "oluyor",
  "olabilir",
  "olmali",
  "olmalidir",
  "yapar",
  "yaparim",
  "yapilir",
  "yapabilir",
  "yapabilirim",
  "yapacagim",
  "yapmaliyim",
  "gerekiyor",
  "gerekir",
  "gereklidir",
  "lazim",
  "var",
  "yok",
]);

const TURKISH_NOMINAL_SUFFIXES: readonly string[] = [
  "larimizdan",
  "lerimizden",
  "larinizdan",
  "lerinizden",
  "larimizda",
  "lerimizde",
  "larinizda",
  "lerinizde",
  "larindan",
  "lerinden",
  "larimiza",
  "lerimize",
  "lariniza",
  "lerinize",
  "larimizi",
  "lerimizi",
  "larinizi",
  "lerinizi",
  "larimiz",
  "lerimiz",
  "lariniz",
  "leriniz",
  "larinda",
  "lerinde",
  "larina",
  "lerine",
  "larini",
  "lerini",
  "lardan",
  "lerden",
  "larin",
  "lerin",
  "larda",
  "lerde",
  "lara",
  "lere",
  "lari",
  "leri",
  "lar",
  "ler",
  "sindan",
  "sinden",
  "sundan",
  "sunden",
  "indan",
  "inden",
  "undan",
  "unden",
  "imdan",
  "imden",
  "umdan",
  "umden",
  "sinda",
  "sinde",
  "sunda",
  "sunde",
  "inda",
  "inde",
  "unda",
  "unde",
  "imda",
  "imde",
  "umda",
  "umde",
  "sinin",
  "sunun",
  "inin",
  "unun",
  "imin",
  "umin",
  "sina",
  "sine",
  "suna",
  "sune",
  "sini",
  "sunu",
  "ina",
  "ine",
  "una",
  "une",
  "ini",
  "unu",
  "ima",
  "ime",
  "uma",
  "ume",
  "imi",
  "umu",
  "dan",
  "den",
  "tan",
  "ten",
  "nda",
  "nde",
  "da",
  "de",
  "ta",
  "te",
  "si",
  "su",
  "yi",
  "yu",
  "ya",
  "ye",
  "in",
  "un",
  "im",
  "um",
  "i",
  "u",
  "a",
  "e",
];

const DELIVERY_ACTION_TOKENS = new Set([
  "teslim",
  "teslimi",
  "teslimat",
  "verecegim",
  "veririm",
  "verilir",
  "verilecek",
  "vermeliyim",
  "yukleyecegim",
  "yuklerim",
  "yuklenir",
  "yuklenecek",
  "yuklemeliyim",
  "gonderecegim",
  "gonderilir",
  "gonderirim",
  "iletecegim",
  "iletilir",
  "iletirim",
]);

const DURATION_CONCEPT_TOKENS = new Set([
  "sure",
  "suresi",
  "suresini",
  "suresinde",
  "suresince",
  "surer",
  "surmektedir",
  "suruyor",
]);

function foldTurkishToAscii(value: string): string {
  return value
    .normalize("NFC")
    .toLocaleLowerCase("tr-TR")
    .replace(/ç/g, "c")
    .replace(/ğ/g, "g")
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ş/g, "s")
    .replace(/ü/g, "u");
}

function sanitizeLexeme(token: string): string {
  return token.replace(/[^\p{L}\p{N}]/gu, "");
}

function stripTurkishNominalSuffix(token: string): string {
  for (const suffix of TURKISH_NOMINAL_SUFFIXES) {
    if (token.endsWith(suffix) && token.length - suffix.length >= 3) {
      return token.slice(0, token.length - suffix.length);
    }
  }
  return token;
}

type RetrievalConcept = {
  readonly key: string;
  readonly tsquery: string;
};

function buildConceptForToken(rawToken: string): RetrievalConcept | null {
  const token = sanitizeLexeme(rawToken);
  if (token.length === 0) return null;

  if (/^staj(?:[a-z]+)?$/.test(token)) {
    return { key: "staj", tsquery: "'staj':*" };
  }

  if (/^gun(?:u(?:dur|nden|ne|nu|n)?|luk|ler(?:i|de|den)?|den|de|e|i)?$/.test(token)) {
    return { key: "gun", tsquery: "'gun':*" };
  }

  if (DURATION_CONCEPT_TOKENS.has(token)) {
    return {
      key: "sure",
      tsquery: "'sure':* | 'surer' | 'gun':* | 'hafta':* | 'ay' | 'aydir' | 'aylik'",
    };
  }

  if (/^(?:belge|evrak)[a-z]*$/.test(token)) {
    return { key: "belge", tsquery: "'belge':* | 'evrak':*" };
  }

  if (DELIVERY_ACTION_TOKENS.has(token)) {
    return {
      key: "teslim",
      tsquery: "'teslim':* | 'verilir' | 'verilecek' | 'yuklenir' | 'yuklenecek' | 'gonderilir' | 'iletilir'",
    };
  }

  const variants = new Set<string>();
  const isDigitsOnly = /^\d+$/.test(token);
  variants.add(isDigitsOnly || token.length < 4 ? `'${token}'` : `'${token}':*`);

  if (!isDigitsOnly && token.length >= 5) {
    const stem = stripTurkishNominalSuffix(token);
    if (stem !== token) {
      if (stem.length >= 4) {
        variants.add(`'${stem}':*`);
        if (stem.endsWith("g")) {
          variants.add(`'${stem.slice(0, -1)}k':*`);
        } else if (stem.endsWith("k")) {
          variants.add(`'${stem.slice(0, -1)}g':*`);
        }
      } else if (stem.length >= 3) {
        variants.add(`'${stem}'`);
      }
    }
    if (token.endsWith("k") && token.length >= 5) {
      variants.add(`'${token.slice(0, -1)}g':*`);
    }
  }

  const canonicalKey = !isDigitsOnly && token.length >= 5 ? stripTurkishNominalSuffix(token) : token;
  return {
    key: canonicalKey.length >= 3 ? canonicalKey : token,
    tsquery: [...variants].join(" | "),
  };
}

export function buildRetrievalQueryConcepts(rawQuery: string): readonly RetrievalConcept[] {
  const folded = foldTurkishToAscii(rawQuery);
  const allTokens = [...folded.matchAll(/[\p{L}\p{N}]+/gu)].map((match) => match[0]);
  if (allTokens.length === 0) return [];

  const meaningful = allTokens.filter((token) => !TURKISH_QUERY_STOPWORDS.has(token));
  const selectedTokens = meaningful.length > 0 ? meaningful : allTokens;

  const byKey = new Map<string, RetrievalConcept>();
  for (const token of selectedTokens) {
    const concept = buildConceptForToken(token);
    if (concept === null) continue;
    if (!byKey.has(concept.key)) {
      byKey.set(concept.key, concept);
    }
  }
  return [...byKey.values()];
}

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
 * Full-text retrieval SQL where scope, status, effective-date, and highest effective published
 * version per document (DISTINCT ON knowledge_document_id ORDER BY version DESC) are applied
 * strictly BEFORE ranking and LIMIT inside the same query.
 */
export const POSTGRES_TEXT_RETRIEVAL_SQL = `
WITH query_concepts AS (
  SELECT
    c.concept_key,
    to_tsquery('simple', c.tsquery_text) AS concept_query
  FROM unnest($1::text[], $2::text[]) AS c(concept_key, tsquery_text)
),
query_meta AS (
  SELECT
    count(*)::double precision AS total_count,
    to_tsquery('simple', string_agg('(' || tsquery_text || ')', ' | ')) AS combined_query
  FROM unnest($2::text[]) AS tsquery_text
),
active_versions AS (
  SELECT DISTINCT ON (kv.knowledge_document_id)
    kv.id AS knowledge_version_id,
    kd.title AS title,
    kv.version AS version
  FROM knowledge_versions kv
  INNER JOIN knowledge_documents kd ON kd.id = kv.knowledge_document_id
  WHERE
    kd.institution_id = $3::uuid
    AND (kd.department_id IS NULL OR kd.department_id = $4::uuid)
    AND (kd.term_id IS NULL OR kd.term_id = $5::uuid)
    AND kv.status = 'published'
    AND kv.effective_from <= $6::date
    AND (kv.effective_to IS NULL OR kv.effective_to >= $6::date)
  ORDER BY kv.knowledge_document_id, kv.version DESC
),
filtered_candidates AS (
  SELECT
    kc.id AS chunk_id,
    av.knowledge_version_id,
    av.title,
    av.version,
    kc.page_or_section_ref AS page_or_section_ref,
    kc.content_text AS content_text,
    (
      to_tsvector(
        'simple',
        translate(
          lower(translate(normalize(av.title || ' ' || kc.page_or_section_ref || ' ' || kc.content_text, NFC), 'Iİ', 'ıi')),
          'çğıöşü',
          'cgiosu'
        )
      )
      ||
      array_to_tsvector(
        ARRAY(
          SELECT DISTINCT translate(lex, 'çğıöşü', 'cgiosu')
          FROM unnest(
            tsvector_to_array(
              to_tsvector(
                'turkish',
                lower(translate(normalize(av.title || ' ' || kc.page_or_section_ref || ' ' || kc.content_text, NFC), 'Iİ', 'ıi'))
              )
            )
          ) AS lex
        )
      )
    ) AS search_vector
  FROM active_versions av
  INNER JOIN knowledge_chunks kc ON kc.knowledge_version_id = av.knowledge_version_id
),
scored AS (
  SELECT
    fc.chunk_id,
    fc.knowledge_version_id,
    fc.title,
    fc.version,
    fc.page_or_section_ref,
    fc.content_text,
    ts_rank(fc.search_vector, qm.combined_query) AS raw_rank,
    (
      SELECT array_agg(qc.concept_key ORDER BY qc.concept_key)
      FROM query_concepts qc
      WHERE fc.search_vector @@ qc.concept_query
    ) AS matched_concepts,
    qm.total_count
  FROM filtered_candidates fc
  CROSS JOIN query_meta qm
  WHERE qm.total_count > 0
    AND fc.search_vector @@ qm.combined_query
)
SELECT
  chunk_id,
  knowledge_version_id,
  title,
  version,
  page_or_section_ref,
  content_text,
  (raw_rank + (coalesce(cardinality(matched_concepts), 0)::double precision / total_count)) AS score
FROM scored
WHERE
  coalesce(cardinality(matched_concepts), 0) > 0
  AND (coalesce(cardinality(matched_concepts), 0)::double precision / total_count) >= $7::double precision
  AND NOT (
    coalesce(cardinality(matched_concepts), 0) = 1
    AND total_count > 1
    AND matched_concepts = ARRAY['staj']::text[]
  )
ORDER BY score DESC, version DESC, chunk_id ASC
LIMIT $8::integer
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
    const concepts = buildRetrievalQueryConcepts(trimmed);
    if (concepts.length === 0) return [];

    const result = await this.pool.query<RetrievalRow>(POSTGRES_TEXT_RETRIEVAL_SQL, [
      concepts.map((c) => c.key),
      concepts.map((c) => c.tsquery),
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
 * and highest-effective-published-version-per-document pre-filter BEFORE cosine distance ordering and LIMIT.
 */
export const POSTGRES_PGVECTOR_RETRIEVAL_SQL = `
WITH active_versions AS (
  SELECT DISTINCT ON (kv.knowledge_document_id)
    kv.id AS knowledge_version_id,
    kd.title AS title,
    kv.version AS version
  FROM knowledge_versions kv
  INNER JOIN knowledge_documents kd ON kd.id = kv.knowledge_document_id
  WHERE
    kd.institution_id = $1::uuid
    AND (kd.department_id IS NULL OR kd.department_id = $2::uuid)
    AND (kd.term_id IS NULL OR kd.term_id = $3::uuid)
    AND kv.status = 'published'
    AND kv.effective_from <= $4::date
    AND (kv.effective_to IS NULL OR kv.effective_to >= $4::date)
  ORDER BY kv.knowledge_document_id, kv.version DESC
),
filtered_candidates AS (
  SELECT
    kc.id AS chunk_id,
    av.knowledge_version_id,
    av.title,
    av.version,
    kc.page_or_section_ref AS page_or_section_ref,
    kc.content_text AS content_text,
    (1.0 - (kce.embedding <=> $7::vector)) AS score
  FROM active_versions av
  INNER JOIN knowledge_chunks kc ON kc.knowledge_version_id = av.knowledge_version_id
  INNER JOIN knowledge_chunk_embeddings kce ON kce.knowledge_chunk_id = kc.id
  WHERE
    kce.embedding_model_id = $5::varchar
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

export class PostgresChatRepository implements ChatRepositoryPort, ToolCallAuditPort {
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
        departmentId: chatSchema.chatThreads.departmentId,
        role: chatSchema.chatMessages.role,
        toolNamesUsed: chatSchema.chatMessages.toolNamesUsed,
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
    readonly departmentId: string;
    readonly containsPersonalTool: boolean;
    readonly reason: ChatFeedbackReason;
    readonly note: string | null;
    readonly createdAt: Date;
  }): Promise<ChatFeedbackRecord> {
    const queuedForReview = true;
    await this.db.insert(chatSchema.chatFeedback).values({
      id: input.feedbackId,
      messageId: input.messageId,
      userId: input.userId,
      departmentId: input.departmentId,
      reason: input.reason,
      note: input.note,
      queuedForReview,
      queueStatus: "open",
      containsPersonalTool: input.containsPersonalTool,
      piiWarning: true,
      createdAt: input.createdAt,
    });

    return {
      feedbackId: input.feedbackId,
      messageId: input.messageId,
      userId: input.userId,
      departmentId: input.departmentId,
      reason: input.reason,
      note: input.note,
      queuedForReview,
      queueStatus: "open",
      containsPersonalTool: input.containsPersonalTool,
      createdAt: input.createdAt,
    };
  }

  async recordToolCallAudit(entry: ToolCallAuditEntry): Promise<void> {
    await this.db.insert(chatSchema.toolCallAudits).values({
      id: entry.id,
      threadId: entry.threadId,
      messageId: entry.messageId,
      toolName: entry.toolName,
      sessionUserId: entry.sessionUserId,
      decision: entry.decision,
      policyReason: entry.policyReason,
      createdAt: entry.createdAt,
    });
  }

  async beginTurn(input: BeginChatTurnInput): Promise<BeginChatTurnResult> {
    return await this.db.transaction(async (tx) => {
      // Lock the parent thread row so concurrent turns across multiple API processes serialize cleanly.
      await tx.execute(sql`SELECT id FROM chat_threads WHERE id = ${input.threadId}::uuid FOR UPDATE`);

      const existingRows = await tx
        .select()
        .from(chatSchema.chatTurns)
        .where(
          and(
            eq(chatSchema.chatTurns.userId, input.userId),
            eq(chatSchema.chatTurns.threadId, input.threadId),
            eq(chatSchema.chatTurns.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1);

      const existing = existingRows[0];

      if (existing !== undefined) {
        if (existing.requestHash !== input.requestHash) {
          return { kind: "key_reused" };
        }

        if (existing.status === "completed" && existing.assistantMessageId !== null) {
          const [msg] = await tx
            .select()
            .from(chatSchema.chatMessages)
            .where(eq(chatSchema.chatMessages.id, existing.assistantMessageId))
            .limit(1);

          if (msg !== undefined) {
            const citationRows = await tx
              .select({
                knowledgeVersionId: chatSchema.citations.knowledgeVersionId,
                knowledgeChunkId: chatSchema.citations.knowledgeChunkId,
                sourceTitle: chatSchema.citations.sourceTitle,
                sourceVersion: chatSchema.citations.sourceVersion,
                pageOrSectionRef: chatSchema.citations.pageOrSectionRef,
              })
              .from(chatSchema.citations)
              .where(eq(chatSchema.citations.messageId, msg.id))
              .orderBy(asc(chatSchema.citations.createdAt), asc(chatSchema.citations.id));

            const assistantMessage: ChatMessageRecord = {
              messageId: msg.id,
              threadId: msg.threadId,
              role: msg.role,
              content: msg.content,
              citations: citationRows.map((c) => ({
                knowledgeVersionId: c.knowledgeVersionId,
                ...(c.knowledgeChunkId === null ? {} : { knowledgeChunkId: c.knowledgeChunkId }),
                title: c.sourceTitle,
                version: c.sourceVersion,
                pageOrSectionRef: c.pageOrSectionRef,
              })),
              uncertaintyFlag: msg.uncertaintyFlag,
              uncertaintyReason: (msg.uncertaintyReason as ChatUncertaintyReason | null) ?? null,
              toolNamesUsed: msg.toolNamesUsed,
              aiExecution: (msg.aiExecution as AiExecution | null) ?? null,
              createdAt: msg.createdAt,
            };

            return {
              kind: "replay",
              assistantMessage,
              toolStatusEvents: Array.isArray(existing.toolStatusEvents)
                ? (existing.toolStatusEvents as ChatSseToolStatusEvent[])
                : [],
            };
          }
        }

        if (
          existing.status === "in_progress" &&
          existing.lockExpiresAt !== null &&
          existing.lockExpiresAt.getTime() > input.now.getTime()
        ) {
          return { kind: "in_progress" };
        }

        // Check if another turn on this thread holds an unexpired active lock.
        const otherActiveRows = await tx
          .select()
          .from(chatSchema.chatTurns)
          .where(
            and(
              eq(chatSchema.chatTurns.threadId, input.threadId),
              eq(chatSchema.chatTurns.status, "in_progress"),
            ),
          );

        for (const active of otherActiveRows) {
          if (active.id === existing.id) continue;
          if (active.lockExpiresAt !== null && active.lockExpiresAt.getTime() > input.now.getTime()) {
            return { kind: "in_progress" };
          }
          await tx
            .update(chatSchema.chatTurns)
            .set({
              status: "failed",
              lockToken: null,
              lockExpiresAt: null,
              updatedAt: input.now,
            })
            .where(eq(chatSchema.chatTurns.id, active.id));
        }

        // Reuse existing user message without duplicating it.
        let userMessageId = existing.userMessageId;
        let userCreatedAt = input.now;

        if (userMessageId !== null) {
          const [existingUserMsg] = await tx
            .select({ createdAt: chatSchema.chatMessages.createdAt })
            .from(chatSchema.chatMessages)
            .where(eq(chatSchema.chatMessages.id, userMessageId))
            .limit(1);
          if (existingUserMsg !== undefined) {
            userCreatedAt = existingUserMsg.createdAt;
          }
        } else {
          userMessageId = input.userMessageId;
          await tx.insert(chatSchema.chatMessages).values({
            id: userMessageId,
            threadId: input.threadId,
            role: "user",
            content: input.userContent,
            uncertaintyFlag: false,
            uncertaintyReason: null,
            toolNamesUsed: [],
            aiExecution: null,
            createdAt: input.now,
          });
          await tx
            .update(chatSchema.chatThreads)
            .set({ updatedAt: input.now })
            .where(eq(chatSchema.chatThreads.id, input.threadId));
        }

        await tx
          .update(chatSchema.chatTurns)
          .set({
            status: "in_progress",
            lockToken: input.lockToken,
            lockExpiresAt: input.lockExpiresAt,
            userMessageId,
            errorPayload: null,
            updatedAt: input.now,
          })
          .where(eq(chatSchema.chatTurns.id, existing.id));

        return {
          kind: "started",
          turnId: existing.id,
          lockToken: input.lockToken,
          userMessageId,
          userCreatedAt,
          resumed: true,
        };
      }

      // No existing turn with this idempotency key: check if thread has an active turn.
      const activeRows = await tx
        .select()
        .from(chatSchema.chatTurns)
        .where(
          and(
            eq(chatSchema.chatTurns.threadId, input.threadId),
            eq(chatSchema.chatTurns.status, "in_progress"),
          ),
        );

      for (const active of activeRows) {
        if (active.lockExpiresAt !== null && active.lockExpiresAt.getTime() > input.now.getTime()) {
          return { kind: "in_progress" };
        }
        await tx
          .update(chatSchema.chatTurns)
          .set({
            status: "failed",
            lockToken: null,
            lockExpiresAt: null,
            updatedAt: input.now,
          })
          .where(eq(chatSchema.chatTurns.id, active.id));
      }

      await tx.insert(chatSchema.chatMessages).values({
        id: input.userMessageId,
        threadId: input.threadId,
        role: "user",
        content: input.userContent,
        uncertaintyFlag: false,
        uncertaintyReason: null,
        toolNamesUsed: [],
        aiExecution: null,
        createdAt: input.now,
      });

      await tx
        .update(chatSchema.chatThreads)
        .set({ updatedAt: input.now })
        .where(eq(chatSchema.chatThreads.id, input.threadId));

      await tx.insert(chatSchema.chatTurns).values({
        id: input.turnId,
        threadId: input.threadId,
        userId: input.userId,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
        status: "in_progress",
        lockToken: input.lockToken,
        lockExpiresAt: input.lockExpiresAt,
        userMessageId: input.userMessageId,
        assistantMessageId: null,
        toolStatusEvents: [],
        errorPayload: null,
        createdAt: input.now,
        updatedAt: input.now,
        completedAt: null,
      });

      return {
        kind: "started",
        turnId: input.turnId,
        lockToken: input.lockToken,
        userMessageId: input.userMessageId,
        userCreatedAt: input.now,
        resumed: false,
      };
    });
  }

  async renewTurnLock(input: {
    readonly turnId: string;
    readonly lockToken: string;
    readonly lockExpiresAt: Date;
    readonly now: Date;
  }): Promise<boolean> {
    const updated = await this.db
      .update(chatSchema.chatTurns)
      .set({
        lockExpiresAt: input.lockExpiresAt,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(chatSchema.chatTurns.id, input.turnId),
          eq(chatSchema.chatTurns.lockToken, input.lockToken),
          eq(chatSchema.chatTurns.status, "in_progress"),
        ),
      )
      .returning({ id: chatSchema.chatTurns.id });
    return updated.length === 1;
  }

  async completeTurn(input: CompleteChatTurnInput): Promise<boolean> {
    return await this.db.transaction(async (tx) => {
      const locked = await tx.execute<{ id: string }>(sql`
        SELECT id
        FROM chat_turns
        WHERE id = ${input.turnId}::uuid
          AND lock_token = ${input.lockToken}::uuid
          AND status = 'in_progress'
        FOR UPDATE
      `);
      if (locked.rows.length === 0) {
        return false;
      }

      const msg = input.assistantMessage;
      await tx.insert(chatSchema.chatMessages).values({
        id: msg.messageId,
        threadId: msg.threadId,
        role: msg.role,
        content: msg.content,
        uncertaintyFlag: msg.uncertaintyFlag,
        uncertaintyReason: msg.uncertaintyReason,
        toolNamesUsed: [...msg.toolNamesUsed],
        aiExecution: msg.aiExecution,
        createdAt: msg.createdAt,
      });

      if (msg.citations.length > 0) {
        await tx.insert(chatSchema.citations).values(
          msg.citations.map((citation) => ({
            id: randomUUID(),
            messageId: msg.messageId,
            knowledgeVersionId: citation.knowledgeVersionId,
            knowledgeChunkId: citation.knowledgeChunkId ?? null,
            sourceTitle: citation.title,
            sourceVersion: citation.version,
            pageOrSectionRef: citation.pageOrSectionRef,
            createdAt: msg.createdAt,
          })),
        );
      }

      await tx
        .update(chatSchema.chatThreads)
        .set({ updatedAt: msg.createdAt })
        .where(eq(chatSchema.chatThreads.id, msg.threadId));

      await tx
        .update(chatSchema.chatTurns)
        .set({
          status: "completed",
          assistantMessageId: msg.messageId,
          toolStatusEvents: [...input.toolStatusEvents],
          lockToken: null,
          lockExpiresAt: null,
          errorPayload: null,
          completedAt: input.now,
          updatedAt: input.now,
        })
        .where(eq(chatSchema.chatTurns.id, input.turnId));

      return true;
    });
  }

  async failTurn(input: FailChatTurnInput): Promise<void> {
    await this.db
      .update(chatSchema.chatTurns)
      .set({
        status: "failed",
        lockToken: null,
        lockExpiresAt: null,
        errorPayload: input.errorPayload,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(chatSchema.chatTurns.id, input.turnId),
          eq(chatSchema.chatTurns.lockToken, input.lockToken),
          eq(chatSchema.chatTurns.status, "in_progress"),
        ),
      );
  }

  async listFeedbackQueue(input: {
    readonly departmentIds: readonly string[];
    readonly status?: ChatFeedbackQueueStatus;
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<PaginatedResult<ChatFeedbackQueueItem>> {
    if (input.departmentIds.length === 0) {
      return { items: [], nextCursor: null, hasMore: false };
    }
    const limit = clampLimit(input.limit);
    const decoded = input.cursor === undefined ? null : decodeCursor(input.cursor);
    if (input.cursor !== undefined && decoded === null) {
      throw new Error("INVALID_CURSOR");
    }

    const deptArray = sql`ARRAY[${sql.join(
      input.departmentIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}]::uuid[]`;

    const statusClause =
      input.status === undefined ? sql`TRUE` : sql`cf.queue_status = ${input.status}`;
    const cursorClause =
      decoded === null
        ? sql`TRUE`
        : sql`(cf.created_at, cf.id) < (${decoded.timestamp}, ${decoded.id}::uuid)`;

    type QueueRow = {
      feedback_id: string;
      department_id: string;
      reason: ChatFeedbackReason;
      note: string | null;
      contains_personal_tool: boolean;
      queue_status: ChatFeedbackQueueStatus;
      resolved_faq_correction_id: string | null;
      created_at: Date;
      resolved_at: Date | null;
      answer_content: string;
      question_content: string | null;
    };

    const result = await this.db.execute<QueueRow>(sql`
      SELECT
        cf.id AS feedback_id,
        cf.department_id AS department_id,
        cf.reason AS reason,
        cf.note AS note,
        (cf.contains_personal_tool OR coalesce(cardinality(am.tool_names_used), 0) > 0) AS contains_personal_tool,
        cf.queue_status AS queue_status,
        cf.resolved_faq_correction_id AS resolved_faq_correction_id,
        cf.created_at AS created_at,
        cf.resolved_at AS resolved_at,
        am.content AS answer_content,
        COALESCE(turn_um.content, prev_um.content) AS question_content
      FROM chat_feedback cf
      INNER JOIN chat_messages am ON am.id = cf.message_id
      LEFT JOIN chat_turns ct ON ct.assistant_message_id = am.id
      LEFT JOIN chat_messages turn_um ON turn_um.id = ct.user_message_id
      LEFT JOIN LATERAL (
        SELECT um.content
        FROM chat_messages um
        WHERE um.thread_id = am.thread_id
          AND um.role = 'user'
          AND (um.created_at, um.id) <= (am.created_at, am.id)
        ORDER BY um.created_at DESC, um.id DESC
        LIMIT 1
      ) prev_um ON turn_um.id IS NULL
      WHERE cf.queued_for_review = true
        AND cf.department_id = ANY(${deptArray})
        AND ${statusClause}
        AND ${cursorClause}
      ORDER BY cf.created_at DESC, cf.id DESC
      LIMIT ${limit + 1}
    `);

    const rows = result.rows;
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;

    const items: ChatFeedbackQueueItem[] = pageRows.map((row) => {
      const redacted = row.contains_personal_tool === true;
      return {
        feedbackId: row.feedback_id,
        departmentId: row.department_id,
        reason: row.reason,
        note: redacted ? null : row.note,
        questionText: redacted ? null : row.question_content,
        answerText: redacted ? null : row.answer_content,
        redactedForPersonalTool: redacted,
        piiWarning: true,
        queueStatus: row.queue_status,
        resolvedFaqCorrectionId: row.resolved_faq_correction_id,
        createdAt: new Date(row.created_at).toISOString(),
        resolvedAt: row.resolved_at === null ? null : new Date(row.resolved_at).toISOString(),
      };
    });

    const last = pageRows[pageRows.length - 1];
    return {
      items,
      nextCursor: hasMore && last !== undefined ? encodeCursor(new Date(last.created_at), last.feedback_id) : null,
      hasMore,
    };
  }

  async resolveFeedbackQueueItem(input: ResolveFeedbackQueueInput): Promise<ResolveFeedbackQueueResult> {
    return await this.db.transaction(async (tx) => {
      const locked = await tx.execute<{
        id: string;
        department_id: string;
        queue_status: ChatFeedbackQueueStatus;
      }>(sql`
        SELECT id, department_id, queue_status
        FROM chat_feedback
        WHERE id = ${input.feedbackId}::uuid
          AND queued_for_review = true
        FOR UPDATE
      `);

      const row = locked.rows[0];
      if (row === undefined || !input.allowedDepartmentIds.includes(row.department_id)) {
        return { kind: "not_found" };
      }

      if (row.queue_status === "resolved") {
        return { kind: "already_resolved" };
      }

      if (input.sourceKnowledgeVersionId !== null) {
        const [dept] = await tx
          .select({ id: schema.departments.id, institutionId: schema.departments.institutionId })
          .from(schema.departments)
          .where(eq(schema.departments.id, row.department_id))
          .limit(1);

        const [source] = await tx
          .select({
            status: sharedSchema.knowledgeVersions.status,
            institutionId: sharedSchema.knowledgeDocuments.institutionId,
            departmentId: sharedSchema.knowledgeDocuments.departmentId,
          })
          .from(sharedSchema.knowledgeVersions)
          .innerJoin(
            sharedSchema.knowledgeDocuments,
            eq(sharedSchema.knowledgeDocuments.id, sharedSchema.knowledgeVersions.knowledgeDocumentId),
          )
          .where(eq(sharedSchema.knowledgeVersions.id, input.sourceKnowledgeVersionId))
          .limit(1);

        const validSource =
          dept !== undefined &&
          source !== undefined &&
          source.status === "published" &&
          (source.departmentId === dept.id ||
            (source.departmentId === null && source.institutionId === dept.institutionId));

        if (!validSource) {
          return { kind: "invalid_source_version" };
        }
      }

      const faqCorrectionId = randomUUID();
      const status: "draft" | "published" = input.publish ? "published" : "draft";

      await tx.insert(knowledgeSchema.faqCorrections).values({
        id: faqCorrectionId,
        departmentId: row.department_id,
        questionNormalized: input.questionNormalized,
        correctedAnswer: input.correctedAnswer,
        sourceKnowledgeVersionId: input.sourceKnowledgeVersionId,
        piiScrubbed: true,
        status,
        approvedByUserId: input.publish ? input.actorUserId : null,
        version: 1,
        createdAt: input.now,
        updatedAt: input.now,
      });

      await tx
        .update(chatSchema.chatFeedback)
        .set({
          queueStatus: "resolved",
          resolvedByUserId: input.actorUserId,
          resolvedAt: input.now,
          resolvedFaqCorrectionId: faqCorrectionId,
        })
        .where(eq(chatSchema.chatFeedback.id, row.id));

      await tx.insert(schema.auditEvents).values({
        id: randomUUID(),
        actorUserId: input.actorUserId,
        actorRole: "commission",
        action: input.publish ? "faq_correction.published" : "faq_correction.created",
        targetType: "faq_correction",
        targetId: faqCorrectionId,
        departmentId: row.department_id,
        requestId: input.requestId,
        metadata: {
          fromFeedbackQueue: true,
          feedbackId: row.id,
          status,
          piiScrubbed: true,
        },
        createdAt: input.now,
      });

      return {
        kind: "resolved",
        feedbackId: row.id,
        faqCorrectionId,
        status,
        version: 1,
        resolvedAt: input.now,
        retrievalIndexUpdated: status === "published",
      };
    });
  }
}

export class PostgresPersonalToolsRepository implements PersonalToolsDataPort {
  readonly documentChecklist: DocumentChecklistPort;

  constructor(
    private readonly pool: Pool,
    documentChecklist?: DocumentChecklistPort,
  ) {
    this.documentChecklist = documentChecklist ?? new PostgresDocumentChecklistPort(pool);
  }

  async getMyApplicationStatus(input: {
    readonly studentUserId: string;
    readonly departmentId: string;
    readonly termId: string;
    readonly applicationId?: string;
  }): Promise<StudentApplicationStatusResult> {
    const profileRes = await this.pool.query<{
      phone: string | null;
      contact_email: string | null;
    }>(
      `SELECT phone, contact_email
       FROM student_profiles
       WHERE user_id = $1::uuid AND department_id = $2::uuid
       LIMIT 1`,
      [input.studentUserId, input.departmentId],
    );

    const profile = profileRes.rows[0];
    const missingProfileFields: ("phone" | "contactEmail")[] = [];
    if (profile !== undefined) {
      if (profile.phone === null || profile.phone.trim().length === 0) {
        missingProfileFields.push("phone");
      }
      if (profile.contact_email === null || profile.contact_email.trim().length === 0) {
        missingProfileFields.push("contactEmail");
      }
    }

    // Strict ownership enforcement in SQL: student_id MUST equal session userId and department_id MUST match.
    // Never selects internal commission notes or other students' rows.
    const appRes = await this.pool.query<{
      id: string;
      status: string;
      internship_type: string;
      company_name: string | null;
      planned_start_date: string | null;
      planned_end_date: string | null;
      submitted_at: Date | null;
      updated_at: Date;
      latest_public_reason: string | null;
    }>(
      `SELECT
         ia.id,
         ia.status,
         ia.internship_type,
         COALESCE(c.name, ia.company_draft->>'name') AS company_name,
         ia.planned_start_date::text AS planned_start_date,
         ia.planned_end_date::text AS planned_end_date,
         ia.submitted_at,
         ia.updated_at,
         latest_ev.reason AS latest_public_reason
       FROM internship_applications ia
       LEFT JOIN companies c ON c.id = ia.company_id
       LEFT JOIN LATERAL (
         SELECT ev.reason
         FROM application_status_events ev
         WHERE ev.application_id = ia.id
           AND ev.reason IS NOT NULL
         ORDER BY ev.created_at DESC, ev.id DESC
         LIMIT 1
       ) latest_ev ON TRUE
       WHERE ia.student_id = $1::uuid
         AND ia.department_id = $2::uuid
         AND ($3::uuid IS NULL OR ia.id = $3::uuid)
       ORDER BY (ia.term_id = $4::uuid) DESC, ia.updated_at DESC, ia.id DESC
       LIMIT 5`,
      [input.studentUserId, input.departmentId, input.applicationId ?? null, input.termId],
    );

    return {
      found: appRes.rows.length > 0,
      applications: appRes.rows.map((row) => ({
        applicationId: row.id,
        status: row.status,
        internshipType: row.internship_type,
        companyName: row.company_name,
        plannedStartDate: row.planned_start_date,
        plannedEndDate: row.planned_end_date,
        submittedAt: row.submitted_at === null ? null : row.submitted_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
        latestPublicReason: row.latest_public_reason,
      })),
      missingProfileFields,
    };
  }

  async getMyDeadlineSummary(input: {
    readonly departmentId: string;
    readonly termId: string;
  }): Promise<DeadlineSummaryResult> {
    const noticeRes = await this.pool.query<{ value_json: unknown }>(
      `SELECT value_json
       FROM system_settings
       WHERE setting_key = 'calendar.unpublished_notice'
         AND (department_id = $1::uuid OR department_id IS NULL)
       ORDER BY (department_id IS NOT NULL) DESC
       LIMIT 1`,
      [input.departmentId],
    );

    const rawNotice = noticeRes.rows[0]?.value_json;
    const unpublishedNotice =
      typeof rawNotice === "string" && rawNotice.trim().length > 0
        ? rawNotice.trim()
        : "Takvim tarihi henüz açıklanmadı.";

    // Only published events with concrete dates are returned; unpublished dates are never leaked.
    const eventsRes = await this.pool.query<{
      event_type: string;
      label: string;
      event_date: string;
      source_ref: string | null;
    }>(
      `SELECT
         e.event_type,
         e.label,
         e.event_date::text AS event_date,
         e.source_ref
       FROM academic_calendar_events e
       INNER JOIN academic_calendars c ON c.id = e.calendar_id
       WHERE c.department_id = $1::uuid
         AND c.term_id = $2::uuid
         AND e.is_published = true
         AND e.event_date IS NOT NULL
       ORDER BY e.event_date ASC, e.event_type ASC`,
      [input.departmentId, input.termId],
    );

    return {
      hasPublishedDeadline: eventsRes.rows.length > 0,
      events: eventsRes.rows.map((row) => ({
        eventType: row.event_type,
        label: row.label,
        eventDate: row.event_date,
        sourceRef: row.source_ref,
      })),
      unpublishedNotice,
    };
  }
}
