import type {
  AnalysisJobDetailResponse,
  ApplicationDocumentsResponse,
  CreateAnalysisJobRequest,
  CreateAnalysisJobResponse,
  DocumentCheckClient,
  DocumentCheckErrorKind,
  DocumentPreviewContentResponse,
  DocumentVersionFindingsResponse,
  DocumentVersionsResponse,
  FindingSourceType,
  ResultStatus,
} from "./types.js";

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const VALID_ANALYSIS_STATUSES = new Set(["queued", "running", "completed", "failed", "cancelled"]);
const VALID_START_STATUSES = new Set(["queued", "running", "failed"]);
const VALID_RESULT_STATUSES = new Set(["pass", "issue", "uncertain", "not_applicable", "technical_error"]);
const VALID_SOURCE_TYPES = new Set(["deterministic_rule", "ai", "system"]);
const VALID_PREVIEW_KINDS = new Set(["docx", "xlsx", "pdf", "image"]);
const VALID_LOCATION_KINDS = new Set([
  "page_region",
  "docx_paragraph",
  "docx_table_cell",
  "xlsx_cell",
  "document",
]);

export class DocumentCheckApiError extends Error {
  readonly kind: DocumentCheckErrorKind;
  readonly status: number | null;
  readonly code: string | undefined;
  readonly retryable: boolean;

  constructor(
    kind: DocumentCheckErrorKind,
    message: string,
    options?: { readonly status?: number | null; readonly code?: string; readonly retryable?: boolean },
  ) {
    super(message);
    this.name = "DocumentCheckApiError";
    this.kind = kind;
    this.status = options?.status ?? null;
    this.code = options?.code;
    this.retryable =
      options?.retryable ??
      (kind === "network" ||
        kind === "server" ||
        kind === "service_unavailable" ||
        kind === "invalid_response");
  }
}

export class IdempotencyKeyManager {
  private readonly keys = new Map<string, { signature: string; key: string }>();

  getOrCreate(
    scope: string,
    signature: string,
    generate: () => string = () => crypto.randomUUID(),
  ): string {
    const existing = this.keys.get(scope);
    if (existing !== undefined && existing.signature === signature) {
      return existing.key;
    }
    const key = generate();
    this.keys.set(scope, { signature, key });
    return key;
  }

  clear(scope: string): void {
    this.keys.delete(scope);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isValidAiExecution(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value.mode === "string" &&
    typeof value.isMock === "boolean" &&
    (value.providerId === null || typeof value.providerId === "string") &&
    (value.modelId === null || typeof value.modelId === "string") &&
    (value.modelVersion === null || typeof value.modelVersion === "string") &&
    typeof value.taskProfileId === "string" &&
    typeof value.taskProfileVersion === "string"
  );
}

function isValidLocation(value: unknown): boolean {
  if (!isRecord(value) || typeof value.kind !== "string" || !VALID_LOCATION_KINDS.has(value.kind)) {
    return false;
  }
  switch (value.kind) {
    case "document":
      return true;
    case "page_region":
      return (
        typeof value.page === "number" &&
        typeof value.x === "number" &&
        typeof value.y === "number" &&
        typeof value.width === "number" &&
        typeof value.height === "number"
      );
    case "docx_paragraph":
      return typeof value.paragraphIndex === "number";
    case "docx_table_cell":
      return (
        typeof value.tableIndex === "number" &&
        typeof value.rowIndex === "number" &&
        typeof value.cellIndex === "number"
      );
    case "xlsx_cell":
      return isNonEmptyString(value.sheetName) && isNonEmptyString(value.range);
    default:
      return false;
  }
}

function isValidApplicationDocumentsResponse(value: unknown): value is ApplicationDocumentsResponse {
  if (!isRecord(value) || !Array.isArray(value.items)) return false;
  return value.items.every((item) => {
    if (!isRecord(item)) return false;
    if (
      !isNonEmptyString(item.documentId) ||
      typeof item.applicationDocumentType !== "string" ||
      !(item.currentVersionId === null || typeof item.currentVersionId === "string") ||
      !Array.isArray(item.versions)
    ) {
      return false;
    }
    return item.versions.every(
      (ver) =>
        isRecord(ver) &&
        isNonEmptyString(ver.versionId) &&
        typeof ver.versionNumber === "number" &&
        typeof ver.isCurrent === "boolean" &&
        typeof ver.mimeType === "string" &&
        typeof ver.createdAt === "string",
    );
  });
}

function isValidDocumentVersionsResponse(value: unknown): value is DocumentVersionsResponse {
  if (!isRecord(value)) return false;
  if (
    !isNonEmptyString(value.documentId) ||
    typeof value.applicationDocumentType !== "string" ||
    !(value.currentVersionId === null || typeof value.currentVersionId === "string") ||
    !Array.isArray(value.items)
  ) {
    return false;
  }
  return value.items.every(
    (item) =>
      isRecord(item) &&
      isNonEmptyString(item.versionId) &&
      typeof item.versionNumber === "number" &&
      typeof item.isCurrent === "boolean" &&
      typeof item.mimeType === "string" &&
      typeof item.byteSize === "number" &&
      typeof item.scanStatus === "string" &&
      typeof item.createdAt === "string",
  );
}

function isValidSafePreviewContent(value: unknown, expectedKind: string): boolean {
  if (!isRecord(value) || value.kind !== expectedKind) return false;
  switch (expectedKind) {
    case "docx":
      return (
        Array.isArray(value.blocks) &&
        value.blocks.every((block) => {
          if (!isRecord(block)) return false;
          if (block.kind === "paragraph") {
            return (
              typeof block.paragraphIndex === "number" &&
              typeof block.text === "string" &&
              isValidLocation(block.location)
            );
          }
          if (block.kind === "table") {
            return (
              typeof block.tableIndex === "number" &&
              Array.isArray(block.rows) &&
              block.rows.every(
                (row) =>
                  isRecord(row) &&
                  typeof row.rowIndex === "number" &&
                  Array.isArray(row.cells) &&
                  row.cells.every(
                    (cell) =>
                      isRecord(cell) &&
                      typeof cell.cellIndex === "number" &&
                      typeof cell.text === "string" &&
                      isValidLocation(cell.location),
                  ),
              )
            );
          }
          return false;
        })
      );
    case "xlsx":
      return (
        Array.isArray(value.sheets) &&
        value.sheets.every(
          (sheet) =>
            isRecord(sheet) &&
            typeof sheet.sheetName === "string" &&
            Array.isArray(sheet.rows) &&
            sheet.rows.every(
              (row) =>
                isRecord(row) &&
                typeof row.rowIndex === "number" &&
                Array.isArray(row.cells) &&
                row.cells.every(
                  (cell) =>
                    isRecord(cell) &&
                    typeof cell.address === "string" &&
                    typeof cell.column === "string" &&
                    typeof cell.row === "number" &&
                    typeof cell.text === "string" &&
                    isValidLocation(cell.location),
                ),
            ),
        )
      );
    case "pdf":
      return typeof value.pageCount === "number" && Array.isArray(value.pages);
    case "image":
      return (
        typeof value.width === "number" &&
        typeof value.height === "number" &&
        Array.isArray(value.segments)
      );
    default:
      return false;
  }
}

function isValidDocumentPreviewResponse(value: unknown): value is DocumentPreviewContentResponse {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.versionId) &&
    typeof value.applicationDocumentType === "string" &&
    typeof value.contentKind === "string" &&
    VALID_PREVIEW_KINDS.has(value.contentKind) &&
    isValidSafePreviewContent(value.safeContent, value.contentKind)
  );
}

function isValidFindingsResponse(value: unknown): value is DocumentVersionFindingsResponse {
  if (!isRecord(value)) return false;
  if (
    !isNonEmptyString(value.documentVersionId) ||
    typeof value.isCurrentVersion !== "boolean" ||
    typeof value.ruleSetVersionId !== "string" ||
    !Array.isArray(value.items)
  ) {
    return false;
  }
  return value.items.every(
    (item) =>
      isRecord(item) &&
      isNonEmptyString(item.findingId) &&
      typeof item.ruleId === "string" &&
      typeof item.status === "string" &&
      VALID_RESULT_STATUSES.has(item.status) &&
      typeof item.sourceType === "string" &&
      VALID_SOURCE_TYPES.has(item.sourceType) &&
      typeof item.blocksSubmission === "boolean" &&
      typeof item.requiresHumanReview === "boolean" &&
      typeof item.summary === "string" &&
      typeof item.recommendedAction === "string" &&
      isValidLocation(item.location),
  );
}

function isValidCreateAnalysisJobResponse(value: unknown): value is CreateAnalysisJobResponse {
  if (!isRecord(value)) return false;
  return (
    (value.jobId === null || typeof value.jobId === "string") &&
    isNonEmptyString(value.analysisRunId) &&
    typeof value.runNumber === "number" &&
    isNonEmptyString(value.documentVersionId) &&
    typeof value.status === "string" &&
    VALID_START_STATUSES.has(value.status) &&
    typeof value.ruleSetVersionId === "string" &&
    typeof value.analysisProfileVersion === "number" &&
    typeof value.triggerKind === "string" &&
    typeof value.reused === "boolean" &&
    isValidAiExecution(value.aiExecution)
  );
}

function isValidAnalysisJobDetailResponse(value: unknown): value is AnalysisJobDetailResponse {
  if (!isRecord(value)) return false;
  return (
    (value.jobId === null || typeof value.jobId === "string") &&
    isNonEmptyString(value.analysisRunId) &&
    typeof value.runNumber === "number" &&
    isNonEmptyString(value.documentVersionId) &&
    typeof value.isCurrentVersion === "boolean" &&
    typeof value.isLatestForVersion === "boolean" &&
    typeof value.status === "string" &&
    VALID_ANALYSIS_STATUSES.has(value.status) &&
    typeof value.ruleSetVersionId === "string" &&
    typeof value.policyVersionId === "string" &&
    typeof value.analysisProfileVersion === "number" &&
    typeof value.triggerKind === "string" &&
    typeof value.requiresHumanReview === "boolean" &&
    isValidAiExecution(value.aiExecution)
  );
}

function classifyHttpStatus(status: number): DocumentCheckErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 503) return "service_unavailable";
  return "server";
}

function defaultMessageForKind(kind: DocumentCheckErrorKind, code?: string): string {
  switch (kind) {
    case "unauthorized":
      return "Oturumunuz sona erdi. Devam etmek için yeniden giriş yapın.";
    case "forbidden":
      return "Bu belgeyi görüntüleme veya bu işlemi yapma yetkiniz yok.";
    case "not_found":
      return "Belge bulunamadı veya erişim yetkiniz yok.";
    case "conflict":
      if (code === "APPLICATION_FINALIZED") {
        return "Karara bağlanmış başvuruda yeniden analiz başlatılamaz.";
      }
      if (code === "APPLICATION_NOT_EDITABLE") {
        return "Gönderilmiş veya düzenlemeye kapalı başvuruda yeniden analiz başlatılamaz.";
      }
      if (code === "ANALYSIS_ALREADY_RUNNING") {
        return "Bu sürüm için zaten çalışan bir analiz var.";
      }
      return "Başvuru veya analiz durumu nedeniyle bu işlem şu an yapılamadı.";
    case "service_unavailable":
      return "Belge veya analiz servisi geçici olarak kullanılamıyor. Kısa bir süre sonra yeniden deneyin.";
    case "invalid_response":
      return "Sunucudan eksik veya beklenmeyen bir yanıt alındı. Lütfen yeniden deneyin.";
    case "network":
      return "Sunucuya ulaşılamadı. Bağlantınızı kontrol edip yeniden deneyin.";
    case "server":
      return "İşlem şu anda tamamlanamadı. Lütfen yeniden deneyin.";
  }
}

async function parseErrorResponse(response: Response): Promise<DocumentCheckApiError> {
  const kind = classifyHttpStatus(response.status);
  let code: string | undefined;
  let serverMessage: string | undefined;
  let retryable =
    kind === "service_unavailable" ||
    response.status === 429 ||
    response.status >= 500;

  try {
    const payload = (await response.json()) as {
      error?: { code?: string; message?: string; retryable?: boolean };
    };
    if (typeof payload.error?.code === "string" && payload.error.code.length > 0) {
      code = payload.error.code;
    }
    if (typeof payload.error?.message === "string" && payload.error.message.trim().length > 0) {
      serverMessage = payload.error.message.trim();
    }
    if (typeof payload.error?.retryable === "boolean") {
      retryable = payload.error.retryable;
    }
  } catch {
    // JSON gövdesi okunamazsa durum koduna uygun varsayılan Türkçe mesaj kullanılır.
  }

  const message = serverMessage ?? defaultMessageForKind(kind, code);

  return new DocumentCheckApiError(kind, message, {
    status: response.status,
    ...(code !== undefined ? { code } : {}),
    retryable,
  });
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function buildSearchParams(entries: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined && String(value).length > 0) {
      params.set(key, String(value));
    }
  }
  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

async function fetchValidatedJson<T>(
  fetcher: FetchLike,
  url: string,
  validate: (value: unknown) => value is T,
  init: RequestInit = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetcher(url, {
      ...init,
      credentials: "include",
      cache: "no-store",
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new DocumentCheckApiError("network", defaultMessageForKind("network"), { retryable: true });
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new DocumentCheckApiError("invalid_response", defaultMessageForKind("invalid_response"), {
      status: response.status,
      retryable: true,
    });
  }

  if (!validate(parsed)) {
    throw new DocumentCheckApiError("invalid_response", defaultMessageForKind("invalid_response"), {
      status: response.status,
      retryable: true,
    });
  }

  return parsed;
}

export function createHttpDocumentCheckClient(
  fetcher: FetchLike = fetch,
  basePath = "/api/v1",
): DocumentCheckClient {
  return {
    isMockClient: false,

    getApplicationDocuments(
      applicationId: string,
      signal?: AbortSignal,
    ): Promise<ApplicationDocumentsResponse> {
      const path = `${basePath}/applications/${encodeURIComponent(applicationId)}/documents`;
      return fetchValidatedJson(fetcher, path, isValidApplicationDocumentsResponse, {
        method: "GET",
        ...(signal !== undefined ? { signal } : {}),
      });
    },

    getDocumentVersions(documentId: string, signal?: AbortSignal): Promise<DocumentVersionsResponse> {
      const path = `${basePath}/documents/${encodeURIComponent(documentId)}/versions`;
      return fetchValidatedJson(fetcher, path, isValidDocumentVersionsResponse, {
        method: "GET",
        ...(signal !== undefined ? { signal } : {}),
      });
    },

    getPreviewContent(
      versionId: string,
      query?: { sheet?: string; page?: number },
      signal?: AbortSignal,
    ): Promise<DocumentPreviewContentResponse> {
      const suffix = buildSearchParams({ sheet: query?.sheet, page: query?.page });
      const path = `${basePath}/document-versions/${encodeURIComponent(versionId)}/preview-content${suffix}`;
      return fetchValidatedJson(fetcher, path, isValidDocumentPreviewResponse, {
        method: "GET",
        ...(signal !== undefined ? { signal } : {}),
      });
    },

    getVersionFindings(
      versionId: string,
      query?: { status?: ResultStatus; sourceType?: FindingSourceType },
      signal?: AbortSignal,
    ): Promise<DocumentVersionFindingsResponse> {
      const suffix = buildSearchParams({ status: query?.status, sourceType: query?.sourceType });
      const path = `${basePath}/document-versions/${encodeURIComponent(versionId)}/findings${suffix}`;
      return fetchValidatedJson(fetcher, path, isValidFindingsResponse, {
        method: "GET",
        ...(signal !== undefined ? { signal } : {}),
      });
    },

    createAnalysisJob(
      versionId: string,
      body: CreateAnalysisJobRequest,
      options: { csrfToken: string | null; idempotencyKey: string; signal?: AbortSignal },
    ): Promise<CreateAnalysisJobResponse> {
      const path = `${basePath}/document-versions/${encodeURIComponent(versionId)}/analysis-jobs`;
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "idempotency-key": options.idempotencyKey,
      };
      if (options.csrfToken !== null && options.csrfToken.length > 0) {
        headers["x-csrf-token"] = options.csrfToken;
      }
      return fetchValidatedJson(fetcher, path, isValidCreateAnalysisJobResponse, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      });
    },

    getAnalysisJob(jobId: string, signal?: AbortSignal): Promise<AnalysisJobDetailResponse> {
      const path = `${basePath}/analysis-jobs/${encodeURIComponent(jobId)}`;
      return fetchValidatedJson(fetcher, path, isValidAnalysisJobDetailResponse, {
        method: "GET",
        ...(signal !== undefined ? { signal } : {}),
      });
    },

    async downloadVersionBytes(versionId: string, signal?: AbortSignal): Promise<Uint8Array> {
      const path = `${basePath}/document-versions/${encodeURIComponent(versionId)}/download`;
      let response: Response;
      try {
        response = await fetcher(path, {
          method: "GET",
          credentials: "include",
          cache: "no-store",
          ...(signal !== undefined ? { signal } : {}),
        });
      } catch (error) {
        if (isAbortError(error)) throw error;
        throw new DocumentCheckApiError("network", defaultMessageForKind("network"), { retryable: true });
      }

      if (!response.ok) {
        throw await parseErrorResponse(response);
      }
      return new Uint8Array(await response.arrayBuffer());
    },

    getDownloadUrl(versionId: string): string {
      return `${basePath}/document-versions/${encodeURIComponent(versionId)}/download`;
    },
  };
}

export function classifyDocumentCheckError(error: unknown): {
  readonly kind: DocumentCheckErrorKind;
  readonly message: string;
  readonly retryable: boolean;
  readonly code?: string;
} {
  if (error instanceof DocumentCheckApiError) {
    return {
      kind: error.kind,
      message: error.message,
      retryable: error.retryable,
      ...(error.code !== undefined ? { code: error.code } : {}),
    };
  }
  return {
    kind: "network",
    message: defaultMessageForKind("network"),
    retryable: true,
  };
}

/**
 * Sahte veri yalnız geliştirme modunda ve açıkça ?mock=1 / ?mockScenario=... ile istendiğinde yüklenir.
 * Production derlemesinde import.meta.env.DEV === false olduğu için mock modülleri hiç pakete girmez.
 * Gerçek API çağrıları başarısız olduğunda sahte veriye gizlice düşülmez.
 */
export async function resolveDocumentCheckClient(
  search: string,
  documentId?: string,
): Promise<DocumentCheckClient> {
  if (import.meta.env.DEV) {
    const params = new URLSearchParams(search);
    const scenario = params.get("mockScenario");
    if (params.get("mock") === "1" || (scenario !== null && scenario.length > 0)) {
      const mod = await import("./mock-client.js");
      return mod.createMockDocumentCheckClient(scenario ?? undefined, documentId);
    }
  }
  return createHttpDocumentCheckClient();
}
