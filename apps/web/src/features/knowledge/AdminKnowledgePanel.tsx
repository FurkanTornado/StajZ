import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import type {
  AcademicTermSummary,
  AdminKnowledgeDocument,
  AdminKnowledgeDocumentListResponse,
  DepartmentSummary,
  KnowledgeVersionStatus,
} from "@stajz/contracts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@stajz/ui";
import { buildQuery, requestJson } from "./api.js";
import {
  ErrorNotice,
  selectClassName,
  StatusBadge,
  StatusNotice,
  SuccessNotice,
  textareaClassName,
} from "./components.js";
import { docTypeLabel, formatIsoDate, verificationLabel, versionStatusLabel } from "./labels.js";

export function AdminKnowledgePanel({
  csrfToken,
  departments,
  terms,
}: {
  csrfToken: string | null;
  departments: DepartmentSummary[];
  terms: AcademicTermSummary[];
}) {
  const [documents, setDocuments] = useState<AdminKnowledgeDocument[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [isConflict, setIsConflict] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Yeni belge veya mevcut belgeye yeni sürüm formu
  const [targetDocId, setTargetDocId] = useState("");
  const [docType, setDocType] = useState("guideline");
  const [title, setTitle] = useState("");
  const [departmentId, setDepartmentId] = useState(departments[0]?.id ?? "");
  const [termId, setTermId] = useState(terms[0]?.id ?? "");
  const [effectiveFrom, setEffectiveFrom] = useState("2026-09-01");
  const [effectiveTo, setEffectiveTo] = useState("");
  const [sourceRef, setSourceRef] = useState("");
  const [initialStatus, setInitialStatus] = useState<"draft" | "published">("draft");
  const [sectionTitle, setSectionTitle] = useState("Bölüm 1");
  const [sectionText, setSectionText] = useState("");

  useEffect(() => {
    if (departmentId.length === 0 && departments[0] !== undefined) setDepartmentId(departments[0].id);
    if (termId.length === 0 && terms[0] !== undefined) setTermId(terms[0].id);
  }, [departments, terms, departmentId, termId]);

  const loadDocuments = useCallback(async (cursor?: string) => {
    const append = cursor !== undefined;
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError("");
    setIsConflict(false);
    const query = buildQuery({ cursor });
    const result = await requestJson<AdminKnowledgeDocumentListResponse>(`/api/v1/admin/knowledge/documents${query}`, { noStore: true });
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      setLoading(false);
      setLoadingMore(false);
      return;
    }
    setDocuments((prev) => (append ? [...prev, ...result.data.items] : result.data.items));
    setNextCursor(result.data.nextCursor);
    setHasMore(result.data.hasMore);
    setLoading(false);
    setLoadingMore(false);
  }, []);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    setIsConflict(false);
    setFeedback("");

    const body = targetDocId.length > 0
      ? {
          knowledgeDocId: targetDocId,
          effectiveFrom,
          effectiveTo: effectiveTo.trim().length > 0 ? effectiveTo.trim() : null,
          sourceRef,
          status: initialStatus,
          sections: [{ pageOrSectionRef: sectionTitle, contentText: sectionText }],
        }
      : {
          docType,
          title,
          departmentId: departmentId || null,
          termId: termId || null,
          effectiveFrom,
          effectiveTo: effectiveTo.trim().length > 0 ? effectiveTo.trim() : null,
          sourceRef,
          status: initialStatus,
          sections: [{ pageOrSectionRef: sectionTitle, contentText: sectionText }],
        };

    const result = await requestJson("/api/v1/admin/knowledge/documents", {
      method: "POST",
      csrfToken,
      body,
    });
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      return;
    }
    setTitle("");
    setSourceRef("");
    setSectionText("");
    setFeedback(targetDocId.length > 0 ? "Belgeye yeni sürüm eklendi; eski sürümler korundu." : "Yeni bilgi belgesi oluşturuldu.");
    await loadDocuments();
  }

  async function changeVersionStatus(docId: string, versionId: string, nextStatus: KnowledgeVersionStatus, expectedRevision: number) {
    setSubmitting(true);
    setError("");
    setIsConflict(false);
    setFeedback("");
    const result = await requestJson(`/api/v1/admin/knowledge/documents/${encodeURIComponent(docId)}/versions/${encodeURIComponent(versionId)}`, {
      method: "PATCH",
      csrfToken,
      body: {
        status: nextStatus,
        expectedVersion: expectedRevision,
      },
    });
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      return;
    }
    setFeedback(nextStatus === "published" ? "Belge sürümü yayımlandı." : "Belge sürümü arşivlendi.");
    await loadDocuments();
  }

  return (
    <div className="space-y-6">
      {error && <ErrorNotice message={error} isConflict={isConflict} onReload={() => { void loadDocuments(); }} />}
      {feedback && <SuccessNotice message={feedback} />}

      <Card className="p-5">
        <CardHeader>
          <CardTitle className="text-lg">Yeni belge veya yeni sürüm ekle</CardTitle>
          <CardDescription>Yeni sürüm eklendiğinde önceki sürümler silinmez. İçerikler düz metin olarak kaydedilir.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={(event) => { void handleCreate(event); }}>
            <div className="space-y-1.5">
              <label htmlFor="adm-kb-target" className="text-sm font-semibold">Hedef belge</label>
              <select id="adm-kb-target" value={targetDocId} onChange={(e) => setTargetDocId(e.target.value)} className={selectClassName}>
                <option value="">Yeni belge oluştur</option>
                {documents.map((doc) => (
                  <option key={doc.id} value={doc.id}>{doc.title} (yeni sürüm ekle)</option>
                ))}
              </select>
            </div>

            {targetDocId.length === 0 && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="adm-kb-title" className="text-sm font-semibold">Belge başlığı</label>
                  <Input id="adm-kb-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Örn. Kurgusal Staj Başvuru Kılavuzu" required />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-kb-type" className="text-sm font-semibold">Belge türü</label>
                  <select id="adm-kb-type" value={docType} onChange={(e) => setDocType(e.target.value)} className={selectClassName}>
                    <option value="guideline">Yönerge</option>
                    <option value="form">Form rehberi</option>
                    <option value="announcement">Duyuru</option>
                    <option value="faq">Sık sorulan</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-kb-dept" className="text-sm font-semibold">Bölüm</label>
                  <select id="adm-kb-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} className={selectClassName}>
                    <option value="">Tüm bölümler</option>
                    {departments.map((department) => (
                      <option key={department.id} value={department.id}>{department.name}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-kb-term" className="text-sm font-semibold">Dönem</label>
                  <select id="adm-kb-term" value={termId} onChange={(e) => setTermId(e.target.value)} className={selectClassName}>
                    <option value="">Tüm dönemler</option>
                    {terms.map((term) => (
                      <option key={term.id} value={term.id}>{term.name}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <label htmlFor="adm-kb-from" className="text-sm font-semibold">Yürürlük başlangıcı</label>
                <Input id="adm-kb-from" type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="adm-kb-to" className="text-sm font-semibold">Yürürlük bitişi (isteğe bağlı)</label>
                <Input id="adm-kb-to" type="date" value={effectiveTo} onChange={(e) => setEffectiveTo(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="adm-kb-status" className="text-sm font-semibold">İlk durum</label>
                <select id="adm-kb-status" value={initialStatus} onChange={(e) => setInitialStatus(e.target.value as "draft" | "published")} className={selectClassName}>
                  <option value="draft">Taslak</option>
                  <option value="published">Yayımda</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="adm-kb-source" className="text-sm font-semibold">Kaynak bilgisi</label>
                <Input id="adm-kb-source" value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} placeholder="Örn. Kurgusal yönerge taslağı" required />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="adm-kb-sec-title" className="text-sm font-semibold">Bölüm başlığı</label>
                <Input id="adm-kb-sec-title" value={sectionTitle} onChange={(e) => setSectionTitle(e.target.value)} required />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="adm-kb-sec-text" className="text-sm font-semibold">Bölüm içeriği</label>
              <textarea id="adm-kb-sec-text" value={sectionText} onChange={(e) => setSectionText(e.target.value)} className={textareaClassName} placeholder="Belge metnini buraya yazın." required />
            </div>

            <div>
              <Button type="submit" disabled={submitting}>{submitting ? "Kaydediliyor…" : "Kaydet"}</Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {loading ? (
        <StatusNotice message="Bilgi içerikleri yükleniyor…" />
      ) : documents.length === 0 ? (
        <StatusNotice message="Henüz bilgi belgesi eklenmemiş." />
      ) : (
        <div className="space-y-4">
          {documents.map((doc) => (
            <Card key={doc.id} className="p-5">
              <CardHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge>{docTypeLabel(doc.docType)}</StatusBadge>
                </div>
                <CardTitle className="mt-2 break-words text-lg">{doc.title}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {doc.versions.map((version) => (
                  <div key={version.versionId} className="flex flex-col gap-3 rounded-lg border border-border bg-secondary p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold">Sürüm {version.version}</span>
                        <StatusBadge tone={version.status === "published" ? "success" : version.status === "draft" ? "warning" : "neutral"}>
                          {versionStatusLabel(version.status)}
                        </StatusBadge>
                        <StatusBadge tone={version.isInstitutionVerified ? "success" : "warning"}>
                          {verificationLabel(version.isInstitutionVerified)}
                        </StatusBadge>
                      </div>
                      <p className="text-sm text-muted-foreground break-words">
                        Kaynak: {version.sourceRef} · Yürürlük: {formatIsoDate(version.effectiveFrom)}
                        {version.effectiveTo ? ` – ${formatIsoDate(version.effectiveTo)}` : " itibarıyla"} · {version.sectionCount} bölüm
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2 shrink-0">
                      {version.status === "draft" && (
                        <Button
                          size="sm"
                          disabled={submitting}
                          onClick={() => { void changeVersionStatus(doc.id, version.versionId, "published", version.revision); }}
                        >
                          Yayımla
                        </Button>
                      )}
                      {version.status === "published" && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={submitting}
                          onClick={() => { void changeVersionStatus(doc.id, version.versionId, "archived", version.revision); }}
                        >
                          Arşivle
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          ))}

          {hasMore && nextCursor !== null && (
            <div>
              <Button variant="outline" disabled={loadingMore} onClick={() => { void loadDocuments(nextCursor); }}>
                {loadingMore ? "Yükleniyor…" : "Daha fazla göster"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
