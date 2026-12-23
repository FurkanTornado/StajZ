import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import type {
  ChatFeedbackQueueItem,
  ChatFeedbackQueueListResponse,
  ChatFeedbackQueueStatus,
  ChatFeedbackReason,
  DepartmentSummary,
  FaqCorrection,
  FaqCorrectionListResponse,
  FaqCorrectionStatus,
  KnowledgeScopesResponse,
  ResolveChatFeedbackQueueResponse,
} from "@stajz/contracts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@stajz/ui";
import type { PageContext } from "../../routing.js";
import { buildQuery, requestJson } from "./api.js";
import {
  ErrorNotice,
  PageBanner,
  selectClassName,
  StatusBadge,
  StatusNotice,
  SuccessNotice,
  textareaClassName,
} from "./components.js";
import { formatDateTime, versionStatusLabel } from "./labels.js";

function feedbackReasonLabel(reason: ChatFeedbackReason): string {
  if (reason === "wrong") return "Yanlış bilgi";
  if (reason === "missing_source") return "Kaynak eksik";
  return "Cevapsız kaldı";
}

export function FaqCorrectionsPage({ context, embedded = false }: { context: PageContext; embedded?: boolean }) {
  const isAdmin = context.user?.roles.includes("admin") === true;
  const isCommissionOnly = context.user?.roles.includes("commission") === true && !isAdmin;
  const assignedDepts = context.user?.assignedDepartmentIds ?? [];

  const [departments, setDepartments] = useState<DepartmentSummary[]>([]);
  const [statusFilter, setStatusFilter] = useState<"" | FaqCorrectionStatus>("");
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [items, setItems] = useState<FaqCorrection[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [isConflict, setIsConflict] = useState(false);
  const [feedback, setFeedback] = useState("");

  // Yeni kayıt formu
  const [formDept, setFormDept] = useState(assignedDepts[0] ?? "");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [piiScrubbed, setPiiScrubbed] = useState(false);
  const [publishNow, setPublishNow] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Düzenleme durumu
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editAnswer, setEditAnswer] = useState("");
  const [editPii, setEditPii] = useState(false);
  const [editStatus, setEditStatus] = useState<FaqCorrectionStatus>("draft");
  const [editVersion, setEditVersion] = useState(1);

  // Komisyon olumsuz geri bildirim kuyruğu (yönetici sohbet içeriğine erişemez)
  const [queueStatusFilter, setQueueStatusFilter] = useState<ChatFeedbackQueueStatus>("open");
  const [queueItems, setQueueItems] = useState<ChatFeedbackQueueItem[]>([]);
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueError, setQueueError] = useState("");
  const [resolvingFeedbackId, setResolvingFeedbackId] = useState<string | null>(null);
  const [resolveQuestion, setResolveQuestion] = useState("");
  const [resolveAnswer, setResolveAnswer] = useState("");
  const [resolvePii, setResolvePii] = useState(false);
  const [resolvePublish, setResolvePublish] = useState(false);
  const [resolvingSubmit, setResolvingSubmit] = useState(false);

  useEffect(() => {
    let active = true;
    void requestJson<KnowledgeScopesResponse>("/api/v1/knowledge/scopes").then((result) => {
      if (!active || !result.ok) return;
      const available = isAdmin
        ? result.data.departments
        : result.data.departments.filter((dept) => assignedDepts.includes(dept.id));
      setDepartments(available);
      if (available[0] !== undefined) {
        setFormDept((current) => (current.length > 0 ? current : available[0]!.id));
      }
    });
    return () => { active = false; };
  }, [isAdmin, assignedDepts.join(",")]);

  const loadItems = useCallback(async (cursor?: string) => {
    const append = cursor !== undefined;
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError("");
    setIsConflict(false);
    const query = buildQuery({
      status: statusFilter || undefined,
      departmentId: departmentFilter || undefined,
      cursor,
    });
    const result = await requestJson<FaqCorrectionListResponse>(`/api/v1/knowledge/faq-corrections${query}`, { noStore: true });
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      setLoading(false);
      setLoadingMore(false);
      return;
    }
    setItems((prev) => (append ? [...prev, ...result.data.items] : result.data.items));
    setNextCursor(result.data.nextCursor);
    setHasMore(result.data.hasMore);
    setLoading(false);
    setLoadingMore(false);
  }, [statusFilter, departmentFilter]);

  const loadQueue = useCallback(async () => {
    if (!isCommissionOnly) return;
    setQueueLoading(true);
    setQueueError("");
    const query = buildQuery({
      status: queueStatusFilter,
      departmentId: departmentFilter || undefined,
    });
    const result = await requestJson<ChatFeedbackQueueListResponse>(
      `/api/v1/knowledge/faq-corrections/feedback-queue${query}`,
      { noStore: true },
    );
    if (!result.ok) {
      setQueueError(result.message);
      setQueueLoading(false);
      return;
    }
    setQueueItems(result.data.items);
    setQueueLoading(false);
  }, [isCommissionOnly, queueStatusFilter, departmentFilter]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  function startResolveFeedback(item: ChatFeedbackQueueItem) {
    setResolvingFeedbackId(item.feedbackId);
    setResolveQuestion("");
    setResolveAnswer("");
    setResolvePii(false);
    setResolvePublish(false);
    setQueueError("");
    setFeedback("");
  }

  async function handleResolveFeedback(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (resolvingFeedbackId === null) return;
    setResolvingSubmit(true);
    setQueueError("");
    setFeedback("");
    const result = await requestJson<ResolveChatFeedbackQueueResponse>(
      `/api/v1/knowledge/faq-corrections/feedback-queue/${encodeURIComponent(resolvingFeedbackId)}/resolve`,
      {
        method: "POST",
        csrfToken: context.csrfToken,
        body: {
          questionNormalized: resolveQuestion,
          correctedAnswer: resolveAnswer,
          piiScrubbed: resolvePii,
          publish: resolvePublish,
        },
      },
    );
    setResolvingSubmit(false);
    if (!result.ok) {
      setQueueError(result.message);
      return;
    }
    setResolvingFeedbackId(null);
    setResolveQuestion("");
    setResolveAnswer("");
    setResolvePii(false);
    setResolvePublish(false);
    setFeedback(
      result.data.status === "published"
        ? "Geri bildirim kuyruğu kapatıldı ve düzeltme yayımlandı."
        : "Geri bildirim kuyruğu kapatıldı ve düzeltme taslak olarak kaydedildi.",
    );
    await Promise.all([loadQueue(), loadItems()]);
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (formDept.length === 0) return;
    setSubmitting(true);
    setError("");
    setIsConflict(false);
    setFeedback("");
    const result = await requestJson<FaqCorrection>("/api/v1/knowledge/faq-corrections", {
      method: "POST",
      csrfToken: context.csrfToken,
      body: {
        departmentId: formDept,
        questionNormalized: question,
        correctedAnswer: answer,
        piiScrubbed,
        publish: publishNow,
      },
    });
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      return;
    }
    setQuestion("");
    setAnswer("");
    setPiiScrubbed(false);
    setPublishNow(false);
    setFeedback(publishNow ? "Cevap düzeltmesi yayımlandı." : "Taslak cevap düzeltmesi kaydedildi.");
    await loadItems();
  }

  function startEdit(item: FaqCorrection) {
    setEditingId(item.id);
    setEditAnswer(item.correctedAnswer);
    setEditPii(item.piiScrubbed);
    setEditStatus(item.status);
    setEditVersion(item.version);
    setError("");
    setIsConflict(false);
    setFeedback("");
  }

  async function handleSaveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editingId === null) return;
    setSubmitting(true);
    setError("");
    setIsConflict(false);
    setFeedback("");
    const result = await requestJson<FaqCorrection>(`/api/v1/knowledge/faq-corrections/${encodeURIComponent(editingId)}`, {
      method: "PATCH",
      csrfToken: context.csrfToken,
      body: {
        correctedAnswer: editAnswer,
        piiScrubbed: editPii,
        status: editStatus,
        expectedVersion: editVersion,
      },
    });
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      return;
    }
    setEditingId(null);
    setFeedback("Cevap düzeltmesi güncellendi.");
    await loadItems();
  }

  const departmentName = (id: string) => departments.find((item) => item.id === id)?.name ?? "Bölüm";

  return (
    <div className="space-y-6">
      {!embedded && (
        <PageBanner
          eyebrow="Bilgi tabanı"
          title="Cevap düzeltme"
          description="Sık sorulan sorulara verilen yanıtları gözden geçirin. Kişisel bilgi temizliği onaylanmadan yanıt yayımlanmaz."
        />
      )}

      {error && <ErrorNotice message={error} isConflict={isConflict} onReload={() => { setEditingId(null); void loadItems(); }} />}
      {feedback && <SuccessNotice message={feedback} />}

      {isCommissionOnly && (
        <Card className="p-5" aria-labelledby="feedback-queue-heading">
          <CardHeader>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle id="feedback-queue-heading" className="text-lg">Olumsuz geri bildirim kuyruğu</CardTitle>
                <CardDescription>
                  Sohbet yanıtlarına gelen olumsuz bildirimler yalnızca ilgili bölüm komisyonuna görünür. Öğrenci kimliği gösterilmez, otomatik yayımlanmaz.
                </CardDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={queueStatusFilter === "open" ? "default" : "outline"}
                  onClick={() => {
                    setResolvingFeedbackId(null);
                    setQueueStatusFilter("open");
                  }}
                >
                  Açık bildirimler
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={queueStatusFilter === "resolved" ? "default" : "outline"}
                  onClick={() => {
                    setResolvingFeedbackId(null);
                    setQueueStatusFilter("resolved");
                  }}
                >
                  Kapatılanlar
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <p
              role="note"
              className="rounded-lg border border-border bg-[var(--warning-background)] px-3.5 py-2.5 text-[13px] font-medium leading-5 text-[var(--warning)]"
            >
              Uyarı: Geri bildirim metinleri kişisel veri içerebilir ve otomatik yayımlanmaz. Düzeltmeyi kendiniz yazın ve kişisel veri içermediğini onaylayın.
            </p>
            {queueError && <ErrorNotice message={queueError} />}
            {queueLoading ? (
              <StatusNotice message="Geri bildirim kuyruğu yükleniyor…" />
            ) : queueItems.length === 0 ? (
              <StatusNotice
                message={
                  queueStatusFilter === "open"
                    ? "Bölümünüzde açık olumsuz geri bildirim bulunmuyor."
                    : "Bölümünüzde kapatılmış geri bildirim kaydı bulunmuyor."
                }
              />
            ) : (
              <div className="space-y-4">
                {queueItems.map((item) => (
                  <div
                    key={item.feedbackId}
                    className="space-y-3 rounded-xl border border-border bg-secondary/40 p-4"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone={item.queueStatus === "open" ? "warning" : "success"}>
                        {item.queueStatus === "open" ? "Açık" : "Kapatıldı"}
                      </StatusBadge>
                      <StatusBadge tone="danger">{feedbackReasonLabel(item.reason)}</StatusBadge>
                      <StatusBadge tone="warning">Kişisel veri içerebilir</StatusBadge>
                      <StatusBadge>{departmentName(item.departmentId)}</StatusBadge>
                      <span className="text-[13px] text-muted-foreground">{formatDateTime(item.createdAt)}</span>
                    </div>

                    {item.redactedForPersonalTool ? (
                      <p className="rounded-lg border border-border bg-background px-3 py-2.5 text-sm text-muted-foreground">
                        Bu turda kişisel araç kullanıldığı için soru ve cevap metni gizlendi.
                      </p>
                    ) : (
                      <div className="space-y-2 rounded-lg border border-border bg-background p-3 text-sm">
                        {item.questionText !== null && (
                          <div>
                            <p className="text-[13px] font-semibold text-muted-foreground">Bildirilen soru</p>
                            <p className="whitespace-pre-wrap break-words text-foreground">{item.questionText}</p>
                          </div>
                        )}
                        {item.answerText !== null && (
                          <div>
                            <p className="text-[13px] font-semibold text-muted-foreground">Bildirilen yanıt</p>
                            <p className="whitespace-pre-wrap break-words text-foreground">{item.answerText}</p>
                          </div>
                        )}
                        {item.note !== null && (
                          <div>
                            <p className="text-[13px] font-semibold text-muted-foreground">Kullanıcı notu</p>
                            <p className="whitespace-pre-wrap break-words text-foreground">{item.note}</p>
                          </div>
                        )}
                      </div>
                    )}

                    {item.queueStatus === "open" && resolvingFeedbackId === item.feedbackId ? (
                      <form
                        className="space-y-3 rounded-lg border border-border bg-background p-4"
                        onSubmit={(event) => {
                          void handleResolveFeedback(event);
                        }}
                      >
                        <div className="space-y-1.5">
                          <label htmlFor={`resolve-q-${item.feedbackId}`} className="text-sm font-semibold">
                            Standart soru (kişisel veri olmadan)
                          </label>
                          <Input
                            id={`resolve-q-${item.feedbackId}`}
                            value={resolveQuestion}
                            onChange={(e) => setResolveQuestion(e.target.value)}
                            placeholder="Örn. Zorunlu yaz stajı kaç iş günüdür?"
                            required
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor={`resolve-a-${item.feedbackId}`} className="text-sm font-semibold">
                            Komisyonun düzeltilmiş yanıtı
                          </label>
                          <textarea
                            id={`resolve-a-${item.feedbackId}`}
                            value={resolveAnswer}
                            onChange={(e) => {
                              setResolveAnswer(e.target.value);
                              setResolvePii(false);
                            }}
                            className={textareaClassName}
                            placeholder="Kişisel bilgi içermeyen, kaynağa dayalı kısa yanıt yazın."
                            required
                          />
                        </div>
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-6">
                          <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium">
                            <input
                              type="checkbox"
                              className="size-4"
                              checked={resolvePii}
                              onChange={(e) => setResolvePii(e.target.checked)}
                            />
                            Kişisel bilgi içermediğini onaylıyorum
                          </label>
                          <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium">
                            <input
                              type="checkbox"
                              className="size-4"
                              checked={resolvePublish}
                              onChange={(e) => setResolvePublish(e.target.checked)}
                            />
                            Kaydederken yayımla
                          </label>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button type="submit" disabled={resolvingSubmit}>
                            {resolvingSubmit ? "Kaydediliyor…" : "Düzeltmeyi kaydet ve kuyruğu kapat"}
                          </Button>
                          <Button type="button" variant="outline" onClick={() => setResolvingFeedbackId(null)}>
                            Vazgeç
                          </Button>
                        </div>
                      </form>
                    ) : item.queueStatus === "open" ? (
                      <div>
                        <Button type="button" variant="outline" size="sm" onClick={() => startResolveFeedback(item)}>
                          Düzeltme yaz
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card className="p-5">
        <CardHeader>
          <CardTitle className="text-lg">Yeni cevap düzeltmesi ekle</CardTitle>
          <CardDescription>Kişisel ad, numara veya iletişim bilgisi içermeyen genel bir soru ve yanıt yazın.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={(event) => { void handleCreate(event); }}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="faq-new-dept" className="text-sm font-semibold">Bölüm</label>
                <select id="faq-new-dept" value={formDept} onChange={(e) => setFormDept(e.target.value)} className={selectClassName} required>
                  {departments.map((department) => (
                    <option key={department.id} value={department.id}>{department.name}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="faq-new-q" className="text-sm font-semibold">Soru</label>
                <Input id="faq-new-q" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Örn. Zorunlu yaz stajı kaç iş günüdür?" required />
              </div>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="faq-new-a" className="text-sm font-semibold">Düzeltilmiş yanıt</label>
              <textarea
                id="faq-new-a"
                value={answer}
                onChange={(e) => {
                  setAnswer(e.target.value);
                  setPiiScrubbed(false);
                }}
                className={textareaClassName}
                placeholder="Kısa ve kaynağa dayalı yanıt yazın."
                required
              />
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-6">
              <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium">
                <input type="checkbox" className="size-4" checked={piiScrubbed} onChange={(e) => setPiiScrubbed(e.target.checked)} />
                Kişisel bilgiler metinden çıkarıldı
              </label>
              <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium">
                <input type="checkbox" className="size-4" checked={publishNow} onChange={(e) => setPublishNow(e.target.checked)} />
                Kaydederken yayımla
              </label>
            </div>
            <div>
              <Button type="submit" disabled={submitting || formDept.length === 0}>
                {submitting ? "Kaydediliyor…" : "Düzeltmeyi kaydet"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card className="p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="faq-filter-status" className="text-sm font-semibold">Durum filtresi</label>
            <select id="faq-filter-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as "" | FaqCorrectionStatus)} className={selectClassName}>
              <option value="">Tümü</option>
              <option value="draft">Taslak</option>
              <option value="published">Yayımda</option>
              <option value="archived">Arşiv</option>
            </select>
          </div>
          {departments.length > 1 && (
            <div className="space-y-1.5">
              <label htmlFor="faq-filter-dept" className="text-sm font-semibold">Bölüm filtresi</label>
              <select id="faq-filter-dept" value={departmentFilter} onChange={(e) => setDepartmentFilter(e.target.value)} className={selectClassName}>
                <option value="">Atanan tüm bölümler</option>
                {departments.map((department) => (
                  <option key={department.id} value={department.id}>{department.name}</option>
                ))}
              </select>
            </div>
          )}
        </div>
      </Card>

      {loading ? (
        <StatusNotice message="Cevap düzeltmeleri yükleniyor…" />
      ) : items.length === 0 ? (
        <StatusNotice message="Bu ölçütlere uygun cevap düzeltmesi bulunmuyor." />
      ) : (
        <div className="space-y-4">
          {items.map((item) => (
            <Card key={item.id} className="p-5">
              <CardHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone={item.status === "published" ? "success" : item.status === "draft" ? "warning" : "neutral"}>
                    {versionStatusLabel(item.status)}
                  </StatusBadge>
                  <StatusBadge tone={item.piiScrubbed ? "success" : "warning"}>
                    {item.piiScrubbed ? "Kişisel bilgi temizlendi" : "Temizlik onayı bekliyor"}
                  </StatusBadge>
                  <StatusBadge>{departmentName(item.departmentId)}</StatusBadge>
                </div>
                <CardTitle className="mt-2 break-words text-lg">{item.questionNormalized}</CardTitle>
                <CardDescription>Son güncelleme: {formatDateTime(item.updatedAt)}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {editingId === item.id ? (
                  <form className="space-y-4" onSubmit={(event) => { void handleSaveEdit(event); }}>
                    <div className="space-y-1.5">
                      <label htmlFor={`edit-ans-${item.id}`} className="text-sm font-semibold">Düzeltilmiş yanıt</label>
                      <textarea
                        id={`edit-ans-${item.id}`}
                        value={editAnswer}
                        onChange={(e) => {
                          setEditAnswer(e.target.value);
                          setEditPii(false);
                        }}
                        className={textareaClassName}
                        required
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <label htmlFor={`edit-status-${item.id}`} className="text-sm font-semibold">Durum</label>
                        <select id={`edit-status-${item.id}`} value={editStatus} onChange={(e) => setEditStatus(e.target.value as FaqCorrectionStatus)} className={selectClassName}>
                          <option value="draft">Taslak</option>
                          <option value="published">Yayımda</option>
                          <option value="archived">Arşiv</option>
                        </select>
                      </div>
                      <div className="flex items-end">
                        <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium">
                          <input type="checkbox" className="size-4" checked={editPii} onChange={(e) => setEditPii(e.target.checked)} />
                          Kişisel bilgiler metinden çıkarıldı
                        </label>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button type="submit" disabled={submitting}>{submitting ? "Kaydediliyor…" : "Değişiklikleri kaydet"}</Button>
                      <Button variant="outline" onClick={() => setEditingId(null)}>Vazgeç</Button>
                    </div>
                  </form>
                ) : (
                  <>
                    <p className="whitespace-pre-wrap break-words text-sm leading-6 text-foreground">{item.correctedAnswer}</p>
                    <div>
                      <Button variant="outline" size="sm" onClick={() => startEdit(item)}>Düzenle</Button>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          ))}

          {hasMore && nextCursor !== null && (
            <div>
              <Button variant="outline" disabled={loadingMore} onClick={() => { void loadItems(nextCursor); }}>
                {loadingMore ? "Yükleniyor…" : "Daha fazla göster"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
