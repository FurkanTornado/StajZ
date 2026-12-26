import { useEffect, useState, type FormEvent } from "react";
import { buttonVariants, cn } from "@stajz/ui";
import type { FeatureRoute, PageContext } from "../../routing.js";
import { api, ApiError, refreshNotifications } from "../notifications/api.js";
import { DocumentCheckWorkspace } from "../document-check/DocumentCheckWorkspace.js";
import { createHttpDocumentCheckClient } from "../document-check/client.js";
import type { DocumentFindingItem } from "../document-check/types.js";
import { commissionFormState } from "./form-state.js";

const labels: Record<string, string> = {
  GONDERILDI: "Gönderildi",
  ON_INCELEMEDE: "Ön incelemede",
  KOMISYON_INCELEMESINDE: "Karar bekliyor",
  DUZELTME_ISTENDI: "Düzeltme istendi",
  ONAYLANDI: "Onaylandı",
  REDDEDILDI: "Reddedildi",
  IPTAL_EDILDI: "İptal edildi",
  TASLAK: "Taslak",
};

const decisionLabels: Record<string, string> = {
  revision: "Düzeltme",
  approve: "Onay",
  reject: "Ret",
  cancel: "İptal",
};

const btn = buttonVariants({ variant: "outline" });
const primary = buttonVariants({ variant: "accent" });
const field = "min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring";

type Page = { departments: Array<{ id: string; name: string }>; items: Entry[]; nextCursor: string | null; hasMore: boolean };
type Entry = {
  id: string;
  status: string;
  studentDisplayName: string;
  studentNumber: string;
  departmentId: string;
  departmentName: string;
  companyName: string | null;
  submittedAt: string;
  version: number;
  currentDocumentCount: number;
  aiWarningsCount: number;
  uncertainCount: number;
  technicalErrorCount: number;
};
type Snapshot = { documentId: string; versionId: string };
type Detail = {
  id: string;
  status: string;
  version: number;
  studentSummary: { fullName: string; studentNumber: string } | null;
  company: { name?: string } | null;
  departmentId: string;
  documentsSummary: Array<{ documentId: string; currentVersionId: string; applicationDocumentType: string }>;
};
type ApplicationFindings = {
  documentDifferences: Array<{ field: "companyName" | "internshipStart" | "internshipEnd" | "studentName" | "studentNumber"; applicationValue: string; documentValue: string; documentVersionId: string }>;
};
type Decision = {
  decisionId: string;
  decisionType: string;
  reason: string;
  internalNote: string | null;
  actorDisplayName: string;
  createdAt: string;
  items: Array<{ note: string }>;
};
type Event = { id: string; transitionId: string; toStatus: string; actorRole: string; createdAt: string; reason: string | null };
type Item = { ruleId?: string; documentVersionId?: string; locationRef?: unknown; note: string };

const client = createHttpDocumentCheckClient();

function statusToneClass(status: string): string {
  if (status === "KOMISYON_INCELEMESINDE" || status === "GONDERILDI" || status === "ON_INCELEMEDE") {
    return "border-warning-border bg-warning-background text-warning";
  }
  if (status === "ONAYLANDI") return "border-success-border bg-success-background text-success";
  if (status === "DUZELTME_ISTENDI" || status === "REDDEDILDI") return "border-destructive-border bg-destructive-background text-destructive";
  return "border-border bg-secondary text-foreground";
}

function errorMessage(error: unknown): { text: string; unauthorized: boolean } {
  if (error instanceof ApiError && error.status === 401) {
    return { text: "Oturumunuz sona erdi. Yeniden giriş yapın.", unauthorized: true };
  }
  return { text: error instanceof Error ? error.message : "Veri yüklenemedi.", unauthorized: false };
}

function ErrorBanner({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const info = errorMessage(error);
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive-border bg-destructive-background px-4 py-3 text-sm text-destructive">
      <p className="font-medium">{info.text}</p>
      <div className="flex flex-wrap gap-2">
        {info.unauthorized && <a href="/login" className={buttonVariants({ variant: "default" })}>Giriş yap</a>}
        {!info.unauthorized && onRetry && <button type="button" className={btn} onClick={onRetry}>Yeniden dene</button>}
      </div>
    </div>
  );
}

function FilterToggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      className={cn(
        "relative inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3.5 text-sm font-semibold transition-colors select-none focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-ring",
        checked
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-foreground hover:bg-secondary",
      )}
    >
      <input
        type="checkbox"
        className="sr-only"
        checked={checked}
        onChange={e => onChange(e.target.checked)}
      />
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center rounded border text-[13px] leading-none font-bold",
          checked ? "border-accent bg-accent text-accent-foreground" : "border-muted-foreground bg-background",
        )}
      >
        {checked ? "✓" : ""}
      </span>
      <span>{label}</span>
    </label>
  );
}

function CommissionHome({ navigate, user }: PageContext) {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setPage(null);
    setError(null);
    void api<Page>("/commission/applications?limit=20")
      .then(p => { if (live) setPage(p); })
      .catch(e => { if (live) setError(e); });
    return () => { live = false; };
  }, [reload]);

  const items = page?.items ?? [];
  const waitingCount = items.filter(i => i.status === "KOMISYON_INCELEMESINDE").length;
  const aiCount = items.filter(i => i.aiWarningsCount > 0).length;
  const uncertainCount = items.filter(i => i.uncertainCount > 0).length;
  const techCount = items.filter(i => i.technicalErrorCount > 0).length;
  const prefix = page?.hasMore ? "≥" : "";
  const priorityItems = items
    .filter(i => i.status === "KOMISYON_INCELEMESINDE" || i.status === "GONDERILDI" || i.status === "ON_INCELEMEDE")
    .slice(0, 6);

  return (
    <div>
      <section className="bg-primary text-primary-foreground" aria-labelledby="commission-home-title">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-start justify-between gap-4 px-4 py-6 sm:flex-row sm:items-end sm:px-8 sm:py-7">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-accent">
              Komisyon alanı{user?.displayName ? ` · ${user.displayName}` : ""}
            </p>
            <h1 id="commission-home-title" className="mt-1.5 text-2xl font-semibold tracking-tight sm:text-4xl">
              {!page
                ? "Komisyon ana sayfası"
                : waitingCount > 0
                  ? `${prefix}${waitingCount} başvuru karar bekliyor`
                  : "Karar bekleyen başvuru yok"}
            </h1>
            {page && page.departments.length > 0 && (
              <p className="mt-1.5 text-sm text-white/80">
                Bölümler: {page.departments.map(d => d.name).join(", ")}
              </p>
            )}
          </div>
          <button type="button" className={primary} onClick={() => navigate("/komisyon")}>
            Kuyruğu aç
          </button>
        </div>
      </section>

      <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-8">
        {error !== null ? (
          <ErrorBanner error={error} onRetry={() => setReload(n => n + 1)} />
        ) : !page ? (
          <p role="status" className="rounded-xl border border-border bg-secondary px-4 py-3 text-sm text-foreground">
            Bekleyen başvurular yükleniyor…
          </p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {([
                { label: "Karar bekliyor", value: `${prefix}${waitingCount}`, href: "/komisyon?status=KOMISYON_INCELEMESINDE", accent: waitingCount > 0 ? "text-warning" : "text-foreground" },
                { label: "Uyarılı", value: `${prefix}${aiCount}`, href: "/komisyon?hasAiWarning=true", accent: aiCount > 0 ? "text-warning" : "text-foreground" },
                { label: "Belirsiz bulgulu", value: `${prefix}${uncertainCount}`, href: "/komisyon?hasUncertain=true", accent: uncertainCount > 0 ? "text-warning" : "text-foreground" },
                { label: "Teknik hatalı", value: `${prefix}${techCount}`, href: "/komisyon?hasTechnicalError=true", accent: techCount > 0 ? "text-destructive" : "text-foreground" },
              ] as const).map(card => (
                <a
                  key={card.label}
                  href={card.href}
                  onClick={e => {
                    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    navigate(card.href);
                  }}
                  className="flex min-h-11 flex-col justify-between rounded-xl border border-border bg-background p-4 transition-colors hover:bg-secondary focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <span className="text-[13px] font-semibold text-muted-foreground">{card.label}</span>
                  <span className={cn("mt-2 text-3xl font-bold tracking-tight tabular-nums", card.accent)}>{card.value}</span>
                </a>
              ))}
            </div>
            {page.hasMore && (
              <p className="text-[13px] text-muted-foreground">
                Özet sayılar ilk {page.items.length} başvuru üzerinden hesaplandı; tamamı için kuyruğu açın.
              </p>
            )}

            <section className="space-y-3" aria-labelledby="commission-pending-title">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="commission-pending-title" className="text-lg font-semibold text-foreground">İnceleme bekleyenler</h2>
                <button type="button" className={btn} onClick={() => navigate("/komisyon")}>Tüm kuyruk</button>
              </div>
              {priorityItems.length === 0 ? (
                <p className="rounded-xl border border-border bg-secondary p-4 text-sm text-muted-foreground">
                  Şu an bekleyen başvuru bulunmuyor. Geçmiş kararları kuyrukta görebilirsiniz.
                </p>
              ) : (
                <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-background">
                  {priorityItems.map(i => (
                    <li key={i.id} className="grid gap-3 px-4 py-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] md:items-center">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-foreground">
                          {i.studentDisplayName} · {i.studentNumber}
                        </p>
                        <p className="truncate text-[13px] text-muted-foreground">
                          {i.companyName ?? "Firma belirtilmedi"} · {i.departmentName}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[13px]">
                        <span className={cn("inline-flex items-center rounded-md border px-2 py-0.5 font-semibold", statusToneClass(i.status))}>
                          {labels[i.status] ?? i.status}
                        </span>
                        <span className="text-muted-foreground">
                          {i.currentDocumentCount} belge
                          {i.aiWarningsCount > 0 ? ` · ${i.aiWarningsCount} uyarı` : ""}
                          {i.uncertainCount > 0 ? ` · ${i.uncertainCount} belirsiz` : ""}
                          {i.technicalErrorCount > 0 ? ` · ${i.technicalErrorCount} teknik hata` : ""}
                        </span>
                      </div>
                      <button type="button" className={btn} onClick={() => navigate("/komisyon/" + i.id)}>
                        İncele
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}

function readInitialQueueFilters() {
  if (typeof window === "undefined") {
    return { status: "", department: "", flags: { hasAiWarning: false, hasUncertain: false, hasTechnicalError: false } };
  }
  const params = new URLSearchParams(window.location.search);
  return {
    status: params.get("status") ?? "",
    department: params.get("departmentId") ?? "",
    flags: {
      hasAiWarning: params.get("hasAiWarning") === "true",
      hasUncertain: params.get("hasUncertain") === "true",
      hasTechnicalError: params.get("hasTechnicalError") === "true",
    },
  };
}

function Queue({ navigate }: PageContext) {
  const [initial] = useState(readInitialQueueFilters);
  const [status, setStatus] = useState(initial.status);
  const [department, setDepartment] = useState(initial.department);
  const [flags, setFlags] = useState(initial.flags);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);

  const query = new URLSearchParams();
  if (status) query.set("status", status);
  if (department) query.set("departmentId", department);
  for (const [key, value] of Object.entries(flags)) if (value) query.set(key, "true");
  const qs = query.toString();

  useEffect(() => {
    let live = true;
    setPage(null);
    setError(null);
    void api<Page>("/commission/applications?" + qs)
      .then(p => { if (live) setPage(p); })
      .catch(e => { if (live) setError(e); });
    return () => { live = false; };
  }, [qs, reload]);

  async function more() {
    if (!page?.nextCursor) return;
    try {
      const next = await api<Page>("/commission/applications?" + qs + "&cursor=" + page.nextCursor);
      setPage({ ...next, items: [...page.items, ...next.items] });
    } catch (e) { setError(e); }
  }

  const hasActiveFilter = status !== "" || department !== "" || flags.hasAiWarning || flags.hasUncertain || flags.hasTechnicalError;

  return (
    <section className="space-y-4" aria-labelledby="queue-title">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 id="queue-title" className="text-2xl font-semibold tracking-tight sm:text-3xl">Komisyon başvuruları</h1>
          <p className="mt-1 text-sm text-muted-foreground">Karar bekleyen başvurular listenin üstünde gösterilir.</p>
        </div>
        {hasActiveFilter && (
          <button
            type="button"
            className={btn}
            onClick={() => {
              setStatus("");
              setDepartment("");
              setFlags({ hasAiWarning: false, hasUncertain: false, hasTechnicalError: false });
            }}
          >
            Süzgeçleri temizle
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-secondary p-3.5">
        <label className="min-w-[11rem] flex-1 space-y-1 sm:flex-none">
          <span className="text-[13px] font-semibold text-foreground">Durum</span>
          <select aria-label="Durum" className={field} value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">Tümü</option>
            {Object.entries(labels).filter(([k]) => k !== "TASLAK").map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </label>
        <label className="min-w-[11rem] flex-1 space-y-1 sm:flex-none">
          <span className="text-[13px] font-semibold text-foreground">Bölüm</span>
          <select aria-label="Bölüm" className={field} value={department} onChange={e => setDepartment(e.target.value)}>
            <option value="">Atanan bölümler</option>
            {(page?.departments ?? []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <FilterToggle label="Uyarı" checked={flags.hasAiWarning} onChange={v => setFlags(f => ({ ...f, hasAiWarning: v }))} />
          <FilterToggle label="Belirsiz" checked={flags.hasUncertain} onChange={v => setFlags(f => ({ ...f, hasUncertain: v }))} />
          <FilterToggle label="Teknik hata" checked={flags.hasTechnicalError} onChange={v => setFlags(f => ({ ...f, hasTechnicalError: v }))} />
        </div>
      </div>

      {error !== null && <ErrorBanner error={error} onRetry={() => setReload(n => n + 1)} />}
      {!page && error === null && <p role="status" className="rounded-xl bg-secondary px-4 py-3 text-sm">Yükleniyor…</p>}
      {page?.items.length === 0 && (
        <p className="rounded-xl border border-border bg-secondary px-4 py-5 text-sm text-muted-foreground">
          Seçili süzgeçlere uygun başvuru bulunamadı.
        </p>
      )}
      {page && page.items.length > 0 && (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-background">
          {page.items.map(i => (
            <li key={i.id} className="grid gap-3 px-4 py-3.5 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] md:items-center">
              <div className="min-w-0">
                <h2 className="truncate text-base font-semibold text-foreground">
                  {i.studentDisplayName} · {i.studentNumber}
                </h2>
                <p className="truncate text-sm text-muted-foreground">
                  {i.companyName ?? "Firma belirtilmedi"} · Bölüm: {i.departmentName}
                </p>
              </div>
              <div className="space-y-1 text-[13px]">
                <span className={cn("inline-flex items-center rounded-md border px-2 py-0.5 font-semibold", statusToneClass(i.status))}>
                  {labels[i.status] ?? i.status}
                </span>
                <p className="text-muted-foreground">
                  {i.currentDocumentCount} belge · uyarı {i.aiWarningsCount} · Belirsiz {i.uncertainCount} · Teknik hata {i.technicalErrorCount}
                </p>
              </div>
              <button type="button" className={btn + " justify-self-start md:justify-self-end"} onClick={() => navigate("/komisyon/" + i.id)}>
                Başvuruyu incele
              </button>
            </li>
          ))}
        </ul>
      )}
      {page?.hasMore && <button type="button" className={btn} onClick={() => void more()}>Daha fazla</button>}
    </section>
  );
}

function Review({ params, csrfToken, navigate }: PageContext) {
  const id = params.applicationId ?? "";
  const [detail, setDetail] = useState<Detail | null>(null);
  const [findings, setFindings] = useState<ApplicationFindings | null>(null);
  const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>([]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [doc, setDoc] = useState("");
  const [kind, setKind] = useState<"revision" | "approve" | "reject" | "cancel">("revision");
  const [reason, setReason] = useState("");
  const [internal, setInternal] = useState("");
  const [items, setItems] = useState<Item[]>([{ note: "" }]);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [operation, setOperation] = useState<{ signature: string; key: string } | null>(null);

  useEffect(() => {
    void api<{ departments: Array<{ id: string; name: string }> }>("/knowledge/scopes")
      .then(d => setDepartments(d.departments))
      .catch(() => undefined);
  }, []);

  async function load() {
    const [d, f, h, e] = await Promise.all([
      api<Detail>("/applications/" + id),
      api<ApplicationFindings>("/applications/" + id + "/findings"),
      api<{ items: Decision[] }>("/commission/applications/" + id + "/decisions"),
      api<{ items: Event[] }>("/applications/" + id + "/events"),
    ]);
    setDetail(d);
    setFindings(f);
    setDecisions(h.items);
    setEvents(e.items);
    setKind(old => commissionFormState(d.status, old, [], []).kind);
    setItems(old => commissionFormState(d.status, "revision", old, d.documentsSummary.map(x => x.currentVersionId)).items);
    setDoc(old => (d.documentsSummary.some(x => x.documentId === old) ? old : d.documentsSummary[0]?.documentId ?? ""));
  }

  useEffect(() => { void load().catch(e => setError(e)); }, [id]);

  useEffect(() => {
    if (!detail || !["GONDERILDI", "ON_INCELEMEDE"].includes(detail.status)) return;
    const timer = window.setInterval(() => { void load().catch(() => undefined); }, 3000);
    return () => clearInterval(timer);
  }, [id, detail?.status]);

  async function refresh() {
    try {
      await load();
      setConflict(false);
      setError(null);
      setConfirm(false);
      setOperation(null);
    } catch (e) { setError(e); }
  }

  function addFinding(f: DocumentFindingItem, versionId: string) {
    if (!canDecide) return;
    setKind("revision");
    const item = { ruleId: f.ruleId, documentVersionId: versionId, locationRef: f.location, note: f.recommendedAction || f.summary };
    setItems(old => [...old.filter(i => i.note.trim() || i.ruleId), item]);
    document.getElementById("karar")?.scrollIntoView({ block: "start" });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!detail || busy) return;
    if (kind !== "revision" && !confirm) { setConfirm(true); return; }
    const docs: Snapshot[] = detail.documentsSummary.map(d => ({ documentId: d.documentId, versionId: d.currentVersionId }));
    const base = { expectedVersion: detail.version, internalNote: internal || undefined };
    const body = kind === "cancel"
      ? { ...base, reason }
      : kind === "revision"
        ? { ...base, expectedDocumentVersions: docs, reason, items }
        : { ...base, expectedDocumentVersions: docs, decision: kind, reason: reason || undefined };
    const signature = JSON.stringify(body) + kind;
    const key = operation?.signature === signature ? operation.key : crypto.randomUUID();
    setOperation({ signature, key });
    setBusy(true);
    setError(null);
    try {
      const path = kind === "revision" ? "request-revision" : kind === "cancel" ? "cancel" : "decision";
      await api("/commission/applications/" + id + "/" + path, csrfToken, body, "POST", key);
      refreshNotifications();
      navigate("/komisyon");
    } catch (e) {
      setError(e);
      if (e instanceof ApiError && e.status === 409) { setConflict(true); setConfirm(false); }
    } finally { setBusy(false); }
  }

  if (!detail) {
    return error !== null
      ? <ErrorBanner error={error} onRetry={() => void refresh()} />
      : <p role="status" className="rounded-xl bg-secondary px-4 py-3 text-sm">Başvuru yükleniyor…</p>;
  }

  const canDecide = detail.status === "KOMISYON_INCELEMESINDE";
  const canCancel = canDecide || detail.status === "DUZELTME_ISTENDI";
  const deptName = departments.find(d => d.id === detail.departmentId)?.name ?? detail.departmentId;

  return (
    <section className="min-w-0 space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-background px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <button type="button" className={btn} onClick={() => navigate("/komisyon")}>Kuyruğa dön</button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">
                {detail.studentSummary?.fullName ?? "Başvuru incelemesi"} · {detail.studentSummary?.studentNumber ?? ""}
              </h1>
              <span className={cn("inline-flex items-center rounded-md border px-2 py-0.5 text-[13px] font-semibold", statusToneClass(detail.status))}>
                {labels[detail.status] ?? detail.status}
              </span>
            </div>
            <p className="truncate text-[13px] text-muted-foreground">
              {detail.company?.name ?? "Firma belirtilmedi"} · Bölüm: {deptName}
            </p>
          </div>
        </div>
      </header>

      {doc && (
        <DocumentCheckWorkspace
          key={doc}
          applicationId={id}
          documentId={doc}
          client={client}
          csrfToken={csrfToken}
          readOnly
          backHref="/komisyon"
          backLabel="Komisyon kuyruğu"
          onNavigate={navigate}
          onSelectDocument={setDoc}
          {...(canDecide ? { onRevisionFinding: addFinding } : {})}
        />
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(20rem,1fr)]">
        <section id="karar" className="space-y-4 rounded-xl border border-border bg-background p-4 sm:p-5">
          <h2 className="text-lg font-semibold text-foreground">Komisyon kararı</h2>
          {findings?.documentDifferences.length ? (
            <section aria-label="Başvuru ve belge farkları" className="space-y-2 rounded-lg border border-warning-border bg-warning-background p-3 text-foreground">
              {findings.documentDifferences.map((difference, index) => {
                const fieldLabels = { companyName: "firma adı", internshipStart: "başlangıç tarihi", internshipEnd: "bitiş tarihi", studentName: "ad soyad", studentNumber: "öğrenci numarası" };
                return <p key={`${difference.documentVersionId}:${difference.field}:${index}`} className="text-sm">
                  Başvurudaki {fieldLabels[difference.field]} ({difference.applicationValue}) belgedekiyle ({difference.documentValue}) aynı değil.
                </p>;
              })}
            </section>
          ) : null}
          {canCancel ? (
            <form className="space-y-3.5" onSubmit={e => void submit(e)}>
              <fieldset className="flex flex-wrap gap-2">
                <legend className="mb-1.5 text-[13px] font-semibold text-foreground">İşlem seçin</legend>
                {([["revision", "Düzeltme iste"], ["approve", "Onayla"], ["reject", "Reddet"], ["cancel", "İptal et"]] as const)
                  .filter(([k]) => canDecide || k === "cancel")
                  .map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={kind === k}
                      className={kind === k ? primary : btn}
                      onClick={() => { setKind(k); setConfirm(false); }}
                    >
                      {label}
                    </button>
                  ))}
              </fieldset>

              <label className="block space-y-1 text-sm font-semibold">
                <span>Gerekçe</span>
                <textarea
                  className={field}
                  rows={2}
                  value={reason}
                  maxLength={1000}
                  required={kind !== "approve"}
                  onChange={e => { setReason(e.target.value); setConfirm(false); }}
                />
              </label>

              {kind === "revision" && (
                <div className="space-y-2.5">
                  <h3 className="text-sm font-semibold text-foreground">Düzeltme maddeleri</h3>
                  {items.map((item, i) => (
                    <div key={i} className="space-y-2 rounded-lg border border-border bg-secondary/40 p-3">
                      {item.ruleId && <p className="text-[13px] font-semibold text-muted-foreground">{item.ruleId}</p>}
                      <label className="block">
                        <span className="sr-only">Madde {i + 1}</span>
                        <textarea
                          className={field}
                          rows={2}
                          required
                          maxLength={1000}
                          value={item.note}
                          onChange={e => setItems(old => old.map((v, j) => (i === j ? { ...v, note: e.target.value } : v)))}
                        />
                      </label>
                      <button type="button" className={btn} onClick={() => setItems(old => old.filter((_, j) => j !== i))}>
                        Maddeyi kaldır
                      </button>
                    </div>
                  ))}
                  <button type="button" className={btn} onClick={() => setItems(old => [...old, { note: "" }])}>
                    Madde ekle
                  </button>
                </div>
              )}

              <label className="block space-y-1 text-sm font-semibold">
                <span>İç not · yalnız komisyon</span>
                <textarea
                  className={field}
                  rows={2}
                  maxLength={1000}
                  value={internal}
                  onChange={e => { setInternal(e.target.value); setConfirm(false); }}
                />
              </label>

              {error !== null && <ErrorBanner error={error} />}
              {conflict && (
                <button type="button" className={btn} onClick={() => void refresh()}>
                  Güncel veriyi yükle
                </button>
              )}
              {confirm && (
                <p role="status" className="rounded-lg border border-warning-border bg-warning-background px-3 py-2 text-sm font-medium text-warning">
                  Bu kararı kaydetmek istediğinizi doğrulayın.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <button type="submit" className={primary} disabled={busy || conflict || (kind === "revision" && !items.length)}>
                  {confirm ? "Kararı doğrula" : "İşlemi kaydet"}
                </button>
                {confirm && <button type="button" className={btn} onClick={() => setConfirm(false)}>Vazgeç</button>}
              </div>
            </form>
          ) : (
            <p className="text-sm text-muted-foreground">Bu durumda karar verilemez.</p>
          )}
        </section>

        <div className="space-y-4">
          <section className="space-y-2.5 rounded-xl border border-border bg-background p-4 sm:p-5">
            <h2 className="text-lg font-semibold text-foreground">Karar geçmişi</h2>
            {decisions.length === 0 ? (
              <p className="text-sm text-muted-foreground">Henüz karar kaydedilmedi.</p>
            ) : (
              decisions.map(d => (
                <article key={d.decisionId} className="space-y-1 rounded-lg border border-border bg-secondary/40 p-3 text-sm">
                  <p className="font-semibold text-foreground">
                    {decisionLabels[d.decisionType] ?? d.decisionType} · {d.actorDisplayName}
                  </p>
                  <p>{d.reason}</p>
                  {d.internalNote && <p className="text-[13px] text-muted-foreground">İç not: {d.internalNote}</p>}
                  {d.items.length > 0 && (
                    <ul className="list-disc pl-5 text-[13px]">
                      {d.items.map((i, n) => <li key={n}>{i.note}</li>)}
                    </ul>
                  )}
                </article>
              ))
            )}
          </section>

          <section className="space-y-2 rounded-xl border border-border bg-background p-4 sm:p-5">
            <h2 className="text-lg font-semibold text-foreground">Durum geçmişi</h2>
            <ol className="divide-y divide-border text-sm">
              {events.map(e => (
                <li key={e.id} className="py-2">
                  <span className="font-semibold">{labels[e.toStatus] ?? e.toStatus}</span>
                  {" · "}
                  <span className="text-muted-foreground">
                    {e.actorRole === "system" ? "Sistem" : e.actorRole === "commission" ? "Komisyon" : "Öğrenci"}
                    {" · "}
                    {new Date(e.createdAt).toLocaleString("tr-TR")}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </div>
    </section>
  );
}

export const commissionRoutes: readonly FeatureRoute[] = [
  { path: "/", access: ["commission"], fullBleed: true, render: ctx => <CommissionHome {...ctx} /> },
  { path: "/komisyon", access: ["commission"], navLabel: "Komisyon", render: ctx => <Queue {...ctx} /> },
  { path: "/komisyon/:applicationId", access: ["commission"], render: ctx => <Review key={ctx.params.applicationId} {...ctx} /> },
];
