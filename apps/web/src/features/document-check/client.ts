import type {
  AnalysisJobDetailResponse,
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
    this.retryable = options?.retryable ?? (kind === "network" || kind === "server");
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

function classifyHttpStatus(status: number): DocumentCheckErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  return "server";
}

function defaultMessageForKind(kind: DocumentCheckErrorKind): string {
  switch (kind) {
    case "unauthorized":
      return "Oturumunuz sona erdi. Devam etmek için yeniden giriş yapın.";
    case "forbidden":
      return "Bu belgeyi görüntüleme yetkiniz yok.";
    case "not_found":
      return "Belge bulunamadı veya erişim yetkiniz yok.";
    case "conflict":
      return "Bu sürüm için zaten çalışan bir analiz var veya işlem durumu değişti.";
    case "network":
      return "Sunucuya ulaşılamadı. Bağlantınızı kontrol edip yeniden deneyin.";
    case "server":
      return "İşlem şu anda tamamlanamadı. Lütfen yeniden deneyin.";
  }
}

async function parseErrorResponse(response: Response): Promise<DocumentCheckApiError> {
  const kind = classifyHttpStatus(response.status);
  let message = defaultMessageForKind(kind);
  let code: string | undefined;
  let retryable = kind === "server" || response.status === 429 || response.status === 503;

  try {
    const payload = (await response.json()) as {
      error?: { code?: string; message?: string; retryable?: boolean };
    };
    if (typeof payload.error?.message === "string" && payload.error.message.trim().length > 0) {
      message = payload.error.message;
    }
    if (typeof payload.error?.code === "string" && payload.error.code.length > 0) {
      code = payload.error.code;
    }
    if (typeof payload.error?.retryable === "boolean") {
      retryable = payload.error.retryable;
    }
  } catch {
    // JSON gövdesi okunamazsa durum koduna uygun varsayılan mesaj kullanılır.
  }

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

async function fetchJson<T>(fetcher: FetchLike, url: string, init: RequestInit = {}): Promise<T> {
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
  return (await response.json()) as T;
}

export function createHttpDocumentCheckClient(
  fetcher: FetchLike = fetch,
  basePath = "/api/v1",
): DocumentCheckClient {
  return {
    isMockClient: false,

    getDocumentVersions(documentId: string, signal?: AbortSignal): Promise<DocumentVersionsResponse> {
      const path = `${basePath}/documents/${encodeURIComponent(documentId)}/versions`;
      return fetchJson<DocumentVersionsResponse>(fetcher, path, {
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
      return fetchJson<DocumentPreviewContentResponse>(fetcher, path, {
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
      return fetchJson<DocumentVersionFindingsResponse>(fetcher, path, {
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
      return fetchJson<CreateAnalysisJobResponse>(fetcher, path, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      });
    },

    getAnalysisJob(jobId: string, signal?: AbortSignal): Promise<AnalysisJobDetailResponse> {
      const path = `${basePath}/analysis-jobs/${encodeURIComponent(jobId)}`;
      return fetchJson<AnalysisJobDetailResponse>(fetcher, path, {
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
} {
  if (error instanceof DocumentCheckApiError) {
    return { kind: error.kind, message: error.message, retryable: error.retryable };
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
export async function resolveDocumentCheckClient(search: string): Promise<DocumentCheckClient> {
  if (import.meta.env.DEV) {
    const params = new URLSearchParams(search);
    const scenario = params.get("mockScenario");
    if (params.get("mock") === "1" || (scenario !== null && scenario.length > 0)) {
      const mod = await import("./mock-client.js");
      return mod.createMockDocumentCheckClient(scenario ?? undefined);
    }
  }
  return createHttpDocumentCheckClient();
}
