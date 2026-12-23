import { useCallback, useEffect, useState } from "react";
import type {
  AcademicTermSummary,
  DepartmentSummary,
  KnowledgeDocumentListResponse,
  KnowledgeScopesResponse,
} from "@stajz/contracts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@stajz/ui";
import type { PageContext } from "../../routing.js";
import { buildQuery, requestJson } from "./api.js";
import { ErrorNotice, PageBanner, selectClassName, StatusBadge, StatusNotice } from "./components.js";
import { docTypeLabel, formatIsoDate, verificationLabel } from "./labels.js";

export function PublicKnowledgePage({ context }: { context: PageContext }) {
  const [departments, setDepartments] = useState<DepartmentSummary[]>([]);
  const [terms, setTerms] = useState<AcademicTermSummary[]>([]);
  const [departmentId, setDepartmentId] = useState("");
  const [termId, setTermId] = useState("");
  const [docType, setDocType] = useState("");
  const [items, setItems] = useState<KnowledgeDocumentListResponse["items"]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void requestJson<KnowledgeScopesResponse>("/api/v1/knowledge/scopes").then((result) => {
      if (!active || !result.ok) return;
      setDepartments(result.data.departments);
      setTerms(result.data.terms);
    });
    return () => { active = false; };
  }, []);

  const loadDocuments = useCallback(async (cursor?: string) => {
    const append = cursor !== undefined;
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError("");
    const query = buildQuery({
      departmentId: departmentId || undefined,
      termId: termId || undefined,
      docType: docType || undefined,
      cursor,
    });
    const result = await requestJson<KnowledgeDocumentListResponse>(`/api/v1/knowledge/documents${query}`);
    if (!result.ok) {
      setError(result.message);
      setLoading(false);
      setLoadingMore(false);
      return;
    }
    setItems((prev) => (append ? [...prev, ...result.data.items] : result.data.items));
    setNextCursor(result.data.nextCursor);
    setHasMore(result.data.hasMore);
    setLoading(false);
    setLoadingMore(false);
  }, [departmentId, termId, docType]);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  const departmentName = (id: string | null) =>
    id === null ? "Tüm bölümler" : departments.find((item) => item.id === id)?.name ?? "Bölüm";

  return (
    <div className="space-y-6">
      <PageBanner
        eyebrow="Herkese açık kaynaklar"
        title="Bilgi merkezi"
        description="Yalnızca yürürlükteki yönerge, form rehberi ve duyurular gösterilir. Taslak ve süresi dolmuş içerikler güncel sayılmaz."
        action={
          <Button variant="accent" onClick={() => context.navigate("/takvim")}>
            Akademik takvimi gör
          </Button>
        }
      />

      <Card className="p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <label htmlFor="kb-dept" className="text-sm font-semibold">Bölüm</label>
            <select id="kb-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} className={selectClassName}>
              <option value="">Tüm bölümler</option>
              {departments.map((department) => (
                <option key={department.id} value={department.id}>{department.name}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="kb-term" className="text-sm font-semibold">Dönem</label>
            <select id="kb-term" value={termId} onChange={(e) => setTermId(e.target.value)} className={selectClassName}>
              <option value="">Tüm dönemler</option>
              {terms.map((term) => (
                <option key={term.id} value={term.id}>{term.name}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="kb-type" className="text-sm font-semibold">Belge türü</label>
            <select id="kb-type" value={docType} onChange={(e) => setDocType(e.target.value)} className={selectClassName}>
              <option value="">Tüm türler</option>
              <option value="guideline">Yönerge</option>
              <option value="form">Form rehberi</option>
              <option value="announcement">Duyuru</option>
              <option value="faq">Sık sorulan</option>
            </select>
          </div>
        </div>
      </Card>

      {error && <ErrorNotice message={error} />}

      {loading ? (
        <StatusNotice message="Belgeler yükleniyor…" />
      ) : items.length === 0 ? (
        <StatusNotice message="Seçilen filtrelere uygun yürürlükte belge bulunamadı." />
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {items.map((item) => (
              <Card key={item.id} className="flex flex-col justify-between p-5">
                <CardHeader>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge>{docTypeLabel(item.docType)}</StatusBadge>
                    <StatusBadge tone={item.currentVersion.isInstitutionVerified ? "success" : "warning"}>
                      {verificationLabel(item.currentVersion.isInstitutionVerified)}
                    </StatusBadge>
                  </div>
                  <CardTitle className="mt-2 break-words text-xl">{item.title}</CardTitle>
                  <CardDescription>
                    {departmentName(item.departmentId)} · Sürüm {item.currentVersion.version}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="text-[13px] text-muted-foreground">Kaynak</dt>
                      <dd className="m-0 font-medium break-words">{item.currentVersion.sourceRef}</dd>
                    </div>
                    <div>
                      <dt className="text-[13px] text-muted-foreground">Yürürlük</dt>
                      <dd className="m-0 font-medium">
                        {formatIsoDate(item.currentVersion.effectiveFrom)}
                        {item.currentVersion.effectiveTo ? ` – ${formatIsoDate(item.currentVersion.effectiveTo)}` : " itibarıyla"}
                      </dd>
                    </div>
                  </dl>
                  <div>
                    <a
                      href={`/bilgi-merkezi/${item.id}`}
                      onClick={(event) => {
                        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        context.navigate(`/bilgi-merkezi/${item.id}`);
                      }}
                      className="inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground! no-underline hover:bg-primary/90"
                    >
                      Belgeyi incele
                    </a>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>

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
