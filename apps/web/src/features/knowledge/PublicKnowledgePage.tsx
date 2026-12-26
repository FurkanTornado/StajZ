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
import { internshipPageUrl, officialDocuments } from "./officialDocuments.js";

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
  const [openPdf, setOpenPdf] = useState<(typeof officialDocuments)[number] | null>(null);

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

      <section aria-labelledby="official-documents-title" className="space-y-4">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 id="official-documents-title" className="text-xl font-semibold">Resmî staj belgeleri</h2>
            <p className="text-sm text-muted-foreground">Balıkesir Üniversitesi Bilgisayar Mühendisliği · Belgeler üniversitenin sitesinden açılır.</p>
          </div>
          <a href={internshipPageUrl} target="_blank" rel="noopener noreferrer" className="min-h-11 inline-flex items-center text-sm font-semibold underline">Bölümün staj sayfası <span className="sr-only">(yeni sekmede açılır)</span></a>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {officialDocuments.filter((doc) => doc.featured).map((doc) => (
            <Card key={doc.title} className="p-5">
              <h3 className="text-lg font-semibold">{doc.title}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{doc.kind}</p>
              <div className="mt-4 flex flex-wrap gap-3">
                <button type="button" className="min-h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground" onClick={() => setOpenPdf(openPdf?.title === doc.title ? null : doc)}>
                  <span className="md:hidden">Belgeyi aç</span><span className="hidden md:inline">Burada oku</span>
                </button>
                <a href={doc.url} target="_blank" rel="noopener noreferrer" className="min-h-11 inline-flex items-center text-sm font-semibold underline">Yeni sekmede aç <span className="sr-only">(yeni sekmede açılır)</span></a>
              </div>
            </Card>
          ))}
        </div>
        {openPdf && <div className="hidden space-y-3 md:block">
          <div className="flex items-center justify-between gap-3"><h3 className="font-semibold">{openPdf.title}</h3><Button variant="outline" onClick={() => setOpenPdf(null)}>Kapat</Button></div>
          <iframe title={`${openPdf.title} görüntüleyici`} src={openPdf.url} className="h-[min(75vh,900px)] w-full rounded-xl border border-border" />
          <a href={openPdf.url} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold underline">Açılmazsa yeni sekmede aç <span className="sr-only">(yeni sekmede açılır)</span></a>
        </div>}
        {(["Başvuru", "Ücretli staj", "Staj sonrası"] as const).map((group) => (
          <section key={group} aria-labelledby={`official-${group}`} className="space-y-2">
            <h3 id={`official-${group}`} className="text-lg font-semibold">{group}</h3>
            <div className="divide-y divide-border rounded-xl border border-border bg-background px-4">
              {officialDocuments.filter((doc) => doc.group === group).map((doc) => {
                const form = doc.url === "https://kalite.balikesir.edu.tr/formlar";
                return <div key={doc.title} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div><p className="font-medium">{doc.title}</p><p className="text-sm text-muted-foreground">{doc.kind}{doc.formCode ? ` · ${doc.formCode}` : ""}</p></div>
                  <a href={doc.url} target="_blank" rel="noopener noreferrer" className="min-h-11 inline-flex items-center text-sm font-semibold underline">{form ? "Form sayfasını aç" : doc.format === "PDF" ? "Aç" : "İndir"}<span className="sr-only"> (yeni sekmede açılır)</span></a>
                </div>;
              })}
            </div>
          </section>
        ))}
      </section>

      <h2 className="text-xl font-semibold">Duyurular ve diğer içerikler</h2>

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
