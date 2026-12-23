import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import type {
  DepartmentSummary,
  FaqCorrection,
  FaqCorrectionListResponse,
  FaqCorrectionStatus,
  KnowledgeScopesResponse,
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

export function FaqCorrectionsPage({ context, embedded = false }: { context: PageContext; embedded?: boolean }) {
  const isAdmin = context.user?.roles.includes("admin") === true;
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

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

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
