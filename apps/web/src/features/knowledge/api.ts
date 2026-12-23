export type ApiCallResult<T> =
  | { ok: true; data: T }
  | { ok: false; isConflict: boolean; isNotFound: boolean; message: string };

const GENERIC_ERROR = "İşlem tamamlanamadı. Lütfen daha sonra yeniden deneyin.";
const CONFLICT_MESSAGE = "Bu kayıt siz düzenlerken güncellendi. Bilgileri yenileyip yeniden deneyin.";

export async function requestJson<T>(
  url: string,
  options: {
    method?: "GET" | "POST" | "PATCH" | "PUT";
    csrfToken?: string | null;
    idempotencyKey?: string;
    body?: unknown;
    noStore?: boolean;
  } = {},
): Promise<ApiCallResult<T>> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (method !== "GET" && options.csrfToken !== undefined && options.csrfToken !== null && options.csrfToken.length > 0) {
    headers["x-csrf-token"] = options.csrfToken;
  }
  if (method !== "GET" && options.idempotencyKey !== undefined && options.idempotencyKey.length > 0) {
    headers["idempotency-key"] = options.idempotencyKey;
  }

  try {
    const response = await fetch(url, {
      method,
      credentials: "include",
      ...(options.noStore === true || method !== "GET" ? { cache: "no-store" as const } : {}),
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });

    if (response.ok) {
      const data = await response.json() as T;
      return { ok: true, data };
    }

    let message = GENERIC_ERROR;
    try {
      const payload = await response.json() as { error?: { message?: string } };
      if (typeof payload.error?.message === "string" && payload.error.message.trim().length > 0) {
        message = payload.error.message;
      }
    } catch {
      // Sunucu mesajı okunamazsa genel mesaj kullanılır.
    }

    if (response.status === 409) {
      return { ok: false, isConflict: true, isNotFound: false, message: CONFLICT_MESSAGE };
    }
    return { ok: false, isConflict: false, isNotFound: response.status === 404, message };
  } catch {
    return { ok: false, isConflict: false, isNotFound: false, message: "Sunucuya ulaşılamadı. Bağlantınızı kontrol edip yeniden deneyin." };
  }
}

export class IdempotencyKeyStore {
  private readonly entries = new Map<string, { signature: string; key: string }>();

  getOrCreate(scope: string, signature: string, generate: () => string = () => crypto.randomUUID()): string {
    const existing = this.entries.get(scope);
    if (existing !== undefined && existing.signature === signature) {
      return existing.key;
    }
    const key = generate();
    this.entries.set(scope, { signature, key });
    return key;
  }

  clear(scope: string): void {
    this.entries.delete(scope);
  }
}

export function buildQuery(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && String(value).length > 0) {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}
