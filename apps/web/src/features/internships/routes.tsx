import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Application, DeadlineSummary, Page, StudentProfile } from "@stajz/contracts";
import { buttonVariants, cn } from "@stajz/ui";
import type { FeatureRoute, PageContext } from "../../routing.js";
import { createHttpDocumentCheckClient } from "../document-check/client.js";
import {
  aggregateDocumentFindings,
  formatDocumentTypeLabel,
  formatFindingsCountLabel,
  formatReviewBreakdownText,
  loadFindingsByDocument,
  sortDocumentsByAttention,
  type DocumentFindingsState,
} from "../document-check/findings-model.js";

const documentCheckClient = createHttpDocumentCheckClient();

type Summary = Pick<Application, "id" | "status" | "termId" | "departmentId" | "internshipType" | "updatedAt" | "version"> & {
  companyName: string | null; blockingIssuesCount: number; aiWarningsCount: number;
};
type Detail = Application & {
  latestDecision?: { decisionType: string; reason: string; items: Array<{ note: string }> };
  deadlineSummary: DeadlineSummary;
  canSubmit: boolean;
  documentsSummary: Array<{
    documentId?: string;
    applicationDocumentType?: string;
    currentVersionId?: string | null;
    versionNumber?: number;
    analysisStatus?: string;
  }>;
  documentsReady?: boolean;
  blocksSubmission?: boolean;
  blockingIssuesCount?: number;
  aiWarningsCount?: number;
  uncertainCount?: number;
  technicalErrorCount?: number;
};
type UploadedVersion = {
  versionId: string;
  versionNumber: number;
  fileNameSafe: string;
  mimeType: string;
  byteSize: number;
  scanStatus: string;
  isCurrent: boolean;
  analysisStatus?: string;
  activeJobId?: string;
  createdAt: string;
};
type ApplicationDocument = { documentId: string; applicationDocumentType: string; currentVersionId: string | null; versions: UploadedVersion[] };
type DocumentTypePolicy = { applicationDocumentType: string; required: boolean; acceptedFormats: Array<"pdf" | "jpeg" | "png" | "docx" | "xlsx"> };
type ApplicationDocuments = { items: ApplicationDocument[]; documentTypes: DocumentTypePolicy[] };
type ApplicationFindings = {
  documentDifferences: Array<{ field: "companyName" | "internshipStart" | "internshipEnd" | "studentName" | "studentNumber"; applicationValue: string; documentValue: string; documentVersionId: string }>;
  documentSuggestions: Array<{ field: "companyName" | "internshipStart" | "internshipEnd"; value: string }>;
};

class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch("/api/v1" + path, { ...options, credentials: "include", cache: "no-store" });
  if (!response.ok) {
    let message = "İşlem tamamlanamadı.";
    let code: string | undefined;
    try {
      const error = (await response.json() as { error?: { message?: string; code?: string } }).error;
      message = error?.message ?? message; code = error?.code;
    } catch { /* Yanıt okunamadı. */ }
    throw new ApiError(response.status, message, code);
  }
  return await response.json() as T;
}

function errorText(error: unknown) {
  if (error instanceof ApiError && error.status === 401) return "Oturumunuz sona erdi. Yeniden giriş yapın.";
  if (error instanceof ApiError && error.status === 409) return "Kayıt değişti. Yazdıklarınız korunuyor; güncel sürümü alın.";
  return error instanceof ApiError ? error.message : "Bağlantı kurulamadı. Yeniden deneyin.";
}

function Notice({ error, children }: { error: unknown; children?: ReactNode }) {
  return (
    <div role="alert" className="rounded-xl border border-destructive-border bg-destructive-background p-4 text-sm text-destructive">
      <p className="font-medium">{errorText(error)}</p>
      {error instanceof ApiError && error.status === 401 && (
        <a className="mt-2 inline-flex min-h-11 items-center font-semibold underline" href="/login">Giriş yap</a>
      )}
      {children}
    </div>
  );
}

function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (path === null) { setData(null); setError(null); return; }
    let active = true;
    setData(null); setError(null);
    void request<T>(path)
      .then(value => { if (active) setData(value); })
      .catch(cause => { if (active) setError(cause); });
    return () => { active = false; };
  }, [path, revision]);
  return { data, error, reload: () => setRevision(n => n + 1) };
}

const primary = buttonVariants({ variant: "accent" });
const secondary = buttonVariants({ variant: "outline" });
const darkPrimary = buttonVariants({ variant: "default" });

function Link({
  to,
  navigate,
  children,
  variant = "outline",
  className,
}: {
  to: string;
  navigate: PageContext["navigate"];
  children: ReactNode;
  variant?: "accent" | "outline" | "outline-dark" | "default";
  className?: string;
}) {
  return (
    <a
      href={to}
      className={cn(buttonVariants({ variant }), className)}
      onClick={e => {
        if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}

function followInternal(e: React.MouseEvent<HTMLAnchorElement>, to: string, navigate: PageContext["navigate"]) {
  if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(to);
}

function mutationHeaders(token: string | null, key?: string): HeadersInit {
  return { "content-type": "application/json", "x-csrf-token": token ?? "", ...(key ? { "idempotency-key": key } : {}) };
}

function useOperationKey() {
  const ref = useRef<{ body: string; key: string } | null>(null);
  return (body: string) => {
    if (ref.current?.body !== body) ref.current = { body, key: crypto.randomUUID() };
    return ref.current.key;
  };
}

const statusLabels: Record<string, string> = {
  TASLAK: "Taslak",
  GONDERILDI: "Gönderildi",
  ON_INCELEMEDE: "Ön incelemede",
  KOMISYON_INCELEMESINDE: "Komisyon incelemesinde",
  DUZELTME_ISTENDI: "Düzeltme istendi",
  ONAYLANDI: "Onaylandı",
  REDDEDILDI: "Reddedildi",
  IPTAL_EDILDI: "İptal edildi",
};

const analysisLabels: Record<string, string> = {
  queued: "Kuyrukta",
  running: "İnceleniyor",
  completed: "Tamamlandı",
  failed: "Teknik hata",
  cancelled: "Durduruldu",
};

const typeLabel = (type: string) => (type === "zorunlu_yaz" ? "Zorunlu yaz stajı" : type);
const editable = (status: string) => status === "TASLAK" || status === "DUZELTME_ISTENDI";

function dateLabel(date: string) {
  return new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(date + "T00:00:00Z"));
}

function dateLabelWithWeekday(date: string) {
  return new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "long", weekday: "long", timeZone: "UTC" }).format(new Date(date + "T00:00:00Z"));
}

function daysUntilUtc(dueDate: string): number {
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const dueUtc = Date.parse(dueDate + "T00:00:00Z");
  return Math.round((dueUtc - todayUtc) / 86_400_000);
}

function formatBadgeLabel(version: UploadedVersion | undefined): string {
  if (!version) return "BELGE";
  const mime = version.mimeType.toLowerCase();
  const name = version.fileNameSafe.toLowerCase();
  if (mime.includes("pdf") || name.endsWith(".pdf")) return "PDF";
  if (mime.includes("wordprocessingml") || name.endsWith(".docx")) return "DOCX";
  if (mime.includes("spreadsheetml") || name.endsWith(".xlsx")) return "XLSX";
  if (mime.includes("png") || name.endsWith(".png")) return "PNG";
  if (mime.includes("jpeg") || name.endsWith(".jpg") || name.endsWith(".jpeg")) return "JPEG";
  return "DOSYA";
}

function actionPriority(app: Summary): number {
  if (app.status === "DUZELTME_ISTENDI") return 0;
  if (app.status === "TASLAK" && app.blockingIssuesCount > 0) return 1;
  if (app.status === "TASLAK") return 2;
  if (app.status === "GONDERILDI" || app.status === "ON_INCELEMEDE" || app.status === "KOMISYON_INCELEMESINDE") return 3;
  return 4;
}

function sortApplicationsForHome(items: Summary[]): Summary[] {
  return items.slice().sort((a, b) => {
    const diff = actionPriority(a) - actionPriority(b);
    if (diff !== 0) return diff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function useDocumentFindings(docs: readonly ApplicationDocument[]) {
  const [states, setStates] = useState<ReadonlyMap<string, DocumentFindingsState>>(() => new Map());
  const docsRef = useRef(docs);
  docsRef.current = docs;
  const cacheKey = docs
    .map((doc) => {
      const current = doc.versions.find(v => v.isCurrent) ?? doc.versions[0];
      return `${doc.documentId}:${doc.currentVersionId ?? current?.versionId ?? ""}:${current?.analysisStatus ?? ""}`;
    })
    .join("|");

  useEffect(() => {
    const items = docsRef.current;
    if (items.length === 0) {
      setStates(new Map());
      return;
    }
    let active = true;
    const controller = new AbortController();
    const loading = new Map<string, DocumentFindingsState>();
    for (const doc of items) {
      loading.set(doc.documentId, { status: "loading", findings: [], summary: null, leadFinding: null });
    }
    setStates(loading);

    void loadFindingsByDocument(
      items,
      (versionId, signal) => documentCheckClient.getVersionFindings(versionId, undefined, signal),
      controller.signal,
    ).then((loaded) => {
      if (active && !controller.signal.aborted) setStates(loaded);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [cacheKey]);

  return states;
}

function docIssueSummary(
  doc: ApplicationDocument,
  state: DocumentFindingsState | undefined,
): { subtitle: string; badgeText: string; toneClass: string } {
  const current = doc.versions.find(v => v.isCurrent) ?? doc.versions[0];
  if (!current) return { subtitle: "Henüz dosya yüklenmedi", badgeText: "Eksik", toneClass: "text-destructive" };
  if (current.analysisStatus === "queued" || current.analysisStatus === "running") {
    return { subtitle: current.fileNameSafe, badgeText: "İnceleniyor", toneClass: "text-muted-foreground" };
  }
  if (current.analysisStatus === "failed") {
    return { subtitle: "Analiz teknik nedenle tamamlanamadı", badgeText: "Teknik hata", toneClass: "text-foreground" };
  }
  if (!state || state.status === "loading") {
    return { subtitle: current.fileNameSafe, badgeText: "Yükleniyor…", toneClass: "text-muted-foreground" };
  }
  if (state.status === "error" || state.summary === null) {
    return { subtitle: "Kontrol sonuçları alınamadı", badgeText: "Bilgi alınamadı", toneClass: "text-muted-foreground" };
  }
  const { summary, leadFinding } = state;
  if (summary.blockingCount > 0) {
    return {
      subtitle: leadFinding?.summary ?? current.fileNameSafe,
      badgeText: formatFindingsCountLabel(summary),
      toneClass: "text-destructive",
    };
  }
  if (summary.reviewCount > 0) {
    return {
      subtitle: leadFinding?.summary ?? current.fileNameSafe,
      badgeText: formatFindingsCountLabel(summary),
      toneClass: "text-warning",
    };
  }
  if (summary.technicalErrorCount > 0) {
    return {
      subtitle: leadFinding?.summary ?? current.fileNameSafe,
      badgeText: formatFindingsCountLabel(summary),
      toneClass: "text-foreground",
    };
  }
  return {
    subtitle: current.analysisStatus === "completed" ? "Ön kontrolde eksik bulunmadı" : "Analiz bekliyor",
    badgeText: "Eksik yok",
    toneClass: "text-success",
  };
}

function statusPillClasses(status: string): string {
  if (status === "DUZELTME_ISTENDI" || status === "REDDEDILDI") {
    return "border-destructive-border bg-destructive-background text-destructive";
  }
  if (status === "ONAYLANDI") {
    return "border-success-border bg-success-background text-success";
  }
  if (status === "KOMISYON_INCELEMESINDE" || status === "ON_INCELEMEDE" || status === "GONDERILDI") {
    return "border-warning-border bg-warning-background text-warning";
  }
  return "border-border bg-secondary text-foreground";
}

function Loading() {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-8">
      <p role="status" className="rounded-xl border border-border bg-secondary px-5 py-4 text-sm font-medium text-foreground">
        Yükleniyor…
      </p>
    </div>
  );
}

function LoadError({ error, reload }: { error: unknown; reload: () => void }) {
  if (error instanceof ApiError && error.code === "STUDENT_PROFILE_MISSING") {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-8">
        <section role="status" className="space-y-3 rounded-xl border border-border bg-secondary p-6">
          <h1 className="text-2xl font-semibold">Öğrenci bilgileri henüz tanımlanmamış</h1>
          <p className="text-sm text-muted-foreground">Profilinizin tanımlanması için bölümünüzle iletişime geçin.</p>
        </section>
      </div>
    );
  }
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-8">
      <Notice error={error}>
        <button type="button" className={secondary + " mt-3"} onClick={reload}>Yeniden dene</button>
      </Notice>
    </div>
  );
}

function Workflow({ status, exists, hasBlocking }: { status: string | undefined; exists: boolean; hasBlocking: boolean }) {
  const active = !exists
    ? 0
    : status === "TASLAK" || status === "DUZELTME_ISTENDI"
      ? 1
      : status === "GONDERILDI" || status === "ON_INCELEMEDE"
        ? 2
        : status === "KOMISYON_INCELEMESINDE"
          ? 3
          : 4;
  const steps = ["Bilgiler", "Belgeler", "Ön kontrol", "Komisyon", "Sonuç"];
  const points = [
    { x: 4, y: 74 },
    { x: 27, y: 20 },
    { x: 50, y: 50 },
    { x: 73, y: 76 },
    { x: 96, y: 24 },
  ];
  const progressWidth = active === 0 ? 40 : 40 + 230 * active;
  const activeDesc =
    !exists
      ? "Başvuru bilgilerini girerek başlayabilirsin."
      : hasBlocking
        ? "Kesin eksikleri düzeltmeden komisyona gönderilemez."
        : active === 1
          ? "Belgelerini yükleyip ön kontrolü tamamlayabilirsin."
          : active === 2
            ? "Belgelerin ön kontrolden geçiyor."
            : active === 3
              ? "Başvurun komisyon incelemesinde."
              : "Karar ayrıntılarını başvuru ekranında görebilirsin.";

  return (
    <div className="mt-8 lg:mt-10">
      <div className="hidden sm:block">
        <div className="relative h-24 w-full">
          <svg aria-hidden="true" viewBox="0 0 1000 100" preserveAspectRatio="none" className="h-full w-full">
            <defs>
              <clipPath id="workflow-progress">
                <rect width={progressWidth} height="100" />
              </clipPath>
            </defs>
            <path
              d="M40 74 C125 74 165 20 270 20 S415 50 500 50 S645 76 730 76 S875 24 960 24"
              fill="none"
              stroke="var(--primary-foreground)"
              strokeOpacity="0.24"
              strokeWidth="4"
              vectorEffect="non-scaling-stroke"
            />
            <path
              d="M40 74 C125 74 165 20 270 20 S415 50 500 50 S645 76 730 76 S875 24 960 24"
              fill="none"
              stroke="var(--accent)"
              strokeWidth="4"
              vectorEffect="non-scaling-stroke"
              clipPath="url(#workflow-progress)"
            />
          </svg>
          {points.map((pt, i) => {
            const isActive = i === active;
            const isDone = i < active;
            return (
              <span
                key={steps[i]}
                aria-hidden="true"
                style={{ left: `${pt.x}%`, top: `${pt.y}%` }}
                className={cn(
                  "absolute -translate-x-1/2 -translate-y-1/2 rounded-full",
                  isActive
                    ? cn(
                        "size-7 border-2 border-white bg-primary flex items-center justify-center",
                      )
                    : isDone
                      ? "size-3.5 bg-accent"
                      : "size-3.5 border-2 border-white/45 bg-primary",
                )}
              >
                {isActive && (
                  <span
                    className={cn(
                      "block size-3.5 rounded-full",
                      hasBlocking ? "bg-destructive-border" : "bg-accent",
                    )}
                  />
                )}
              </span>
            );
          })}
        </div>
        <ol aria-label="Başvuru yolu" className="relative mt-1 h-6">
          {steps.map((step, i) => (
            <li
              key={step}
              aria-current={i === active ? "step" : undefined}
              style={{ left: `${points[i]!.x}%` }}
              className={cn(
                "absolute -translate-x-1/2 whitespace-nowrap text-center text-sm",
                i === active ? "font-bold text-white" : "text-white/80",
              )}
            >
              {step}
            </li>
          ))}
        </ol>
      </div>

      <div className="sm:hidden">
        <div aria-hidden="true" className="flex gap-1.5">
          {steps.map((s, i) => (
            <span
              key={s}
              className={cn(
                "h-1.5 flex-1 rounded-full",
                i < active
                  ? "bg-white"
                  : i === active
                    ? hasBlocking ? "bg-destructive-border" : "bg-accent"
                    : "bg-white/25",
              )}
            />
          ))}
        </div>
        <p className="mt-2.5 text-sm font-semibold text-white">Şu an: {steps[active]}</p>
        <p className="mt-1 text-[13px] leading-5 text-white/80">{activeDesc}</p>
      </div>
    </div>
  );
}

function nextStepsFor(
  focus: Summary | undefined,
  blockingCount: number,
  documentsReady: boolean,
  canSubmit: boolean,
): Array<{ title: string; detail: string }> {
  if (!focus) {
    return [
      { title: "Başvuruyu başlat", detail: "Firma ve staj tarihlerini girerek taslağını aç." },
      { title: "Belgelerini yükle", detail: "EK-1 ve destekleyici belgeleri PDF, DOCX veya XLSX olarak ekle." },
      { title: "Komisyona gönder", detail: "Ön kontrol bitince başvurunu tek tıkla gönder." },
    ];
  }
  if (focus.status === "DUZELTME_ISTENDI") {
    return [
      { title: "Komisyon notunu oku", detail: "İstenen düzeltmeleri başvuru ayrıntısında gör." },
      { title: "Yeni sürüm yükle", detail: "Eski sürümlerin de kayıtlı kalır." },
      { title: "Yeniden gönder", detail: "Kesin eksik kalmayınca tekrar komisyona ilet." },
    ];
  }
  if (focus.status === "TASLAK") {
    if (blockingCount > 0) {
      return [
        { title: "Eksikleri düzelt", detail: "Yeni sürümü yükle, yeniden kontrol edelim." },
        { title: "Komisyona gönder", detail: "Eski sürümlerin de kayıtlı kalır." },
        { title: "Sonucu bekle", detail: "Karar verilince bildirim alırsın." },
      ];
    }
    if (!documentsReady) {
      return [
        { title: "Zorunlu belgeleri yükle", detail: "Başvuru ayrıntısından EK-1 dosyanı ekle." },
        { title: "Ön kontrolü bekle", detail: "Kesin eksik varsa belgenin üzerinde işaretlenir." },
        { title: "Komisyona gönder", detail: "Uyarı gönderimi durdurmaz." },
      ];
    }
    if (canSubmit) {
      return [
        { title: "Komisyona gönder", detail: "Kesin eksik kalmadı; başvurunu iletebilirsin." },
        { title: "İncelemeyi izle", detail: "Uyarı varsa komisyon inceler." },
        { title: "Sonucu bekle", detail: "Karar verilince bildirim alırsın." },
      ];
    }
  }
  if (focus.status === "GONDERILDI" || focus.status === "ON_INCELEMEDE" || focus.status === "KOMISYON_INCELEMESINDE") {
    return [
      { title: "Durumu takip et", detail: "Ayrıntı ekranından belge ve olay geçmişini gör." },
      { title: "Bildirimleri kontrol et", detail: "Düzeltme veya karar olduğunda haber alırsın." },
    ];
  }
  return [
    { title: "Kararı incele", detail: "Komisyonun paylaştığı gerekçeyi başvuru ayrıntısında gör." },
    { title: "Yeni dönem için hazırlan", detail: "İhtiyaç duyarsan yeni başvuru başlatabilirsin." },
  ];
}

function Home({ navigate, user }: PageContext) {
  const profile = useLoad<StudentProfile>("/students/me/profile");
  const apps = useLoad<Page<Summary>>("/applications");
  const [extra, setExtra] = useState<Summary[]>([]);
  const [next, setNext] = useState<string | null | undefined>(undefined);
  const [moreError, setMoreError] = useState<unknown>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const cursor = next === undefined ? apps.data?.nextCursor : next;

  async function loadMore() {
    if (!cursor) return;
    setMoreBusy(true); setMoreError(null);
    try {
      const page = await request<Page<Summary>>("/applications?cursor=" + encodeURIComponent(cursor));
      setExtra(items => [...items, ...page.items]); setNext(page.nextCursor);
    } catch (cause) { setMoreError(cause); } finally { setMoreBusy(false); }
  }

  const allApps = useMemo(
    () => (apps.data ? sortApplicationsForHome([...apps.data.items, ...extra]) : []),
    [apps.data, extra],
  );
  const focus = allApps[0];

  const detail = useLoad<Detail>(focus ? "/applications/" + focus.id : null);
  const focusDocs = useLoad<ApplicationDocuments>(focus ? "/applications/" + focus.id + "/documents" : null);
  const rawDocItems = focusDocs.data?.items ?? [];
  const docFindings = useDocumentFindings(rawDocItems);

  if (profile.error || apps.error) {
    return <LoadError error={profile.error ?? apps.error} reload={() => { profile.reload(); apps.reload(); }} />;
  }
  if (!profile.data || !apps.data) return <Loading />;

  const deadline = focus && detail.data ? detail.data.deadlineSummary : profile.data.deadlineSummary;
  const agg = aggregateDocumentFindings(rawDocItems, docFindings);
  const blockingCount = agg.allLoaded && !agg.hasError ? agg.blockingCount : (focus?.blockingIssuesCount ?? agg.blockingCount);
  const firstBlockingDocId = agg.firstBlockingDocumentId;
  const reviewCount = agg.reviewCount;
  const reviewBreakdown = formatReviewBreakdownText(agg.nonBlockingIssueCount, agg.uncertainCount);
  const documentsReady = detail.data?.documentsReady ?? false;
  const canSubmit = detail.data?.canSubmit ?? false;

  const isActionable = !!focus && editable(focus.status);
  const heroTitle = !focus
    ? "Staj başvurunu başlat"
    : focus.status === "DUZELTME_ISTENDI"
      ? blockingCount > 0
        ? `Komisyona ${blockingCount} düzeltme kaldı`
        : "Komisyon düzeltme istedi"
      : focus.status === "TASLAK"
        ? blockingCount > 0
          ? `Komisyona ${blockingCount} düzeltme kaldı`
          : canSubmit
            ? "Başvurun gönderilmeye hazır"
            : !documentsReady
              ? "Zorunlu belgelerini yükle"
              : "Başvuru bilgilerini tamamla"
        : statusLabels[focus.status] ?? focus.status;

  const heroTarget = !focus
    ? "/basvurular/yeni"
    : isActionable && blockingCount > 0 && firstBlockingDocId
      ? `/basvurular/${encodeURIComponent(focus.id)}/belgeler/${encodeURIComponent(firstBlockingDocId)}`
      : `/basvurular/${encodeURIComponent(focus.id)}`;

  const heroCtaLabel = !focus
    ? "Yeni başvuru"
    : isActionable && blockingCount > 0 && firstBlockingDocId
      ? "Eksikleri belgede gör"
      : isActionable && canSubmit
        ? "Başvuruyu gönder"
        : isActionable
          ? "Başvuruyu tamamla"
          : "Başvuruyu gör";

  const heroSubtitle = focus && (focus.companyName || isActionable)
    ? [
        focus.companyName ?? typeLabel(focus.internshipType),
        isActionable && blockingCount === 0 && agg.hasError
          ? "Kontrol sonuçları alınamadı"
          : isActionable && blockingCount === 0 && reviewCount > 0
            ? `${reviewCount} bulgu inceleme bekliyor${reviewBreakdown ? ` (${reviewBreakdown})` : ""} · Gönderimi durdurmaz`
            : isActionable && blockingCount === 0 && agg.technicalErrorCount > 0
              ? `${agg.technicalErrorCount} teknik hata · Gönderimi durdurmaz`
              : statusLabels[focus.status],
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;

  const daysLeft = deadline?.isPublished && deadline.dueDate ? daysUntilUtc(deadline.dueDate) : null;
  const steps = nextStepsFor(focus, blockingCount, documentsReady, canSubmit);
  const docItems = sortDocumentsByAttention(rawDocItems, docFindings);

  return (
    <div>
      <section className="bg-primary text-primary-foreground" aria-labelledby="student-home-title">
        <div className="mx-auto w-full max-w-6xl px-4 pt-6 pb-8 sm:px-8 sm:pt-8 sm:pb-10">
          <p className="text-sm font-semibold text-accent">Merhaba {user?.displayName ?? "öğrenci"}</p>
          <div className="mt-2 flex flex-col items-start justify-between gap-5 md:flex-row md:items-end">
            <div className="min-w-0">
              <h1 id="student-home-title" className="max-w-2xl text-3xl leading-tight font-semibold tracking-tight sm:text-5xl">
                {heroTitle}
              </h1>
              {heroSubtitle && <p className="mt-2 text-sm text-white/80">{heroSubtitle}</p>}
            </div>
            <Link to={heroTarget} navigate={navigate} variant="accent" className="w-full sm:w-auto">
              {heroCtaLabel}
            </Link>
          </div>
          <Workflow status={focus?.status} exists={!!focus} hasBlocking={isActionable && blockingCount > 0} />
        </div>
      </section>

      <div className="mx-auto grid w-full max-w-6xl gap-8 px-4 py-8 sm:px-8 md:grid-cols-[minmax(0,1.45fr)_minmax(18rem,1fr)] lg:gap-12 lg:py-10">
        <div className="min-w-0 space-y-8">
          <section aria-labelledby="home-docs-title">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="home-docs-title" className="text-xl font-semibold text-foreground">Belgelerin</h2>
              {focus && (
                <a
                  href={"/basvurular/" + encodeURIComponent(focus.id)}
                  onClick={e => followInternal(e, "/basvurular/" + encodeURIComponent(focus.id), navigate)}
                  className="inline-flex min-h-11 items-center text-sm font-semibold text-foreground underline underline-offset-4 hover:text-success"
                >
                  Tümünü aç
                </a>
              )}
            </div>

            {!focus ? (
              <p className="mt-3 rounded-xl bg-secondary p-4 text-sm text-muted-foreground">
                Önce staj başvurunu oluştur; ardından belgelerini yükleyip kontrol sonuçlarını burada izleyebilirsin.
              </p>
            ) : focusDocs.error ? (
              <div className="mt-3"><Notice error={focusDocs.error} /></div>
            ) : !focusDocs.data ? (
              <p role="status" className="mt-3 text-sm text-muted-foreground">Belgeler yükleniyor…</p>
            ) : docItems.length === 0 ? (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-secondary p-4">
                <p className="text-sm text-foreground">Bu başvuruya henüz belge yüklenmedi.</p>
                <Link to={"/basvurular/" + encodeURIComponent(focus.id)} navigate={navigate}>Belge yükle</Link>
              </div>
            ) : (
              <ul className="mt-2 divide-y divide-border border-b border-border">
                {docItems.map(doc => {
                  const current = doc.versions.find(v => v.isCurrent) ?? doc.versions[0];
                  const format = formatBadgeLabel(current);
                  const info = docIssueSummary(doc, docFindings.get(doc.documentId));
                  const href = `/basvurular/${encodeURIComponent(focus.id)}/belgeler/${encodeURIComponent(doc.documentId)}`;
                  return (
                    <li key={doc.documentId}>
                      <a
                        href={href}
                        onClick={e => followInternal(e, href, navigate)}
                        className="group flex min-h-11 items-center gap-4 rounded-lg py-3.5 transition-colors hover:bg-secondary/60 focus-visible:outline-2"
                      >
                        <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg bg-primary text-[13px] font-bold text-primary-foreground">
                          {format}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-foreground">
                            {formatDocumentTypeLabel(doc.applicationDocumentType)}
                            {current ? ` · ${current.fileNameSafe}` : ""}
                          </span>
                          <span className="block truncate text-[13px] text-muted-foreground">{info.subtitle}</span>
                        </span>
                        <span className={cn("shrink-0 text-[13px] font-semibold whitespace-nowrap", info.toneClass)}>
                          {info.badgeText}
                        </span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section aria-labelledby="home-assistant-title" className="rounded-2xl bg-secondary p-5 sm:p-6">
            <h2 id="home-assistant-title" className="text-lg font-semibold text-foreground">StajZ’ye sor</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => navigate("/asistan?soru=" + encodeURIComponent("Yaz stajı kaç iş günü?"))}
                className="inline-flex min-h-11 cursor-pointer items-center rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
              >
                Yaz stajı kaç iş günü?
              </button>
              <button
                type="button"
                onClick={() => navigate("/asistan?soru=" + encodeURIComponent("Başvuru belgeleri nereye teslim edilir?"))}
                className="inline-flex min-h-11 cursor-pointer items-center rounded-full border border-border bg-background px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted"
              >
                Belgeleri nereye vereceğim?
              </button>
            </div>
            <p className="mt-3 text-sm leading-6 text-foreground">
              Kurallar, belgeler veya kendi başvuru durumun için kaynaklı asistana sorabilirsin. Yanıtın hemen altında kaynağı görünür.
            </p>
            <div className="mt-4">
              <Link to="/asistan" navigate={navigate}>Asistanı aç</Link>
            </div>
          </section>

          <section aria-labelledby="home-apps-title">
            <h2 id="home-apps-title" className="text-xl font-semibold text-foreground">Başvuruların</h2>
            {allApps.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">Henüz başvurun yok.</p>
            ) : (
              <ul className="mt-2 divide-y divide-border border-b border-border">
                {allApps.map(a => {
                  const isFocused = a.id === focus?.id;
                  return (
                    <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-foreground">
                          {a.companyName ?? typeLabel(a.internshipType)}
                          {isFocused && allApps.length > 1 && (
                            <span className="ml-2 text-[13px] font-medium text-muted-foreground">(Öncelikli)</span>
                          )}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px]">
                          <span className={cn("inline-flex items-center rounded-md border px-2 py-0.5 font-semibold", statusPillClasses(a.status))}>
                            {statusLabels[a.status] ?? a.status}
                          </span>
                          {a.blockingIssuesCount > 0 && editable(a.status) && (
                            <span className="font-semibold text-destructive">{a.blockingIssuesCount} kesin eksik</span>
                          )}
                          {a.aiWarningsCount > 0 && (
                            <span className="font-semibold text-warning">{a.aiWarningsCount} uyarı</span>
                          )}
                        </div>
                      </div>
                      <Link to={"/basvurular/" + encodeURIComponent(a.id)} navigate={navigate}>Ayrıntı</Link>
                    </li>
                  );
                })}
              </ul>
            )}
            {moreError !== null && <div className="mt-3"><Notice error={moreError} /></div>}
            {cursor && (
              <button type="button" className={secondary + " mt-3"} disabled={moreBusy} onClick={() => { void loadMore(); }}>
                Daha fazla göster
              </button>
            )}
            <div className="mt-5 flex flex-wrap gap-3">
              <Link to="/profil" navigate={navigate}>Profilimi düzenle</Link>
              {focus && <Link to="/basvurular/yeni" navigate={navigate}>Yeni başvuru</Link>}
            </div>
          </section>
        </div>

        <aside className="min-w-0 space-y-6">
          <div className="rounded-2xl bg-primary p-6 text-primary-foreground">
            {deadline?.isPublished && deadline.dueDate && daysLeft !== null ? (
              <>
                <p className="text-sm text-white/80">Son teslim, {dateLabelWithWeekday(deadline.dueDate)}</p>
                <p className="mt-2 text-5xl font-bold tracking-tight tabular-nums">
                  {daysLeft === 0 ? "Bugün" : daysLeft > 0 ? `${daysLeft} gün` : `${Math.abs(daysLeft)} gün geçti`}
                </p>
                {detail.data?.plannedStartDate && (
                  <p className="mt-3 text-sm leading-6 text-white/85">
                    Stajın {dateLabel(detail.data.plannedStartDate)} tarihinde başlıyor.
                  </p>
                )}
                {deadline.sourceRef && (
                  <p className="mt-2 text-[13px] text-white/75">Kaynak: {deadline.sourceRef}</p>
                )}
              </>
            ) : (
              <>
                <h2 className="text-base font-semibold text-white">Son teslim tarihi</h2>
                <p className="mt-2 text-2xl font-semibold">Henüz yayımlanmadı</p>
                <p className="mt-2 text-sm leading-6 text-white/80">Bölüm takvimi açıklandığında kalan gün sayısı burada görünür.</p>
              </>
            )}
          </div>

          <section aria-labelledby="home-next-title">
            <h2 id="home-next-title" className="text-lg font-semibold text-foreground">Sırada ne var?</h2>
            <ol className="mt-3 divide-y divide-border border-b border-border">
              {steps.map(step => (
                <li key={step.title} className="py-3">
                  <p className="text-sm font-semibold text-foreground">{step.title}</p>
                  <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">{step.detail}</p>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block space-y-2 text-sm font-semibold"><span>{label}</span>{children}</label>;
}

const inputClass = "block min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base font-normal";
type StringFields = Record<string, string>;

function mergeFields<T extends StringFields>(base: T, draft: T, latest: T) {
  const merged = { ...latest };
  const conflicts: Partial<T> = {};
  for (const key of Object.keys(base) as (keyof T)[]) {
    if (draft[key] !== base[key]) {
      merged[key] = draft[key];
      if (latest[key] !== base[key] && latest[key] !== draft[key]) conflicts[key] = latest[key];
    }
  }
  return { merged, conflicts };
}

function FieldConflicts({ conflicts, labels, resolve }: {
  conflicts: StringFields; labels: StringFields; resolve: (key: string, useLatest: boolean) => void;
}) {
  return (
    <>
      {Object.entries(conflicts).map(([key, value]) => (
        <div key={key} role="group" aria-label={labels[key]} className="space-y-2 rounded-lg border border-border p-3">
          <p className="text-sm">{labels[key]} başka bir yerde değişti. Güncel değer: {value || "Boş"}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondary} onClick={() => resolve(key, true)}>Güncel değeri kullan</button>
            <button type="button" className={secondary} onClick={() => resolve(key, false)}>Yazdığımı koru</button>
          </div>
        </div>
      ))}
    </>
  );
}

function Profile({ csrfToken }: PageContext) {
  const load = useLoad<StudentProfile>("/students/me/profile");
  const [phone, setPhone] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<StudentProfile | null>(null);
  const [conflicts, setConflicts] = useState<StringFields>({});
  const base = fresh ?? load.data;

  function resolve(key: string, useLatest: boolean) {
    if (useLatest && key === "phone") setPhone(conflicts[key]!);
    if (useLatest && key === "email") setEmail(conflicts[key]!);
    setConflicts(old => { const next = { ...old }; delete next[key]; return next; });
  }

  async function save(e: FormEvent) {
    e.preventDefault(); if (!base || Object.keys(conflicts).length) return;
    setBusy(true); setError(null); setSaved(false);
    try {
      const result = await request<StudentProfile>("/students/me/profile", {
        method: "PATCH",
        headers: mutationHeaders(csrfToken),
        body: JSON.stringify({ phone: (phone ?? base.phone) || null, contactEmail: email ?? base.contactEmail, expectedVersion: base.version }),
      });
      setFresh(result); setPhone(null); setEmail(null); setSaved(true);
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }

  async function refreshVersion() {
    if (!base) return;
    try {
      const latest = await request<StudentProfile>("/students/me/profile");
      const { merged, conflicts: overlap } = mergeFields(
        { phone: base.phone ?? "", email: base.contactEmail },
        { phone: phone ?? base.phone ?? "", email: email ?? base.contactEmail },
        { phone: latest.phone ?? "", email: latest.contactEmail },
      );
      setFresh(latest); setPhone(merged.phone); setEmail(merged.email); setConflicts(overlap); setError(null); setSaved(false);
    } catch (cause) { setError(cause); }
  }

  if (load.error) return <LoadError error={load.error} reload={load.reload} />;
  if (!base) return <Loading />;

  return (
    <section className="mx-auto max-w-xl space-y-5">
      <h1 className="text-3xl font-semibold">Öğrenci profili</h1>
      <p className="text-muted-foreground">{base.fullName} · {base.studentNumber}</p>
      <form onSubmit={e => { void save(e); }} className="space-y-4">
        <Field label="E-posta"><input className={inputClass} type="email" required value={email ?? base.contactEmail} onChange={e => { setEmail(e.target.value); setSaved(false); }} /></Field>
        <Field label="Telefon"><input className={inputClass} type="tel" value={phone ?? base.phone ?? ""} onChange={e => { setPhone(e.target.value); setSaved(false); }} /></Field>
        {error !== null && (
          <Notice error={error}>
            {error instanceof ApiError && error.status === 409 && (
              <button type="button" className={secondary + " mt-3"} onClick={() => { void refreshVersion(); }}>Güncel sürümü al</button>
            )}
          </Notice>
        )}
        {saved && <p role="status" className="rounded-lg border border-success-border bg-success-background px-4 py-3 text-sm font-medium text-success">Profil kaydedildi.</p>}
        <FieldConflicts conflicts={conflicts} labels={{ phone: "Telefon", email: "E-posta" }} resolve={resolve} />
        <button className={darkPrimary} disabled={busy || !!Object.keys(conflicts).length}>Kaydet</button>
      </form>
    </section>
  );
}

function ApplicationForm({ csrfToken, navigate, params }: PageContext) {
  const id = params.applicationId;
  const profile = useLoad<StudentProfile>("/students/me/profile");
  const load = useLoad<Application>(id ? "/applications/" + id : null);
  const comparisons = useLoad<ApplicationFindings>(id ? "/applications/" + id + "/findings" : null);
  const [name, setName] = useState<string | null>(null);
  const [internshipType, setInternshipType] = useState("");
  const [start, setStart] = useState<string | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Application | null>(null);
  const [conflicts, setConflicts] = useState<StringFields>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const key = useOperationKey();
  const app = fresh ?? (id && load.data ? load.data : null);

  function resolve(k: string, useLatest: boolean) {
    if (useLatest) {
      if (k === "name") setName(conflicts[k]!);
      if (k === "start") setStart(conflicts[k]!);
      if (k === "end") setEnd(conflicts[k]!);
    }
    setConflicts(old => { const next = { ...old }; delete next[k]; return next; });
  }

  async function save(e: FormEvent) {
    e.preventDefault(); if (!profile.data || Object.keys(conflicts).length) return;
    setBusy(true); setError(null);
    const companyName = name ?? app?.company?.name ?? "";
    const fields = {
      companyDraft: { ...(app?.company ?? {}), name: companyName },
      plannedStartDate: (start ?? app?.plannedStartDate) || null,
      plannedEndDate: (end ?? app?.plannedEndDate) || null,
    };
    const body = JSON.stringify(
      id
        ? { ...fields, expectedVersion: app?.version }
        : { ...fields, termId: profile.data.activeTermId, internshipType: internshipType || profile.data.internshipTypes?.[0] },
    );
    try {
      const result = await request<Application>(id ? "/applications/" + id : "/applications", {
        method: id ? "PATCH" : "POST",
        headers: mutationHeaders(csrfToken, id ? undefined : key(body)),
        body,
      });
      navigate("/basvurular/" + result.id);
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }

  async function refreshVersion() {
    if (!app) return;
    try {
      const latest = await request<Application>("/applications/" + id);
      const { merged, conflicts: overlap } = mergeFields(
        { name: app.company?.name ?? "", start: app.plannedStartDate ?? "", end: app.plannedEndDate ?? "" },
        { name: name ?? app.company?.name ?? "", start: start ?? app.plannedStartDate ?? "", end: end ?? app.plannedEndDate ?? "" },
        { name: latest.company?.name ?? "", start: latest.plannedStartDate ?? "", end: latest.plannedEndDate ?? "" },
      );
      setFresh(latest); setName(merged.name); setStart(merged.start); setEnd(merged.end); setConflicts(overlap); setError(null);
    } catch (cause) { setError(cause); }
  }

  if (profile.error || (id && load.error)) return <LoadError error={profile.error ?? load.error} reload={() => { profile.reload(); load.reload(); }} />;
  if (!profile.data || (id && !load.data)) return <Loading />;

  return (
    <section className="mx-auto max-w-xl space-y-5">
      <h1 className="text-3xl font-semibold">{id ? "Başvuru bilgilerini düzenle" : "Yeni başvuru"}</h1>
      <p className="text-sm text-muted-foreground">Bu bilgiler başvuru listesinde görünür. Yüklediğin PDF'i değiştirmez.</p>
      {id && app && <p className="text-muted-foreground">{typeLabel(app.internshipType)}</p>}
      {!id && !profile.data.internshipTypes?.length && <p role="status" className="text-sm">Bu dönem için başvuru türü henüz açılmadı.</p>}
      <form className="space-y-4" onSubmit={e => { void save(e); }}>
        {!id && !!profile.data.internshipTypes?.length && (
          <Field label="Staj türü">
            <select className={inputClass} value={internshipType || profile.data.internshipTypes[0]} onChange={e => setInternshipType(e.target.value)}>
              {profile.data.internshipTypes.map(type => <option key={type} value={type}>{typeLabel(type)}</option>)}
            </select>
          </Field>
        )}
        <Field label="Firma adı"><input className={inputClass} maxLength={200} value={name ?? app?.company?.name ?? ""} onChange={e => setName(e.target.value)} />
          {comparisons.data?.documentSuggestions.filter(item => item.field === "companyName").map(item => <p key={item.field} className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">Belgede: {item.value}<button type="button" className={secondary} onClick={() => setName(item.value)}>Belgedekini kullan</button></p>)}
        </Field>
        <Field label="Başlangıç tarihi"><input className={inputClass} type="date" value={start ?? app?.plannedStartDate ?? ""} onChange={e => setStart(e.target.value)} />
          {comparisons.data?.documentSuggestions.filter(item => item.field === "internshipStart").map(item => <p key={item.field} className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">Belgede: {dateLabel(item.value)}<button type="button" className={secondary} onClick={() => setStart(item.value)}>Belgedekini kullan</button></p>)}
        </Field>
        <Field label="Bitiş tarihi"><input className={inputClass} type="date" value={end ?? app?.plannedEndDate ?? ""} onChange={e => setEnd(e.target.value)} />
          {comparisons.data?.documentSuggestions.filter(item => item.field === "internshipEnd").map(item => <p key={item.field} className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">Belgede: {dateLabel(item.value)}<button type="button" className={secondary} onClick={() => setEnd(item.value)}>Belgedekini kullan</button></p>)}
        </Field>
        {error !== null && (
          <Notice error={error}>
            {id && error instanceof ApiError && error.status === 409 && (
              <button type="button" className={secondary + " mt-3"} onClick={() => { void refreshVersion(); }}>Güncel sürümü al</button>
            )}
          </Notice>
        )}
        <FieldConflicts conflicts={conflicts} labels={{ name: "Firma adı", start: "Başlangıç tarihi", end: "Bitiş tarihi" }} resolve={resolve} />
        <button className={darkPrimary} disabled={busy || !!Object.keys(conflicts).length || (!id && !profile.data.internshipTypes?.length)}>
          {busy ? "Kaydediliyor…" : id ? "Kaydet" : "Taslağı kaydet"}
        </button>
      </form>
    </section>
  );
}

function ApplicationDetail({ csrfToken, navigate, params }: PageContext) {
  const id = params.applicationId ?? "";
  const load = useLoad<Detail>("/applications/" + id);
  const comparisons = useLoad<ApplicationFindings>("/applications/" + id + "/findings");
  const documentLoad = useLoad<ApplicationDocuments>("/applications/" + id + "/documents");
  const rawDetailDocs = documentLoad.data?.items ?? [];
  const docFindings = useDocumentFindings(rawDetailDocs);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [uploadError, setUploadError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [selectedType, setSelectedType] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const key = useOperationKey();

  useEffect(() => {
    const data = documentLoad.data;
    if (!data) return;
    if (typeof window !== "undefined" && selectedType === "") {
      const requestedDocId = new URLSearchParams(window.location.search).get("belge");
      if (requestedDocId) {
        const matched = data.items.find(item => item.documentId === requestedDocId);
        if (matched && data.documentTypes.some(type => type.applicationDocumentType === matched.applicationDocumentType)) {
          setSelectedType(matched.applicationDocumentType);
          return;
        }
      }
    }
    const first = data.documentTypes[0]?.applicationDocumentType;
    if (first && !data.documentTypes.some(type => type.applicationDocumentType === selectedType)) setSelectedType(first);
  }, [documentLoad.data, selectedType]);

  const hasActiveAnalysis = documentLoad.data?.items.some(document =>
    document.versions.some(version => version.analysisStatus === "queued" || version.analysisStatus === "running"),
  ) ?? false;

  useEffect(() => {
    if (!hasActiveAnalysis) return;
    const timer = window.setInterval(() => {
      documentLoad.reload();
      load.reload();
      comparisons.reload();
    }, 1600);
    return () => window.clearInterval(timer);
  }, [hasActiveAnalysis]);

  async function action(kind: "cancel" | "submit") {
    if (!load.data) return;
    setBusy(true); setError(null);
    const body = JSON.stringify({ expectedVersion: load.data.version });
    try {
      await request("/applications/" + id + "/" + kind, { method: "POST", headers: mutationHeaders(csrfToken, key(kind + body)), body });
      setConfirm(false);
      load.reload();
    } catch (cause) { setError(cause); } finally { setBusy(false); }
  }

  async function uploadDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedFile || !documentLoad.data || !selectedType) return;
    setUploadBusy(true); setUploadError(null);
    const existing = documentLoad.data.items.find(document => document.applicationDocumentType === selectedType);
    const form = new FormData();
    form.append("applicationDocumentType", selectedType);
    if (existing) form.append("documentId", existing.documentId);
    form.append("file", selectedFile);
    const operation = JSON.stringify({
      type: selectedType,
      documentId: existing?.documentId ?? null,
      name: selectedFile.name,
      size: selectedFile.size,
      modified: selectedFile.lastModified,
    });
    try {
      const response = await fetch("/api/v1/applications/" + id + "/documents", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "x-csrf-token": csrfToken ?? "", "idempotency-key": key(operation) },
        body: form,
      });
      if (!response.ok) {
        let message = "Dosya yüklenemedi."; let code: string | undefined;
        try {
          const payload = await response.json() as { error?: { message?: string; code?: string } };
          message = payload.error?.message ?? message; code = payload.error?.code;
        } catch { /* Yanıt okunamadı. */ }
        throw new ApiError(response.status, message, code);
      }
      setSelectedFile(null);
      if (fileInput.current) fileInput.current.value = "";
      documentLoad.reload(); load.reload();
    } catch (cause) { setUploadError(cause); } finally { setUploadBusy(false); }
  }

  if (load.error) return <LoadError error={load.error} reload={load.reload} />;
  if (!load.data) return <Loading />;

  const app = load.data;
  const activePolicy = documentLoad.data?.documentTypes.find(type => type.applicationDocumentType === selectedType);
  const acceptAttr = activePolicy?.acceptedFormats.map(format => (format === "jpeg" ? ".jpg,.jpeg" : "." + format)).join(",");
  const agg = aggregateDocumentFindings(rawDetailDocs, docFindings);
  const orderedDetailDocs = sortDocumentsByAttention(rawDetailDocs, docFindings);
  const blockingCount = agg.allLoaded && !agg.hasError ? agg.blockingCount : (app.blockingIssuesCount ?? agg.blockingCount);
  const reviewCount = agg.reviewCount;
  const reviewBreakdown = formatReviewBreakdownText(agg.nonBlockingIssueCount, agg.uncertainCount);
  const firstBlockingDocId = agg.firstBlockingDocumentId;
  const firstDocId = orderedDetailDocs[0]?.documentId;
  const heroActionTarget = firstBlockingDocId
    ? `/basvurular/${encodeURIComponent(id)}/belgeler/${encodeURIComponent(firstBlockingDocId)}`
    : firstDocId
      ? `/basvurular/${encodeURIComponent(id)}/belgeler/${encodeURIComponent(firstDocId)}`
      : null;

  return (
    <div>
      <section className="bg-primary text-primary-foreground" aria-labelledby="app-detail-title">
        <div className="mx-auto w-full max-w-6xl px-4 pt-5 pb-7 sm:px-8 sm:pt-6 sm:pb-8">
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-white/80">
            <a
              href="/"
              onClick={e => followInternal(e, "/", navigate)}
              className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-white focus-visible:outline-accent"
            >
              Ana sayfa
            </a>
            <span aria-hidden="true">/</span>
            <span>{typeLabel(app.internshipType)}</span>
          </div>

          <div className="mt-2 flex flex-col items-start justify-between gap-4 md:flex-row md:items-end">
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 id="app-detail-title" className="text-2xl font-semibold tracking-tight sm:text-4xl">Başvuru ayrıntısı</h1>
                <span className="inline-flex items-center rounded-md bg-white/15 px-2.5 py-1 text-[13px] font-semibold text-white">
                  {statusLabels[app.status] ?? app.status}
                </span>
              </div>
              <p className="text-sm text-white/85">
                {app.company?.name || "Firma girilmedi"}
              </p>
            </div>
            {heroActionTarget && (
              <Link to={heroActionTarget} navigate={navigate} variant="accent">
                {blockingCount > 0 && editable(app.status) ? "Eksikleri belgede gör" : "Belge kontrolünü aç"}
              </Link>
            )}
          </div>

          <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-white/15 pt-4 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-[13px] text-white/75">Başlangıç</dt>
              <dd className="font-semibold text-white">{app.plannedStartDate ? dateLabel(app.plannedStartDate) : "Girilmedi"}</dd>
            </div>
            <div>
              <dt className="text-[13px] text-white/75">Bitiş</dt>
              <dd className="font-semibold text-white">{app.plannedEndDate ? dateLabel(app.plannedEndDate) : "Girilmedi"}</dd>
            </div>
            <div>
              <dt className="text-[13px] text-white/75">Son teslim</dt>
              <dd className="font-semibold text-white">{app.deadlineSummary.isPublished && app.deadlineSummary.dueDate ? dateLabel(app.deadlineSummary.dueDate) : "Açıklanmadı"}</dd>
            </div>
            <div>
              <dt className="text-[13px] text-white/75">Ön kontrol</dt>
              <dd className="font-semibold text-white">
                {agg.hasError
                  ? "Bilgi alınamadı"
                  : !agg.allLoaded && rawDetailDocs.length > 0
                    ? "Yükleniyor…"
                    : blockingCount > 0
                      ? `${blockingCount} kesin eksik${reviewCount > 0 ? ` · ${reviewCount} uyarı` : ""}`
                      : reviewCount > 0
                        ? `Eksik yok · ${reviewCount} uyarı`
                        : agg.technicalErrorCount > 0
                          ? `Eksik yok · ${agg.technicalErrorCount} teknik hata`
                          : "Kesin eksik yok"}
              </dd>
            </div>
          </dl>
        </div>
      </section>

      <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 py-7 sm:px-8 lg:grid-cols-[minmax(0,1.45fr)_minmax(20rem,1fr)] lg:gap-8">
        <div className="min-w-0 space-y-6">
          {app.latestDecision && (
            <section className="space-y-2 rounded-xl border border-warning-border bg-warning-background p-4 text-foreground">
              <h2 className="text-base font-semibold text-warning">
                {app.latestDecision.decisionType === "revision" ? "Komisyon düzeltme isteği" : "Komisyon sonucu"}
              </h2>
              <p className="text-sm">{app.latestDecision.reason}</p>
              {app.latestDecision.items.length > 0 && (
                <ul className="list-disc space-y-1 pl-5 text-sm">
                  {app.latestDecision.items.map((item, i) => <li key={i}>{item.note}</li>)}
                </ul>
              )}
            </section>
          )}

          {comparisons.data?.documentDifferences.length ? (
            <section aria-label="Başvuru ve belge farkları" className="space-y-2 rounded-xl border border-warning-border bg-warning-background p-4 text-foreground">
              {comparisons.data.documentDifferences.map((difference, index) => {
                const labels = { companyName: "firma adı", internshipStart: "başlangıç tarihi", internshipEnd: "bitiş tarihi", studentName: "ad soyad", studentNumber: "öğrenci numarası" };
                return <div key={`${difference.documentVersionId}:${difference.field}:${index}`} className="text-sm">
                  <p>Başvurudaki {labels[difference.field]} ({difference.applicationValue}) belgedekiyle ({difference.documentValue}) aynı değil. Gönderebilirsin, komisyon bu farkı görür.</p>
                  {(difference.field === "companyName" || difference.field === "internshipStart" || difference.field === "internshipEnd") && editable(app.status) && <Link className="mt-2" to={`/basvurular/${encodeURIComponent(id)}/duzenle`} navigate={navigate}>Bilgileri düzelt</Link>}
                  {(difference.field === "studentName" || difference.field === "studentNumber") && <p className="mt-1 font-medium">Doğru belgeyi yüklediğinden emin ol.</p>}
                </div>;
              })}
            </section>
          ) : null}

          <section className="space-y-4" aria-labelledby="documents-heading">
            <div>
              <h2 id="documents-heading" className="text-xl font-semibold text-foreground">Başvuru belgeleri</h2>
              <p className="mt-1 text-sm text-muted-foreground">Sürüm geçmişi korunur. Yeni yükleme önceki dosyanın üzerine yazmaz.</p>
            </div>

            {documentLoad.error ? (
              <Notice error={documentLoad.error}>
                <button type="button" className={secondary + " mt-3"} onClick={documentLoad.reload}>Belgeleri yeniden yükle</button>
              </Notice>
            ) : !documentLoad.data ? (
              <p role="status" className="rounded-xl bg-secondary p-4 text-sm text-muted-foreground">Belgeler yükleniyor…</p>
            ) : documentLoad.data.items.length === 0 ? (
              <p className="rounded-xl border border-border bg-secondary p-5 text-sm text-foreground">
                Henüz belge yüklenmedi. Sağdaki yükleme alanından başlayabilirsin.
              </p>
            ) : (
              <div className="space-y-3">
                {orderedDetailDocs.map(document => {
                  const current = document.versions.find(v => v.isCurrent) ?? document.versions[0];
                  const format = formatBadgeLabel(current);
                  const info = docIssueSummary(document, docFindings.get(document.documentId));
                  const checkHref = `/basvurular/${encodeURIComponent(id)}/belgeler/${encodeURIComponent(document.documentId)}`;
                  return (
                    <article key={document.documentId} className="rounded-xl border border-border bg-background p-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg bg-primary text-[13px] font-bold text-primary-foreground">
                            {format}
                          </span>
                          <div className="min-w-0">
                            <h3 className="text-base font-semibold text-foreground">{formatDocumentTypeLabel(document.applicationDocumentType)}</h3>
                            <p className={cn("text-[13px] font-semibold", info.toneClass)}>{info.badgeText}</p>
                          </div>
                        </div>
                        <Link to={checkHref} navigate={navigate}>Belgeyi incele</Link>
                      </div>

                      {document.versions.length === 0 ? (
                        <p className="mt-3 text-sm text-muted-foreground">Sürüm yok.</p>
                      ) : (
                        <ol className="mt-3 divide-y divide-border border-t border-border">
                          {document.versions.map(version => (
                            <li key={version.versionId} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                              <div className="min-w-0">
                                <p className="break-words text-sm font-semibold text-foreground">
                                  Sürüm {version.versionNumber}{version.isCurrent ? " · Güncel" : ""}
                                </p>
                                <p className="break-words text-[13px] text-muted-foreground">
                                  {version.fileNameSafe} · {new Intl.DateTimeFormat("tr-TR", { dateStyle: "short", timeStyle: "short" }).format(new Date(version.createdAt))}
                                </p>
                                <p className="text-[13px] text-foreground" role="status">
                                  Analiz: {analysisLabels[version.analysisStatus ?? ""] ?? "Başlatılmadı"}
                                </p>
                              </div>
                              <a
                                className={secondary + " shrink-0"}
                                href={"/api/v1/document-versions/" + encodeURIComponent(version.versionId) + "/download"}
                              >
                                Dosyayı indir
                              </a>
                            </li>
                          ))}
                        </ol>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        <aside className="min-w-0 space-y-5">
          <section className="space-y-4 rounded-xl border border-border bg-secondary p-5" aria-labelledby="next-action-heading">
            <h2 id="next-action-heading" className="text-lg font-semibold text-foreground">Sıradaki işlem</h2>
            {error !== null && (
              <Notice error={error}>
                {error instanceof ApiError && error.status === 409 && (
                  <button type="button" className={secondary + " mt-3"} onClick={() => { setError(null); load.reload(); }}>
                    Yeniden yükle
                  </button>
                )}
              </Notice>
            )}
            {editable(app.status) ? (
              <>
                <p className="text-sm leading-6 text-foreground">
                  {blockingCount > 0
                    ? `${blockingCount} kesin eksik gönderimi durduruyor. İlgili belgeyi açıp yeni sürüm yükle.`
                    : app.canSubmit
                      ? agg.hasError
                        ? "Başvuru gönderilebilir görünüyor, ancak belge bulguları şu an alınamadı."
                        : reviewCount > 0
                          ? `Kesin eksik yok; başvurunu komisyona gönderebilirsin. Ancak ${reviewCount} bulgu${reviewBreakdown ? ` (${reviewBreakdown})` : ""} inceleme bekliyor. Hatalı alanları göndermeden önce düzeltebilirsin.`
                          : "Kesin eksik yok. Başvurunu komisyona gönderebilirsin."
                      : "Zorunlu belgeleri yükle, analiz tamamlanınca başvurunu komisyona gönder."}
                </p>
                <div className="flex flex-wrap gap-2.5">
                  {app.canSubmit && (
                    <button type="button" className={primary} disabled={busy} onClick={() => { void action("submit"); }}>
                      Gönder
                    </button>
                  )}
                  <Link to={"/basvurular/" + encodeURIComponent(id) + "/duzenle"} navigate={navigate}>
                    Bilgileri düzenle
                  </Link>
                  <button type="button" className={secondary} onClick={() => setConfirm(true)}>
                    Başvuruyu iptal et
                  </button>
                </div>
                {confirm && (
                  <div role="group" aria-label="İptal onayı" className="space-y-3 rounded-lg border border-destructive-border bg-destructive-background p-4">
                    <p className="text-sm font-medium text-foreground">Başvuruyu iptal etmek istiyor musun? Bu işlem geri alınamaz.</p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={darkPrimary} disabled={busy} onClick={() => { void action("cancel"); }}>
                        Evet, iptal et
                      </button>
                      <button type="button" className={secondary} onClick={() => setConfirm(false)}>Vazgeç</button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <p className="text-sm leading-6 text-muted-foreground">
                Bu başvuru <strong className="text-foreground">{statusLabels[app.status] ?? app.status}</strong> durumunda. Sürümleri ve karar geçmişini bu ekrandan izleyebilirsin.
              </p>
            )}
          </section>

          {editable(app.status) && documentLoad.data && documentLoad.data.documentTypes.length > 0 && (
            <form
              id="yukle"
              className="space-y-4 rounded-xl border border-border bg-background p-5"
              onSubmit={event => { void uploadDocument(event); }}
            >
              <h2 className="text-lg font-semibold text-foreground">
                {documentLoad.data.items.some(document => document.applicationDocumentType === selectedType)
                  ? "Yeni sürüm yükle"
                  : "Belge yükle"}
              </h2>

              <Field label="Belge türü">
                <select className={inputClass} value={selectedType} onChange={event => setSelectedType(event.target.value)}>
                  {documentLoad.data.documentTypes.map(type => (
                    <option key={type.applicationDocumentType} value={type.applicationDocumentType}>
                      {formatDocumentTypeLabel(type.applicationDocumentType)}{type.required ? " · Zorunlu" : " · İsteğe bağlı"}
                    </option>
                  ))}
                </select>
              </Field>

              <div className="space-y-2">
                <span className="block text-sm font-semibold text-foreground">Dosya</span>
                <div className="relative flex min-h-11 flex-wrap items-center gap-3 rounded-lg border border-input bg-background px-3 py-2 focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-ring">
                  <input
                    ref={fileInput}
                    id="document-file-input"
                    type="file"
                    aria-label="Dosya"
                    accept={acceptAttr}
                    className="sr-only"
                    onChange={event => {
                      setSelectedFile(event.target.files?.[0] ?? null);
                      setUploadError(null);
                    }}
                  />
                  <label
                    htmlFor="document-file-input"
                    aria-hidden="true"
                    className="inline-flex min-h-11 shrink-0 cursor-pointer items-center rounded-md border border-border bg-secondary px-4 text-sm font-semibold text-foreground hover:bg-muted"
                  >
                    Dosya seç
                  </label>
                  <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
                    {selectedFile
                      ? `${selectedFile.name} · ${Math.max(1, Math.round(selectedFile.size / 1024))} KB`
                      : "Henüz dosya seçilmedi"}
                  </span>
                  {selectedFile && (
                    <button
                      type="button"
                      className="inline-flex min-h-11 shrink-0 cursor-pointer items-center rounded-md px-3 text-sm font-semibold text-foreground hover:bg-secondary"
                      onClick={() => {
                        setSelectedFile(null);
                        if (fileInput.current) fileInput.current.value = "";
                      }}
                    >
                      Temizle
                    </button>
                  )}
                </div>
                {activePolicy && (
                  <p className="text-[13px] text-muted-foreground">
                    Kabul edilen türler: {activePolicy.acceptedFormats.map(f => f.toUpperCase()).join(", ")}
                  </p>
                )}
              </div>

              {uploadError !== null && <Notice error={uploadError} />}
              <button className={darkPrimary + " w-full"} disabled={uploadBusy || !selectedFile}>
                {uploadBusy ? "Yükleniyor…" : "Dosyayı yükle ve analiz başlat"}
              </button>
            </form>
          )}
        </aside>
      </div>
    </div>
  );
}

export const internshipRoutes: readonly FeatureRoute[] = [
  { path: "/", access: ["student"], fullBleed: true, render: ctx => <Home {...ctx} /> },
  { path: "/profil", access: ["student"], render: ctx => <Profile {...ctx} /> },
  { path: "/basvurular/yeni", access: ["student"], render: ctx => <ApplicationForm key="new" {...ctx} /> },
  { path: "/basvurular/:applicationId/duzenle", access: ["student"], render: ctx => <ApplicationForm key={ctx.params.applicationId} {...ctx} /> },
  { path: "/basvurular/:applicationId", access: ["student"], fullBleed: true, render: ctx => <ApplicationDetail key={ctx.params.applicationId} {...ctx} /> },
];
