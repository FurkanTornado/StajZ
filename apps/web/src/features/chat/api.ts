import type {
  ChatCitation,
  ChatFeedbackReason,
  ChatMessageListResponse,
  ChatSseDoneEvent,
  ChatSseErrorEvent,
  ChatSseMetaEvent,
  ChatSseToolStatusEvent,
  ChatSseUncertaintyEvent,
  ChatThreadListResponse,
  CreateChatFeedbackResponse,
  CreateChatThreadResponse,
} from "@stajz/contracts";

export type ChatHttpResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly message: string; readonly retryable: boolean };

const GENERIC_ERROR = "İşlem tamamlanamadı. Lütfen daha sonra tekrar deneyin.";

async function parseErrorBody(response: Response): Promise<{ code: string; message: string; retryable: boolean }> {
  try {
    const payload = (await response.json()) as {
      error?: { code?: string; message?: string; retryable?: boolean };
    };
    return {
      code: typeof payload.error?.code === "string" ? payload.error.code : "INTERNAL_ERROR",
      message:
        typeof payload.error?.message === "string" && payload.error.message.trim().length > 0
          ? payload.error.message
          : GENERIC_ERROR,
      retryable: payload.error?.retryable === true,
    };
  } catch {
    return {
      code: "INTERNAL_ERROR",
      message: GENERIC_ERROR,
      retryable: response.status >= 500,
    };
  }
}

async function chatJsonRequest<T>(
  url: string,
  options: {
    readonly method?: "GET" | "POST";
    readonly csrfToken?: string | null;
    readonly body?: unknown;
    readonly signal?: AbortSignal;
  } = {},
): Promise<ChatHttpResult<T>> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (method !== "GET" && options.csrfToken !== undefined && options.csrfToken !== null && options.csrfToken.length > 0) {
    headers["x-csrf-token"] = options.csrfToken;
  }

  try {
    const response = await fetch(url, {
      method,
      credentials: "include",
      cache: "no-store",
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (response.ok) {
      return { ok: true, data: (await response.json()) as T };
    }
    const err = await parseErrorBody(response);
    return { ok: false, status: response.status, ...err };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return { ok: false, status: 0, code: "ABORTED", message: "İstek iptal edildi.", retryable: true };
    }
    return {
      ok: false,
      status: 0,
      code: "NETWORK_ERROR",
      message: "Sunucuya ulaşılamadı. Bağlantınızı kontrol edip yeniden deneyin.",
      retryable: true,
    };
  }
}

export async function listChatThreads(cursor?: string, signal?: AbortSignal): Promise<ChatHttpResult<ChatThreadListResponse>> {
  const query = cursor !== undefined ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return await chatJsonRequest<ChatThreadListResponse>(`/api/v1/chat/threads${query}`, {
    ...(signal === undefined ? {} : { signal }),
  });
}

export async function createChatThread(
  csrfToken: string | null,
  title?: string,
  signal?: AbortSignal,
): Promise<ChatHttpResult<CreateChatThreadResponse>> {
  return await chatJsonRequest<CreateChatThreadResponse>("/api/v1/chat/threads", {
    method: "POST",
    csrfToken,
    body: title !== undefined && title.trim().length > 0 ? { title: title.trim() } : {},
    ...(signal === undefined ? {} : { signal }),
  });
}

export async function listChatMessages(
  threadId: string,
  cursor?: string,
  signal?: AbortSignal,
): Promise<ChatHttpResult<ChatMessageListResponse>> {
  const query = cursor !== undefined ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return await chatJsonRequest<ChatMessageListResponse>(
    `/api/v1/chat/threads/${encodeURIComponent(threadId)}/messages${query}`,
    { ...(signal === undefined ? {} : { signal }) },
  );
}

export async function submitChatFeedback(
  messageId: string,
  csrfToken: string | null,
  body: { readonly reason: ChatFeedbackReason; readonly note?: string },
): Promise<ChatHttpResult<CreateChatFeedbackResponse>> {
  return await chatJsonRequest<CreateChatFeedbackResponse>(
    `/api/v1/chat/messages/${encodeURIComponent(messageId)}/feedback`,
    {
      method: "POST",
      csrfToken,
      body: {
        reason: body.reason,
        ...(body.note !== undefined && body.note.trim().length > 0 ? { note: body.note.trim() } : {}),
      },
    },
  );
}

/**
 * Keeps the same Idempotency-Key across retries of the same thread + trimmed question,
 * generating a new key only when the user changes the question or switches threads.
 */
export class ChatTurnKeyTracker {
  private pending: { threadId: string; content: string; key: string } | null = null;

  getOrCreateKey(
    threadId: string,
    rawContent: string,
    generate: () => string = () => crypto.randomUUID(),
  ): string {
    const normalized = rawContent.trim();
    if (
      this.pending !== null &&
      this.pending.threadId === threadId &&
      this.pending.content === normalized
    ) {
      return this.pending.key;
    }
    const key = generate();
    this.pending = { threadId, content: normalized, key };
    return key;
  }

  getCurrentKey(): string | null {
    return this.pending?.key ?? null;
  }

  clear(): void {
    this.pending = null;
  }
}

export type ParsedSseFrame = {
  readonly event: string;
  readonly data: unknown;
};

/**
 * Incrementally extracts complete SSE frames from a text buffer and returns the unparsed remainder.
 */
export function extractSseFrames(buffer: string): {
  readonly frames: readonly ParsedSseFrame[];
  readonly remainder: string;
} {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const parts = normalized.split("\n\n");
  const remainder = parts.pop() ?? "";
  const frames: ParsedSseFrame[] = [];

  for (const block of parts) {
    const trimmed = block.trim();
    if (trimmed.length === 0) continue;
    let eventName = "";
    const dataLines: string[] = [];
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) {
        eventName = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trimStart());
      }
    }
    if (eventName.length === 0 || dataLines.length === 0) continue;
    try {
      frames.push({
        event: eventName,
        data: JSON.parse(dataLines.join("\n")) as unknown,
      });
    } catch {
      // Malformed frame is ignored rather than crashing the UI.
    }
  }

  return { frames, remainder };
}

export type StreamChatCallbacks = {
  readonly onMeta?: (event: ChatSseMetaEvent, replayed: boolean) => void;
  readonly onToolStatus?: (event: ChatSseToolStatusEvent) => void;
  readonly onDelta?: (text: string) => void;
  readonly onCitation?: (citation: ChatCitation) => void;
  readonly onUncertainty?: (event: ChatSseUncertaintyEvent) => void;
  readonly onDone?: (event: ChatSseDoneEvent) => void;
  readonly onError?: (event: ChatSseErrorEvent) => void;
};

export type StreamChatOutcome =
  | { readonly kind: "done"; readonly replayed: boolean }
  | { readonly kind: "error"; readonly error: ChatSseErrorEvent }
  | { readonly kind: "aborted" };

export async function streamChatMessage(params: {
  readonly threadId: string;
  readonly content: string;
  readonly csrfToken: string | null;
  readonly idempotencyKey: string;
  readonly signal: AbortSignal;
  readonly callbacks: StreamChatCallbacks;
}): Promise<StreamChatOutcome> {
  const headers: Record<string, string> = {
    accept: "text/event-stream",
    "content-type": "application/json",
    "idempotency-key": params.idempotencyKey,
  };
  if (params.csrfToken !== null && params.csrfToken.length > 0) {
    headers["x-csrf-token"] = params.csrfToken;
  }

  let response: Response;
  try {
    response = await fetch(`/api/v1/chat/threads/${encodeURIComponent(params.threadId)}/messages`, {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers,
      body: JSON.stringify({ content: params.content }),
      signal: params.signal,
    });
  } catch (error) {
    if (params.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
      return { kind: "aborted" };
    }
    const networkErr: ChatSseErrorEvent = {
      code: "NETWORK_ERROR",
      message: "Bağlantı kesildi. Sorunuz korundu, aynı anahtarla yeniden deneyebilirsiniz.",
      retryable: true,
    };
    params.callbacks.onError?.(networkErr);
    return { kind: "error", error: networkErr };
  }

  if (!response.ok) {
    const err = await parseErrorBody(response);
    const sseError: ChatSseErrorEvent = {
      code: err.code,
      message: err.message,
      retryable: err.retryable || response.status === 409 || response.status >= 500,
    };
    params.callbacks.onError?.(sseError);
    return { kind: "error", error: sseError };
  }

  const replayed = response.headers.get("idempotent-replayed") === "true";
  const reader = response.body?.getReader();
  if (reader === undefined) {
    const err: ChatSseErrorEvent = {
      code: "NETWORK_ERROR",
      message: "Yanıt akışı açılamadı. Yeniden deneyebilirsiniz.",
      retryable: true,
    };
    params.callbacks.onError?.(err);
    return { kind: "error", error: err };
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let sawDone = false;
  let sawError: ChatSseErrorEvent | null = null;

  const dispatchFrame = (frame: ParsedSseFrame) => {
    if (frame.event === "meta") {
      params.callbacks.onMeta?.(frame.data as ChatSseMetaEvent, replayed);
    } else if (frame.event === "tool_status") {
      params.callbacks.onToolStatus?.(frame.data as ChatSseToolStatusEvent);
    } else if (frame.event === "delta") {
      const payload = frame.data as { text?: string };
      if (typeof payload.text === "string" && payload.text.length > 0) {
        params.callbacks.onDelta?.(payload.text);
      }
    } else if (frame.event === "citation") {
      params.callbacks.onCitation?.(frame.data as ChatCitation);
    } else if (frame.event === "uncertainty") {
      params.callbacks.onUncertainty?.(frame.data as ChatSseUncertaintyEvent);
    } else if (frame.event === "done") {
      sawDone = true;
      params.callbacks.onDone?.(frame.data as ChatSseDoneEvent);
    } else if (frame.event === "error") {
      sawError = frame.data as ChatSseErrorEvent;
      params.callbacks.onError?.(sawError);
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const extracted = extractSseFrames(buffer);
      buffer = extracted.remainder;
      for (const frame of extracted.frames) {
        dispatchFrame(frame);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      const extracted = extractSseFrames(`${buffer}\n\n`);
      for (const frame of extracted.frames) {
        dispatchFrame(frame);
      }
    }
  } catch (error) {
    if (params.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
      await reader.cancel().catch(() => undefined);
      return { kind: "aborted" };
    }
    const dropped: ChatSseErrorEvent = {
      code: "NETWORK_ERROR",
      message: "Yanıt akışı sırasında bağlantı kesildi. Sorunuz korundu, yeniden deneyebilirsiniz.",
      retryable: true,
    };
    params.callbacks.onError?.(dropped);
    return { kind: "error", error: dropped };
  }

  if (params.signal.aborted) {
    return { kind: "aborted" };
  }
  if (sawError !== null) {
    return { kind: "error", error: sawError };
  }
  if (sawDone) {
    return { kind: "done", replayed };
  }

  const incomplete: ChatSseErrorEvent = {
    code: "NETWORK_ERROR",
    message: "Yanıt tamamlanmadan bağlantı kapandı. Sorunuz korundu, yeniden deneyebilirsiniz.",
    retryable: true,
  };
  params.callbacks.onError?.(incomplete);
  return { kind: "error", error: incomplete };
}
