import { useEffect, useState } from "react";
import type { KnowledgeDocumentDetailResponse } from "@stajz/contracts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@stajz/ui";
import type { PageContext } from "../../routing.js";
import { requestJson } from "./api.js";
import { ErrorNotice, PageBanner, StatusBadge, StatusNotice } from "./components.js";
import { docTypeLabel, formatIsoDate, verificationLabel } from "./labels.js";

export function KnowledgeDetailPage({ context }: { context: PageContext }) {
  const knowledgeDocId = context.params.knowledgeDocId ?? "";
  const [doc, setDoc] = useState<KnowledgeDocumentDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    setMissing(false);
    void requestJson<KnowledgeDocumentDetailResponse>(`/api/v1/knowledge/documents/${encodeURIComponent(knowledgeDocId)}`).then((result) => {
      if (!active) return;
      if (!result.ok) {
        if (result.isNotFound) setMissing(true);
        else setError(result.message);
        setLoading(false);
        return;
      }
      setDoc(result.data);
      setLoading(false);
    });
    return () => { active = false; };
  }, [knowledgeDocId]);

  if (loading) {
    return <StatusNotice message="Belge ayrıntıları yükleniyor…" />;
  }

  if (missing) {
    return (
      <div className="space-y-4">
        <StatusNotice message="Bu belge bulunamadı veya henüz yayımlanmadı." />
        <Button variant="outline" onClick={() => context.navigate("/bilgi-merkezi")}>Bilgi merkezine dön</Button>
      </div>
    );
  }

  if (error || doc === null) {
    return (
      <div className="space-y-4">
        <ErrorNotice message={error || "Belge açılamadı."} />
        <Button variant="outline" onClick={() => context.navigate("/bilgi-merkezi")}>Bilgi merkezine dön</Button>
      </div>
    );
  }

  const archivedVersions = doc.versions.filter((version) => !version.isEffectiveNow);

  return (
    <div className="space-y-6">
      <div>
        <Button variant="outline" size="sm" onClick={() => context.navigate("/bilgi-merkezi")}>
          Bilgi merkezine dön
        </Button>
      </div>

      <PageBanner
        eyebrow={docTypeLabel(doc.docType)}
        title={doc.title}
        description={
          doc.currentVersion !== null
            ? `Güncel sürüm ${doc.currentVersion.version} · Kaynak: ${doc.currentVersion.sourceRef}`
            : "Bu belgenin bugün yürürlükte olan bir sürümü bulunmuyor."
        }
        action={
          doc.currentVersion?.downloadPath ? (
            <a
              href={doc.currentVersion.downloadPath}
              download
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-accent px-5 py-3 text-sm font-semibold text-accent-foreground! no-underline hover:bg-accent/85"
            >
              Metni indir
            </a>
          ) : undefined
        }
      />

      {doc.currentVersion !== null ? (
        <Card className="p-5 sm:p-6">
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="success">{doc.currentVersion.effectiveLabel}</StatusBadge>
              <StatusBadge tone={doc.currentVersion.isInstitutionVerified ? "success" : "warning"}>
                {verificationLabel(doc.currentVersion.isInstitutionVerified)}
              </StatusBadge>
            </div>
            <CardTitle className="mt-2">Güncel sürüm ({doc.currentVersion.version})</CardTitle>
            <CardDescription>
              Kaynak: {doc.currentVersion.sourceRef} · Yürürlük: {formatIsoDate(doc.currentVersion.effectiveFrom)}
              {doc.currentVersion.effectiveTo ? ` – ${formatIsoDate(doc.currentVersion.effectiveTo)}` : " itibarıyla"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {doc.currentVersion.sections.map((section) => (
              <article key={section.position} className="rounded-lg border border-border bg-secondary p-4">
                <h3 className="text-base font-semibold text-foreground">{section.pageOrSectionRef}</h3>
                <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-foreground">{section.contentText}</p>
              </article>
            ))}
          </CardContent>
        </Card>
      ) : (
        <StatusNotice message="Bu belgenin bugün yürürlükte olan bir sürümü yok. Aşağıdaki geçmiş sürümler yalnızca bilgilendirme amaçlıdır." />
      )}

      {archivedVersions.length > 0 && (
        <section aria-labelledby="archived-versions-heading" className="space-y-3">
          <h2 id="archived-versions-heading" className="text-xl font-semibold">Önceki sürümler</h2>
          <p className="text-sm text-muted-foreground">Aşağıdaki sürümler yürürlükte değildir ve güncel kuralların yerine geçmez.</p>
          <div className="space-y-3">
            {archivedVersions.map((version) => (
              <Card key={version.versionId} className="bg-secondary/60 p-5">
                <CardHeader>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone="warning">{version.effectiveLabel}</StatusBadge>
                    <StatusBadge tone={version.isInstitutionVerified ? "success" : "neutral"}>
                      {verificationLabel(version.isInstitutionVerified)}
                    </StatusBadge>
                  </div>
                  <CardTitle className="mt-2 text-lg">Sürüm {version.version}</CardTitle>
                  <CardDescription>
                    Kaynak: {version.sourceRef} · Geçerlilik dönemi: {formatIsoDate(version.effectiveFrom)}
                    {version.effectiveTo ? ` – ${formatIsoDate(version.effectiveTo)}` : ""}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {version.sections.map((section) => (
                    <div key={section.position} className="rounded-lg border border-border bg-background p-3">
                      <p className="text-sm font-semibold">{section.pageOrSectionRef}</p>
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-muted-foreground">{section.contentText}</p>
                    </div>
                  ))}
                </CardContent>
              </Card>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
