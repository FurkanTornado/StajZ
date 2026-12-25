import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type {
  AiExecution,
  ChatCitation,
  ChatFeedbackReason,
  ChatMessageItem,
  ChatSseErrorEvent,
  ChatSseToolStatusEvent,
  ChatThreadSummary,
  ChatUncertaintyReason,
} from "@stajz/contracts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@stajz/ui";
import type { PageContext } from "../../routing.js";
import {
  ChatTurnKeyTracker,
  createChatThread,
  listChatMessages,
  listChatThreads,
  streamChatMessage,
  submitChatFeedback,
} from "./api.js";
import {
  describeChatError,
  describeUncertainty,
  feedbackReasonOptions,
  formatChatTimestamp,
  formatToolStatusLabel,
  isMockExecution,
  type ChatBadgeTone,
} from "./labels.js";

type StreamingDraft = {
  readonly messageId: string;
  readonly content: string;
  readonly citations: readonly ChatCitation[];
  readonly toolStatusEvents: readonly ChatSseToolStatusEvent[];
  readonly uncertaintyReason: ChatUncertaintyReason | null;
  readonly aiExecution: AiExecution | null;
  readonly replayed: boolean;
};

const badgeToneClass: Record<ChatBadgeTone, string> = {
  neutral: "border-border bg-secondary text-foreground",
  success: "border-border bg-[var(--success-background)] text-[var(--success)]",
  warning: "border-border bg-[var(--warning-background)] text-[var(--warning)]",
  danger: "border-destructive bg-[var(--destructive-background)] text-destructive",
};

function ChatBadge({ tone = "neutral", children }: { readonly tone?: ChatBadgeTone; readonly children: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2.5 py-1 text-[13px] font-semibold leading-none ${badgeToneClass[tone]}`}
    >
      {children}
    </span>
  );
}

function CitationList({ citations }: { readonly citations: readonly ChatCitation[] }) {
  if (citations.length === 0) return null;
  return (
    <div className="mt-3 rounded-lg border border-border bg-secondary/70 p-3" aria-label="Kaynaklar">
      <p className="text-[13px] font-semibold text-foreground">Kaynaklar</p>
      <ul className="mt-1.5 space-y-1.5 text-[13px] leading-5 text-muted-foreground">
        {citations.map((citation, index) => (
          <li key={`${citation.knowledgeVersionId}-${citation.pageOrSectionRef}-${index}`} className="break-words">
            <span className="font-semibold text-foreground">{citation.title}</span>
            {" · "}
            <span>Sürüm {citation.version}</span>
            {" · "}
            <span>{citation.pageOrSectionRef}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MessageFeedbackForm({
  messageId,
  csrfToken,
  onSubmitted,
  onCancel,
}: {
  readonly messageId: string;
  readonly csrfToken: string | null;
  readonly onSubmitted: (messageId: string) => void;
  readonly onCancel: () => void;
}) {
  const [reason, setReason] = useState<ChatFeedbackReason>("wrong");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    const result = await submitChatFeedback(messageId, csrfToken, {
      reason,
      ...(note.trim().length > 0 ? { note } : {}),
    });
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    onSubmitted(messageId);
  }

  return (
    <form
      className="mt-3 space-y-3 rounded-lg border border-border bg-background p-3"
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
    >
      <div className="space-y-1">
        <label htmlFor={`fb-reason-${messageId}`} className="text-[13px] font-semibold text-foreground">
          Bildirim nedeni
        </label>
        <select
          id={`fb-reason-${messageId}`}
          value={reason}
          onChange={(e) => setReason(e.target.value as ChatFeedbackReason)}
          className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {feedbackReasonOptions().map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <label htmlFor={`fb-note-${messageId}`} className="text-[13px] font-semibold text-foreground">
          Kısa not (isteğe bağlı, kişisel veri yazmayın)
        </label>
        <input
          id={`fb-note-${messageId}`}
          type="text"
          value={note}
          maxLength={1000}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Örn. İlgili yönerge maddesi eksik"
          className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
      {error.length > 0 && (
        <p role="alert" className="text-[13px] font-medium text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={submitting}>
          {submitting ? "Gönderiliyor…" : "Bildirimi gönder"}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          Vazgeç
        </Button>
      </div>
    </form>
  );
}

export function ChatPage({ context }: { readonly context: PageContext }) {
  const isStudent = context.user?.roles.includes("student") === true;

  const [threads, setThreads] = useState<ChatThreadSummary[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(true);
  const [threadsNextCursor, setThreadsNextCursor] = useState<string | null>(null);
  const [threadsHasMore, setThreadsHasMore] = useState(false);
  const [threadsError, setThreadsError] = useState("");
  const [creatingThread, setCreatingThread] = useState(false);

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState("");

  const [question, setQuestion] = useState(() => {
    if (typeof window === "undefined") return "";
    const initial = new URLSearchParams(window.location.search).get("soru");
    return initial ? initial.slice(0, 2000) : "";
  });
  const [streaming, setStreaming] = useState(false);
  const [streamDraft, setStreamDraft] = useState<StreamingDraft | null>(null);
  const [streamError, setStreamError] = useState<ChatSseErrorEvent | null>(null);
  const [stoppedNotice, setStoppedNotice] = useState(false);
  const [retryTarget, setRetryTarget] = useState<{ threadId: string; content: string } | null>(null);

  const [feedbackOpenFor, setFeedbackOpenFor] = useState<string | null>(null);
  const [feedbackSentIds, setFeedbackSentIds] = useState<ReadonlySet<string>>(() => new Set());

  const logRef = useRef<HTMLDivElement>(null);
  const followLatestRef = useRef(true);
  const loadedThreadRef = useRef<string | null>(null);
  const openedThreadRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    followLatestRef.current = true;
  }, [selectedThreadId]);

  useLayoutEffect(() => {
    const log = logRef.current;
    if (log && followLatestRef.current) log.scrollTop = log.scrollHeight;
    if (log && selectedThreadId && loadedThreadRef.current === selectedThreadId && openedThreadRef.current !== selectedThreadId) {
      openedThreadRef.current = selectedThreadId;
      if (window.matchMedia("(max-width: 1023px)").matches && messages.length > 0) {
        log.scrollIntoView({ block: "center" });
      }
    }
  }, [selectedThreadId, messages, messagesLoading, streamDraft]);

  const streamAbortRef = useRef<AbortController | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);
  const turnKeyTrackerRef = useRef<ChatTurnKeyTracker>(new ChatTurnKeyTracker());

  // Abort open streams and clear sensitive chat state from memory immediately on unmount / logout.
  useEffect(() => {
    const tracker = turnKeyTrackerRef.current;
    return () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
      tracker.clear();
    };
  }, []);

  const loadThreads = useCallback(async (cursor?: string) => {
    const append = cursor !== undefined;
    if (!append) setThreadsLoading(true);
    setThreadsError("");
    const result = await listChatThreads(cursor);
    if (!result.ok) {
      if (result.code !== "ABORTED") setThreadsError(result.message);
      setThreadsLoading(false);
      return;
    }
    setThreads((prev) => (append ? [...prev, ...result.data.items] : result.data.items));
    setThreadsNextCursor(result.data.nextCursor);
    setThreadsHasMore(result.data.hasMore);
    setThreadsLoading(false);
    if (!append) {
      setSelectedThreadId((current) => current ?? result.data.items[0]?.threadId ?? null);
    }
  }, []);

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  const loadMessages = useCallback(async (threadId: string) => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;

    setMessagesLoading(true);
    setMessagesError("");
    const items: ChatMessageItem[] = [];
    let cursor: string | undefined;
    do {
      const result = await listChatMessages(threadId, cursor, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.ok) {
        setMessagesError(result.message);
        setMessagesLoading(false);
        return;
      }
      items.push(...result.data.items);
      cursor = result.data.hasMore ? result.data.nextCursor ?? undefined : undefined;
    } while (cursor !== undefined);
    loadedThreadRef.current = threadId;
    setMessages(items);
    setMessagesLoading(false);
  }, []);

  useEffect(() => {
    if (selectedThreadId === null) {
      setMessages([]);
      return;
    }
    void loadMessages(selectedThreadId);
  }, [selectedThreadId, loadMessages]);

  async function handleCreateThread(): Promise<string | null> {
    if (streaming) return null;
    setCreatingThread(true);
    setThreadsError("");
    setStreamError(null);
    setStoppedNotice(false);
    const result = await createChatThread(context.csrfToken);
    setCreatingThread(false);
    if (!result.ok) {
      setThreadsError(result.message);
      return null;
    }
    const created: ChatThreadSummary = {
      threadId: result.data.threadId,
      title: result.data.title,
      departmentId: result.data.departmentId,
      termId: result.data.termId,
      updatedAt: result.data.createdAt,
    };
    setThreads((prev) => [created, ...prev]);
    setSelectedThreadId(created.threadId);
    setMessages([]);
    turnKeyTrackerRef.current.clear();
    setRetryTarget(null);
    return created.threadId;
  }

  function handleSelectThread(threadId: string) {
    if (streaming) {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      setStreaming(false);
      setStreamDraft(null);
    }
    setSelectedThreadId(threadId);
    setStreamError(null);
    setStoppedNotice(false);
    setFeedbackOpenFor(null);
    turnKeyTrackerRef.current.clear();
    setRetryTarget(null);
  }

  async function executeSend(targetThreadId: string, rawText: string) {
    const trimmed = rawText.trim();
    if (trimmed.length === 0 || streaming) return;

    const idemKey = turnKeyTrackerRef.current.getOrCreateKey(targetThreadId, trimmed);
    const controller = new AbortController();
    streamAbortRef.current = controller;

    setStreaming(true);
    setStreamError(null);
    setStoppedNotice(false);
    setRetryTarget({ threadId: targetThreadId, content: trimmed });
    setStreamDraft({
      messageId: "",
      content: "",
      citations: [],
      toolStatusEvents: [],
      uncertaintyReason: null,
      aiExecution: null,
      replayed: false,
    });

    let streamedText = "";
    const streamedCitations: ChatCitation[] = [];
    const streamedTools: ChatSseToolStatusEvent[] = [];
    let streamedUncertainty: ChatUncertaintyReason | null = null;

    const outcome = await streamChatMessage({
      threadId: targetThreadId,
      content: trimmed,
      csrfToken: context.csrfToken,
      idempotencyKey: idemKey,
      signal: controller.signal,
      callbacks: {
        onMeta: (meta, replayed) => {
          setStreamDraft((prev) => ({
            messageId: meta.messageId,
            content: prev?.content ?? "",
            citations: prev?.citations ?? [],
            toolStatusEvents: prev?.toolStatusEvents ?? [],
            uncertaintyReason: prev?.uncertaintyReason ?? null,
            aiExecution: meta.aiExecution,
            replayed,
          }));
        },
        onToolStatus: (toolStatus) => {
          streamedTools.push(toolStatus);
          setStreamDraft((prev) =>
            prev === null ? null : { ...prev, toolStatusEvents: [...streamedTools] },
          );
        },
        onDelta: (chunk) => {
          streamedText += chunk;
          setStreamDraft((prev) => (prev === null ? null : { ...prev, content: streamedText }));
        },
        onCitation: (citation) => {
          streamedCitations.push(citation);
          setStreamDraft((prev) =>
            prev === null ? null : { ...prev, citations: [...streamedCitations] },
          );
        },
        onUncertainty: (event) => {
          streamedUncertainty = event.reason;
          setStreamDraft((prev) =>
            prev === null ? null : { ...prev, uncertaintyReason: streamedUncertainty },
          );
        },
      },
    });

    streamAbortRef.current = null;
    setStreaming(false);

    if (outcome.kind === "done") {
      turnKeyTrackerRef.current.clear();
      setQuestion("");
      setRetryTarget(null);
      setStreamDraft(null);
      setStreamError(null);
      await Promise.all([loadMessages(targetThreadId), loadThreads()]);
      return;
    }

    if (outcome.kind === "aborted") {
      // Keep written question and same Idempotency-Key so retry resumes cleanly without losing input.
      setStreamDraft(null);
      setStoppedNotice(true);
      setQuestion(trimmed);
      return;
    }

    // Error or connection drop: preserve question and same Idempotency-Key for retry.
    setStreamDraft(null);
    setStreamError(outcome.error);
    setQuestion(trimmed);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = question.trim();
    if (trimmed.length === 0 || streaming) return;

    let targetThreadId = selectedThreadId;
    if (targetThreadId === null) {
      targetThreadId = await handleCreateThread();
      if (targetThreadId === null) return;
    }
    await executeSend(targetThreadId, trimmed);
  }

  function handleStop() {
    streamAbortRef.current?.abort();
  }

  async function handleRetry() {
    if (retryTarget === null || streaming) return;
    await executeSend(retryTarget.threadId, retryTarget.content);
  }

  const errorDisplay = streamError !== null ? describeChatError(streamError) : null;

  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-primary px-5 py-7 text-primary-foreground sm:px-8 sm:py-9">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0 max-w-2xl">
            <p className="text-sm font-semibold text-accent">Staj bilgi asistanı</p>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-4xl">Sohbet asistanı</h1>
            <p className="mt-3 text-base leading-7 text-white/80">
              {isStudent
                ? "Zorunlu staj kuralları, belgeleri ve kendi başvuru durumunuz hakkında soru sorabilirsiniz. Kaynaklar yanıtın hemen altında gösterilir."
                : "Yürürlükteki bölüm ve kurum staj kaynakları hakkında hızlı soru sorabilirsiniz. Kaynaklar yanıtın hemen altında gösterilir."}
            </p>
          </div>
          <div className="shrink-0">
            <Button
              type="button"
              variant="accent"
              disabled={creatingThread || streaming}
              onClick={() => {
                void handleCreateThread();
              }}
            >
              {creatingThread ? "Açılıyor…" : "Yeni sohbet"}
            </Button>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 pb-48 lg:grid-cols-[18rem_minmax(0,1fr)] lg:pb-0">
        {/* Sohbet listesi */}
        <aside aria-label="Sohbet listesi" className="order-2 min-w-0 lg:order-1">
          <Card className="p-4 lg:max-h-[65dvh] lg:overflow-y-auto">
            <CardHeader className="p-0 pb-3">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-base">Sohbetler</CardTitle>
                <span className="text-[13px] text-muted-foreground">{threads.length} kayıt</span>
              </div>
              <CardDescription>Önceki sohbetlerinizi seçin veya yeni sohbet başlatın.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 p-0">
              {threadsError.length > 0 && (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive bg-[var(--destructive-background)] px-3 py-2 text-[13px] font-medium text-destructive"
                >
                  {threadsError}
                </p>
              )}

              {threadsLoading ? (
                <p role="status" className="rounded-lg bg-secondary px-3 py-3 text-sm text-muted-foreground">
                  Sohbetler yükleniyor…
                </p>
              ) : threads.length === 0 ? (
                <p role="status" className="rounded-lg bg-secondary px-3 py-3 text-sm text-muted-foreground">
                  Henüz sohbetiniz yok. Yeni sohbet başlatın veya aşağıdan doğrudan soru yazın.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {threads.map((thread, index) => {
                    const selected = thread.threadId === selectedThreadId;
                    const label = thread.title ?? `Sohbet ${threads.length - index}`;
                    return (
                      <li key={thread.threadId}>
                        <button
                          type="button"
                          aria-current={selected ? "true" : undefined}
                          onClick={() => handleSelectThread(thread.threadId)}
                          className={`flex min-h-11 w-full flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            selected
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-border bg-background text-foreground hover:bg-secondary"
                          }`}
                        >
                          <span className="w-full truncate text-sm font-semibold">{label}</span>
                          <span
                            className={`text-[13px] ${selected ? "text-white/80" : "text-muted-foreground"}`}
                          >
                            {formatChatTimestamp(thread.updatedAt)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              {threadsHasMore && threadsNextCursor !== null && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => {
                    void loadThreads(threadsNextCursor);
                  }}
                >
                  Daha fazla sohbet
                </Button>
              )}
            </CardContent>
          </Card>
        </aside>

        {/* Mesajlar ve soru alanı */}
        <section aria-label="Sohbet akışı" className="order-1 min-w-0 space-y-4 lg:order-2">
          <Card className="p-4 sm:p-6">
            <div
              ref={logRef}
              role="log"
              tabIndex={0}
              aria-label="Sohbet mesajları"
              aria-live="polite"
              aria-relevant="additions text"
              onScroll={(event) => {
                const log = event.currentTarget;
                followLatestRef.current = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
              }}
              className="max-h-[55dvh] space-y-4 overflow-y-auto overscroll-contain pr-1 focus-visible:outline-2 focus-visible:outline-ring"
            >
              {messagesError.length > 0 && (
                <p
                  role="alert"
                  className="rounded-xl border border-destructive bg-[var(--destructive-background)] px-4 py-3 text-sm font-medium text-destructive"
                >
                  {messagesError}
                </p>
              )}

              {messagesLoading ? (
                <p role="status" className="rounded-xl bg-secondary px-4 py-4 text-sm text-muted-foreground">
                  Mesajlar yükleniyor…
                </p>
              ) : messages.length === 0 && streamDraft === null ? (
                <div className="rounded-xl border border-border bg-secondary/50 px-4 py-6 text-sm leading-6 text-muted-foreground">
                  <p className="font-semibold text-foreground">Nasıl yardımcı olabilirim?</p>
                  <p className="mt-1">
                    {isStudent
                      ? "Örnek sorular: \"Yaz stajı kaç iş günü?\", \"Belgeleri nereye vereceğim?\", \"Başvurum ne durumda?\""
                      : "Örnek sorular: \"Yaz stajı kaç iş günü?\", \"Belgeleri nereye vereceğim?\""}
                  </p>
                </div>
              ) : (
                messages.map((message) => {
                  const isUser = message.role === "user";
                  const uncertainty =
                    message.uncertaintyFlag && message.uncertaintyReason !== null
                      ? describeUncertainty(message.uncertaintyReason)
                      : null;
                  const mockLabeled = !isUser && isMockExecution(message.aiExecution);
                  const feedbackAlreadySent = feedbackSentIds.has(message.messageId);

                  return (
                    <article
                      key={message.messageId}
                      aria-label={isUser ? "Sizin sorunuz" : "Asistan yanıtı"}
                      className={`min-w-0 rounded-xl border p-4 ${
                        isUser
                          ? "border-primary bg-primary text-primary-foreground sm:ml-8"
                          : "border-border bg-background text-foreground sm:mr-8"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`text-[13px] font-semibold ${
                            isUser ? "text-accent" : "text-muted-foreground"
                          }`}
                        >
                          {isUser ? "Siz" : "StajZ Asistan"}
                        </span>
                        <span
                          className={`text-[13px] ${isUser ? "text-white/75" : "text-muted-foreground"}`}
                        >
                          {formatChatTimestamp(message.createdAt)}
                        </span>
                      </div>

                      {!isUser && (mockLabeled || uncertainty !== null || message.toolNamesUsed.length > 0) && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {mockLabeled && <ChatBadge tone="warning">Mock yanıt</ChatBadge>}
                          {uncertainty !== null && (
                            <ChatBadge tone={uncertainty.tone}>{uncertainty.badge}</ChatBadge>
                          )}
                          {message.toolNamesUsed.map((toolName) => (
                            <ChatBadge key={toolName} tone="success">
                              {toolName === "getMyApplicationStatus"
                                ? "Başvuru durumu aracı"
                                : toolName === "getMyDocumentChecklist"
                                  ? "Belge kontrol aracı"
                                  : toolName === "getMyDeadlineSummary"
                                    ? "Takvim özeti aracı"
                                    : toolName}
                            </ChatBadge>
                          ))}
                        </div>
                      )}

                      {/* Cevap kesinlikle düz metin olarak basılır; HTML yorumlanmaz. */}
                      <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6">
                        {message.content}
                      </p>

                      {!isUser && uncertainty !== null && (
                        <p className="mt-2 text-[13px] leading-5 text-muted-foreground">{uncertainty.hint}</p>
                      )}

                      {!isUser && <CitationList citations={message.citations} />}

                      {!isUser && (
                        <div className="mt-3 border-t border-border pt-3">
                          {feedbackAlreadySent ? (
                            <p role="status" className="text-[13px] font-medium text-[var(--success)]">
                              Geri bildiriminiz bölüm komisyonunun inceleme kuyruğuna iletildi.
                            </p>
                          ) : feedbackOpenFor === message.messageId ? (
                            <MessageFeedbackForm
                              messageId={message.messageId}
                              csrfToken={context.csrfToken}
                              onSubmitted={(id) => {
                                setFeedbackSentIds((prev) => new Set(prev).add(id));
                                setFeedbackOpenFor(null);
                              }}
                              onCancel={() => setFeedbackOpenFor(null)}
                            />
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="min-h-11"
                              onClick={() => setFeedbackOpenFor(message.messageId)}
                            >
                              Yanıtı bildir
                            </Button>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })
              )}

              {/* Akan yanıt önizlemesi */}
              {streamDraft !== null && (
                <article
                  aria-label="Akan asistan yanıtı"
                  className="min-w-0 rounded-xl border border-border bg-secondary/40 p-4 text-foreground sm:mr-8"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold text-muted-foreground">StajZ Asistan</span>
                    <ChatBadge tone="neutral">Yanıt hazırlanıyor…</ChatBadge>
                    {isMockExecution(streamDraft.aiExecution) && (
                      <ChatBadge tone="warning">Mock yanıt</ChatBadge>
                    )}
                    {streamDraft.uncertaintyReason !== null && (
                      <ChatBadge tone={describeUncertainty(streamDraft.uncertaintyReason).tone}>
                        {describeUncertainty(streamDraft.uncertaintyReason).badge}
                      </ChatBadge>
                    )}
                    {streamDraft.toolStatusEvents.map((toolEv, idx) => {
                      const info = formatToolStatusLabel(toolEv);
                      return (
                        <ChatBadge key={`${toolEv.toolName}-${idx}`} tone={info.tone}>
                          {info.label}
                        </ChatBadge>
                      );
                    })}
                  </div>
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6">
                    {streamDraft.content.length > 0 ? streamDraft.content : "Yanıt akışı bekleniyor…"}
                  </p>
                  <CitationList citations={streamDraft.citations} />
                </article>
              )}
            </div>

            {/* Durduruldu veya hata/AI kapalı uyarıları */}
            {stoppedNotice && (
              <div
                role="status"
                className="mt-4 flex flex-col gap-3 rounded-xl border border-border bg-[var(--warning-background)] px-4 py-3 text-sm text-[var(--warning)] sm:flex-row sm:items-center sm:justify-between"
              >
                <p className="m-0 font-medium">
                  Yanıt akışı durduruldu. Yazdığınız soru korundu; aynı istek anahtarıyla yeniden deneyebilirsiniz.
                </p>
                {retryTarget !== null && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0 bg-background"
                    onClick={() => {
                      void handleRetry();
                    }}
                  >
                    Yeniden dene
                  </Button>
                )}
              </div>
            )}

            {errorDisplay !== null && (
              <div
                role="alert"
                className={`mt-4 flex flex-col gap-3 rounded-xl border px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between ${
                  errorDisplay.kind === "ai_disabled"
                    ? "border-border bg-[var(--warning-background)] text-[var(--warning)]"
                    : "border-destructive bg-[var(--destructive-background)] text-destructive"
                }`}
              >
                <div className="min-w-0">
                  <p className="m-0 font-semibold">{errorDisplay.title}</p>
                  <p className="m-0 mt-1 leading-6">{errorDisplay.message}</p>
                </div>
                {errorDisplay.canRetry && retryTarget !== null && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0 bg-background"
                    onClick={() => {
                      void handleRetry();
                    }}
                  >
                    Yeniden dene
                  </Button>
                )}
              </div>
            )}

            {/* Soru giriş formu */}
            <form
              className="fixed inset-x-0 bottom-0 z-30 space-y-2 border-t border-border bg-background p-3 shadow-lg lg:sticky lg:mt-5 lg:space-y-3 lg:p-0 lg:pb-2 lg:pt-4"
              onSubmit={(event) => {
                void handleSubmit(event);
              }}
            >
              <div className="space-y-1.5">
                <label htmlFor="chat-question-input" className="text-sm font-semibold text-foreground">
                  Sorunuz
                </label>
                <textarea
                  id="chat-question-input"
                  rows={3}
                  value={question}
                  maxLength={2000}
                  disabled={streaming}
                  onChange={(event) => {
                    setQuestion(event.target.value);
                    setStoppedNotice(false);
                  }}
                  placeholder="Staj kuralları, belgeler veya takvim hakkında kısa bir soru yazın…"
                  className="min-h-12 w-full rounded-md lg:min-h-24 border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  required
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="hidden text-[13px] text-muted-foreground lg:block">
                  Yanıtlar kaynak gösterilerek sunulur; kesin akademik karar staj komisyonundadır.
                </p>
                <div className="flex flex-wrap gap-2">
                  {streaming ? (
                    <Button type="button" variant="outline" onClick={handleStop}>
                      Durdur
                    </Button>
                  ) : (
                    <Button type="submit" disabled={question.trim().length === 0 || creatingThread}>
                      Gönder
                    </Button>
                  )}
                </div>
              </div>
            </form>
          </Card>
        </section>
      </div>
    </div>
  );
}
