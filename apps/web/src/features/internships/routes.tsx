import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Application, DeadlineSummary, Page, StudentProfile } from "@stajz/contracts";
import type { FeatureRoute, PageContext } from "../../routing.js";

type Summary = Pick<Application, "id" | "status" | "termId" | "departmentId" | "internshipType" | "updatedAt" | "version"> & {
  companyName: string | null; blockingIssuesCount: number; aiWarningsCount: number;
};
type Detail = Application & { latestDecision?: { decisionType:string; reason:string; items:Array<{ note:string }> }; deadlineSummary: DeadlineSummary; canSubmit: boolean; documentsSummary: unknown[] };
type UploadedVersion = { versionId: string; versionNumber: number; fileNameSafe: string; mimeType: string; byteSize: number; scanStatus: string; isCurrent: boolean; analysisStatus?: string; activeJobId?: string; createdAt: string };
type ApplicationDocument = { documentId: string; applicationDocumentType: string; currentVersionId: string | null; versions: UploadedVersion[] };
type DocumentTypePolicy = { applicationDocumentType: string; required: boolean; acceptedFormats: Array<"pdf" | "jpeg" | "png" | "docx" | "xlsx"> };
type ApplicationDocuments = { items: ApplicationDocument[]; documentTypes: DocumentTypePolicy[] };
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
  return error instanceof Error && error instanceof ApiError ? error.message : "Bağlantı kurulamadı. Yeniden deneyin.";
}
function Notice({ error, children }: { error: unknown; children?: ReactNode }) {
  return <div role="alert" className="rounded-lg border border-destructive bg-destructive-background p-4 text-sm text-destructive">
    <p>{errorText(error)}</p>
    {error instanceof ApiError && error.status === 401 && <a className="mt-2 inline-block underline" href="/login">Giriş yap</a>}
    {children}
  </div>;
}
function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setData(null); setError(null);
    void request<T>(path).then(value => { if (active) setData(value); }).catch(cause => { if (active) setError(cause); });
    return () => { active = false; };
  }, [path, revision]);
  return { data, error, reload: () => setRevision(n => n + 1) };
}
const primary = "inline-flex min-h-11 items-center justify-center rounded-lg bg-accent px-5 py-3 font-semibold text-accent-foreground focus-visible:outline-2 disabled:opacity-50";
const secondary = "inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-4 py-2 font-semibold focus-visible:outline-2";
function Link({ to, navigate, children, dark = false }: { to: string; navigate: PageContext["navigate"]; children: ReactNode; dark?: boolean }) {
  return <a href={to} className={dark ? primary : secondary} style={dark ? { color: "var(--accent-foreground)" } : undefined} onClick={e => {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); navigate(to);
  }}>{children}</a>;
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
  TASLAK: "Taslak", GONDERILDI: "Gönderildi", ON_INCELEMEDE: "Ön incelemede",
  KOMISYON_INCELEMESINDE: "Komisyon incelemesinde", DUZELTME_ISTENDI: "Düzeltme istendi",
  ONAYLANDI: "Onaylandı", REDDEDILDI: "Reddedildi", IPTAL_EDILDI: "İptal edildi",
};
const typeLabel = (type: string) => type === "zorunlu_yaz" ? "Zorunlu yaz stajı" : type;
const editable = (status: string) => status === "TASLAK" || status === "DUZELTME_ISTENDI";
function dateLabel(date: string) {
  return new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(date + "T00:00:00Z"));
}
function Loading() { return <p role="status" className="p-4">Yükleniyor…</p>; }
function LoadError({ error, reload }: { error: unknown; reload: () => void }) {
  if (error instanceof ApiError && error.code === "STUDENT_PROFILE_MISSING") return <section role="status" className="space-y-3 rounded-xl border border-border p-6">
    <h1 className="text-2xl font-semibold">Öğrenci bilgileri henüz tanımlanmamış</h1>
    <p>Profilinizin tanımlanması için bölümünüzle iletişime geçin.</p>
  </section>;
  return <Notice error={error}><button type="button" className={secondary + " mt-3"} onClick={reload}>Yeniden dene</button></Notice>;
}
function Workflow({ status, exists }: { status: string | undefined; exists: boolean }) {
  const active = !exists ? 0 : status === "TASLAK" || status === "DUZELTME_ISTENDI" ? 1 :
    status === "GONDERILDI" || status === "ON_INCELEMEDE" ? 2 : status === "KOMISYON_INCELEMESINDE" ? 3 : 4;
  const steps = ["Bilgiler", "Belgeler", "Ön kontrol", "Komisyon", "Sonuç"];
  return <div className="mt-10">
    <div className="hidden sm:block">
      <svg aria-hidden="true" viewBox="0 0 1000 90" preserveAspectRatio="none" className="h-20 w-full">
        <defs><clipPath id="workflow-progress"><rect width={active === 0 ? 40 : 40 + 230 * active} height="90" /></clipPath></defs>
        <path d="M40 72 C125 72 165 15 270 15 S415 48 500 48 S645 78 730 78 S875 20 960 20"
          fill="none" stroke="var(--primary-foreground)" strokeOpacity=".25" strokeWidth="4" />
        <path d="M40 72 C125 72 165 15 270 15 S415 48 500 48 S645 78 730 78 S875 20 960 20"
          fill="none" stroke="var(--accent)" strokeWidth="4" clipPath="url(#workflow-progress)" />
        {[[40,72],[270,15],[500,48],[730,78],[960,20]].map(([x,y],i) =>
          <circle key={i} cx={x} cy={y} r={i === active ? 8 : 6} fill={i <= active ? "var(--accent)" : "var(--primary)"} stroke={i <= active ? "var(--accent)" : "var(--primary-foreground)"} strokeOpacity={i <= active ? 1 : .4} strokeWidth="3" />)}
      </svg>
      <ol aria-label="Başvuru yolu" className="relative h-6">
        {steps.map((step,i) => <li key={step} aria-current={i === active ? "step" : undefined}
          style={{ left: [4,27,50,73,96][i] + "%", transform: "translateX(-50%)" }}
          className={"absolute whitespace-nowrap text-center text-sm " + (i === active ? "font-bold text-white" : "text-white/75")}>{step}</li>)}
      </ol>
    </div>
    <div className="sm:hidden">
      <div aria-hidden="true" className="flex gap-1">{steps.map((s,i) => <span key={s} className={"h-1.5 flex-1 rounded-full " + (i <= active ? "bg-accent" : "bg-white/25")} />)}</div>
      <p className="mt-3 text-sm font-semibold">Şu an: {steps[active]}</p>
    </div>
  </div>;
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
  const latest = apps.data?.items.slice().sort((a,b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const detail = useLoad<Detail>(latest ? "/applications/" + latest.id : "/students/me/profile");
  if (profile.error || apps.error) return <LoadError error={profile.error ?? apps.error} reload={() => { profile.reload(); apps.reload(); }} />;
  if (!profile.data || !apps.data) return <Loading />;
  const deadline = latest && detail.data && "deadlineSummary" in detail.data ? detail.data.deadlineSummary : profile.data.deadlineSummary;
  const target = latest ? "/basvurular/" + latest.id : "/basvurular/yeni";
  return <div className="space-y-8">
    <section className="rounded-2xl bg-primary p-5 text-primary-foreground sm:p-10">
      <p className="text-accent">Merhaba {user?.displayName ?? "öğrenci"}</p>
      <div className="mt-3 flex flex-col items-start justify-between gap-6 md:flex-row md:items-end">
        <h1 className="max-w-2xl text-3xl font-semibold tracking-tight sm:text-5xl">
          {!latest ? "Staj başvurunu başlat" : editable(latest.status) ? "Başvuru bilgilerini tamamla" : statusLabels[latest.status]}
        </h1>
        <Link to={target} navigate={navigate} dark>{latest ? "Başvuruyu gör" : "Yeni başvuru"}</Link>
      </div>
      <Workflow status={latest?.status} exists={!!latest} />
    </section>
    <div className="grid gap-8 md:grid-cols-[1.4fr_1fr]">
      <section>
        <h2 className="text-2xl font-semibold">Belgelerin</h2>
        <p className="mt-3 text-muted-foreground">Belgelerini ilgili başvurunun ayrıntı ekranından yükleyebilir ve analiz durumunu izleyebilirsin.</p>
        <h2 className="mt-8 text-xl font-semibold">Başvuruların</h2>
        {apps.data.items.length === 0 ? <p className="mt-3 text-muted-foreground">Henüz başvurun yok.</p> :
          <ul className="mt-3 divide-y divide-border">{[...apps.data.items, ...extra].map(a => <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <span>{a.companyName ?? typeLabel(a.internshipType)} · {statusLabels[a.status]}</span>
            <Link to={"/basvurular/" + a.id} navigate={navigate}>Ayrıntı</Link>
          </li>)}</ul>}
        {moreError !== null && <Notice error={moreError} />}
        {cursor && <button className={secondary + " mt-3"} disabled={moreBusy} onClick={() => { void loadMore(); }}>Daha fazla göster</button>}
        <div className="mt-6 flex flex-wrap gap-3"><Link to="/profil" navigate={navigate}>Profilimi düzenle</Link>{latest && <Link to="/basvurular/yeni" navigate={navigate}>Yeni başvuru</Link>}</div>
      </section>
      <section className="space-y-5">
        <div className="rounded-2xl bg-primary p-6 text-primary-foreground">
          <h2 className="text-lg font-semibold">Son teslim tarihi</h2>
          <p className="mt-2 text-2xl font-semibold">{deadline?.isPublished && deadline.dueDate ? dateLabel(deadline.dueDate)  : "Henüz yayımlanmadı"}</p>
        </div>
        <div><h2 className="text-xl font-semibold">Sırada ne var?</h2>
          <p className="mt-2 text-muted-foreground">{!latest ? "Önce başvuru bilgilerini gir." : editable(latest.status) ? "Bilgilerini kontrol et ve zorunlu belgeleri başvuru ayrıntısına yükle." : "Başvurunun durumunu ayrıntılardan izle."}</p>
        </div>
      </section>
    </div>
  </div>;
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
  return <>{Object.entries(conflicts).map(([key, value]) => <div key={key} role="group" aria-label={labels[key]}
    className="space-y-2 rounded-lg border border-border p-3">
    <p>{labels[key]} başka bir yerde değişti. Güncel değer: {value || "Boş"}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={secondary} onClick={() => resolve(key, true)}>Güncel değeri kullan</button>
      <button type="button" className={secondary} onClick={() => resolve(key, false)}>Yazdığımı koru</button>
    </div>
  </div>)}</>;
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
      const result = await request<StudentProfile>("/students/me/profile", { method: "PATCH", headers: mutationHeaders(csrfToken),
        body: JSON.stringify({ phone: (phone ?? base.phone) || null, contactEmail: email ?? base.contactEmail, expectedVersion: base.version }) });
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
        { phone: latest.phone ?? "", email: latest.contactEmail });
      setFresh(latest); setPhone(merged.phone); setEmail(merged.email); setConflicts(overlap); setError(null); setSaved(false);
    } catch (cause) { setError(cause); }
  }
  if (load.error) return <LoadError error={load.error} reload={load.reload} />;
  if (!base) return <Loading />;
  return <section className="mx-auto max-w-xl space-y-5"><h1 className="text-3xl font-semibold">Öğrenci profili</h1>
    <p>{base.fullName} · {base.studentNumber}</p>
    <form onSubmit={e => { void save(e); }} className="space-y-4">
      <Field label="E-posta"><input className={inputClass} type="email" required value={email ?? base.contactEmail} onChange={e => { setEmail(e.target.value); setSaved(false); }} /></Field>
      <Field label="Telefon"><input className={inputClass} type="tel" value={phone ?? base.phone ?? ""} onChange={e => { setPhone(e.target.value); setSaved(false); }} /></Field>
      {error !== null && <Notice error={error}>{error instanceof ApiError && error.status === 409 && <button type="button" className={secondary + " mt-3"} onClick={() => { void refreshVersion(); }}>Güncel sürümü al</button>}</Notice>}
      {saved && <p role="status">Profil kaydedildi.</p>}
      <FieldConflicts conflicts={conflicts} labels={{ phone: "Telefon", email: "E-posta" }} resolve={resolve} />
      <button className={primary} disabled={busy || !!Object.keys(conflicts).length}>Kaydet</button>
    </form>
  </section>;
}
function ApplicationForm({ csrfToken, navigate, params }: PageContext) {
  const id = params.applicationId;
  const profile = useLoad<StudentProfile>("/students/me/profile");
  const load = useLoad<Application>(id ? "/applications/" + id : "/students/me/profile");
  const [name, setName] = useState<string | null>(null);
  const [internshipType, setInternshipType] = useState("");
  const [start, setStart] = useState<string | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Application | null>(null);
  const [conflicts, setConflicts] = useState<StringFields>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const key = useOperationKey();
  const app = fresh ?? (id && load.data && "status" in load.data ? load.data : null);
  function resolve(key: string, useLatest: boolean) {
    if (useLatest) {
      if (key === "name") setName(conflicts[key]!);
      if (key === "start") setStart(conflicts[key]!);
      if (key === "end") setEnd(conflicts[key]!);
    }
    setConflicts(old => { const next = { ...old }; delete next[key]; return next; });
  }
  async function save(e: FormEvent) {
    e.preventDefault(); if (!profile.data || Object.keys(conflicts).length) return;
    setBusy(true); setError(null);
    const companyName = name ?? app?.company?.name ?? "";
    const fields = { companyDraft: { ...(app?.company ?? {}), name: companyName }, plannedStartDate: (start ?? app?.plannedStartDate) || null,
      plannedEndDate: (end ?? app?.plannedEndDate) || null };
    const body = JSON.stringify(id ? { ...fields, expectedVersion: app?.version } :
      { ...fields, termId: profile.data.activeTermId, internshipType: internshipType || profile.data.internshipTypes?.[0] });
    try {
      const result = await request<Application>(id ? "/applications/" + id : "/applications", {
        method: id ? "PATCH" : "POST", headers: mutationHeaders(csrfToken, id ? undefined : key(body)), body });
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
        { name: latest.company?.name ?? "", start: latest.plannedStartDate ?? "", end: latest.plannedEndDate ?? "" });
      setFresh(latest); setName(merged.name); setStart(merged.start); setEnd(merged.end); setConflicts(overlap); setError(null);
    } catch (cause) { setError(cause); }
  }
  if (profile.error || load.error) return <LoadError error={profile.error ?? load.error} reload={() => { profile.reload(); load.reload(); }} />;
  if (!profile.data || !load.data) return <Loading />;
  return <section className="mx-auto max-w-xl space-y-5">
    <h1 className="text-3xl font-semibold">{id ? "Başvuru bilgilerini düzenle" : "Yeni başvuru"}</h1>
    {id && app && <p className="text-muted-foreground">{typeLabel(app.internshipType)}</p>}
    {!id && !profile.data.internshipTypes?.length && <p role="status">Bu dönem için başvuru türü henüz açılmadı.</p>}
    <form className="space-y-4" onSubmit={e => { void save(e); }}>
      {!id && !!profile.data.internshipTypes?.length && <Field label="Staj türü">
        <select className={inputClass} value={internshipType || profile.data.internshipTypes[0]} onChange={e => setInternshipType(e.target.value)}>
          {profile.data.internshipTypes.map(type => <option key={type} value={type}>{typeLabel(type)}</option>)}
        </select>
      </Field>}
      <Field label="Firma adı"><input className={inputClass} maxLength={200} value={name ?? app?.company?.name ?? ""} onChange={e => setName(e.target.value)} /></Field>
      <Field label="Başlangıç tarihi"><input className={inputClass} type="date" value={start ?? app?.plannedStartDate ?? ""} onChange={e => setStart(e.target.value)} /></Field>
      <Field label="Bitiş tarihi"><input className={inputClass} type="date" value={end ?? app?.plannedEndDate ?? ""} onChange={e => setEnd(e.target.value)} /></Field>
      {error !== null && <Notice error={error}>{id && error instanceof ApiError && error.status === 409 &&
        <button type="button" className={secondary + " mt-3"} onClick={() => { void refreshVersion(); }}>Güncel sürümü al</button>}</Notice>}
      <FieldConflicts conflicts={conflicts} labels={{ name: "Firma adı", start: "Başlangıç tarihi", end: "Bitiş tarihi" }} resolve={resolve} />
      <button className={primary} disabled={busy || !!Object.keys(conflicts).length || (!id && !profile.data.internshipTypes?.length)}>{busy ? "Kaydediliyor…" : "Taslağı kaydet"}</button>
    </form>
  </section>;
}
function ApplicationDetail({ csrfToken, navigate, params }: PageContext) {
  const id = params.applicationId ?? "";
  const load = useLoad<Detail>("/applications/" + id);
  const documentLoad = useLoad<ApplicationDocuments>("/applications/" + id + "/documents");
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
  const hasActiveAnalysis = documentLoad.data?.items.some(document => document.versions.some(version => version.analysisStatus === "queued" || version.analysisStatus === "running")) ?? false;
  useEffect(() => {
    if (!hasActiveAnalysis) return;
    const timer = window.setInterval(() => { documentLoad.reload(); load.reload(); }, 1600);
    return () => window.clearInterval(timer);
  }, [hasActiveAnalysis]);
  async function action(kind: "cancel" | "submit") {
    if (!load.data) return;
    setBusy(true); setError(null);
    const body = JSON.stringify({ expectedVersion: load.data.version });
    try {
      await request("/applications/" + id + "/" + kind, { method: "POST", headers: mutationHeaders(csrfToken, key(kind + body)), body });
      setConfirm(false); load.reload();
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
    const operation = JSON.stringify({ type: selectedType, documentId: existing?.documentId ?? null, name: selectedFile.name, size: selectedFile.size, modified: selectedFile.lastModified });
    try {
      const response = await fetch("/api/v1/applications/" + id + "/documents", { method: "POST", credentials: "include", cache: "no-store",
        headers: { "x-csrf-token": csrfToken ?? "", "idempotency-key": key(operation) }, body: form });
      if (!response.ok) {
        let message = "Dosya yüklenemedi."; let code: string | undefined;
        try { const payload = await response.json() as { error?: { message?: string; code?: string } }; message = payload.error?.message ?? message; code = payload.error?.code; } catch { /* Yanıt okunamadı. */ }
        throw new ApiError(response.status, message, code);
      }
      setSelectedFile(null);
      if (fileInput.current) fileInput.current.value = "";
      documentLoad.reload(); load.reload();
    } catch (cause) { setUploadError(cause); }
    finally { setUploadBusy(false); }
  }
  if (load.error) return <LoadError error={load.error} reload={load.reload} />;
  if (!load.data) return <Loading />;
  const app = load.data;
  return <section className="mx-auto max-w-2xl space-y-5">
    <h1 className="text-3xl font-semibold">Başvuru ayrıntısı</h1>
    <p className="font-semibold">{statusLabels[app.status]}</p>
    {app.latestDecision && <section className="space-y-2 rounded-xl border border-border bg-secondary p-4">
      <h2 className="text-lg font-semibold">{app.latestDecision.decisionType === "revision" ? "Düzeltme isteği" : "Komisyon sonucu"}</h2>
      <p>{app.latestDecision.reason}</p>
      {app.latestDecision.items.length > 0 && <ul className="list-disc pl-5">{app.latestDecision.items.map((item,i) => <li key={i}>{item.note}</li>)}</ul>}
    </section>}
    <dl className="space-y-3 rounded-xl border border-border p-5">
      <div><dt className="text-sm text-muted-foreground">Firma</dt><dd>{app.company?.name || "Girilmedi"}</dd></div>
      <div><dt className="text-sm text-muted-foreground">Başlangıç</dt><dd>{app.plannedStartDate ? dateLabel(app.plannedStartDate) : "Girilmedi"}</dd></div>
      <div><dt className="text-sm text-muted-foreground">Bitiş</dt><dd>{app.plannedEndDate ? dateLabel(app.plannedEndDate) : "Girilmedi"}</dd></div>
      <div><dt className="text-sm text-muted-foreground">Son teslim</dt><dd>{app.deadlineSummary.isPublished && app.deadlineSummary.dueDate ? dateLabel(app.deadlineSummary.dueDate) : "Henüz yayımlanmadı"}</dd></div>
    </dl>
    <section className="space-y-4" aria-labelledby="documents-heading">
      <div><h2 id="documents-heading" className="text-xl font-semibold">Başvuru belgeleri</h2><p className="mt-1 text-sm text-muted-foreground">Sürüm geçmişi korunur. Yeni yükleme önceki dosyanın üzerine yazmaz.</p></div>
      {documentLoad.error ? <Notice error={documentLoad.error}><button type="button" className={secondary + " mt-3"} onClick={documentLoad.reload}>Belgeleri yeniden yükle</button></Notice> : !documentLoad.data ? <Loading /> : <>
        {editable(app.status) && documentLoad.data.documentTypes.length > 0 && <form className="space-y-3 rounded-xl border border-border p-4" onSubmit={event => { void uploadDocument(event); }}>
          <h3 className="font-semibold">{documentLoad.data.items.some(document => document.applicationDocumentType === selectedType) ? "Yeni sürüm yükle" : "Belge yükle"}</h3>
          <Field label="Belge türü"><select className={inputClass} value={selectedType} onChange={event => setSelectedType(event.target.value)}>
            {documentLoad.data.documentTypes.map(type => <option key={type.applicationDocumentType} value={type.applicationDocumentType}>{type.applicationDocumentType}{type.required ? " · Zorunlu" : " · İsteğe bağlı"}</option>)}
          </select></Field>
          <Field label="Dosya"><input ref={fileInput} className={inputClass} type="file" required onChange={event => { setSelectedFile(event.target.files?.[0] ?? null); setUploadError(null); }}
            accept={documentLoad.data.documentTypes.find(type => type.applicationDocumentType === selectedType)?.acceptedFormats.map(format => format === "jpeg" ? ".jpg,.jpeg" : "." + format).join(",")} /></Field>
          {selectedFile && <p className="text-sm text-muted-foreground">Seçilen dosya: {selectedFile.name} · {(selectedFile.size / 1024).toFixed(0)} KB</p>}
          {uploadError !== null && <Notice error={uploadError} />}
          <button className={primary} disabled={uploadBusy || !selectedFile}>{uploadBusy ? "Yükleniyor…" : "Dosyayı yükle ve analiz başlat"}</button>
        </form>}
        {documentLoad.data.items.length === 0 ? <p className="rounded-lg bg-secondary p-4 text-sm">Henüz belge yüklenmedi.</p> : <div className="space-y-3">
          {documentLoad.data.items.map(document => <article key={document.documentId} className="rounded-xl border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">{document.applicationDocumentType}</h3>
              <Link to={"/basvurular/" + encodeURIComponent(id) + "/belgeler/" + encodeURIComponent(document.documentId)} navigate={navigate}>Belgeyi incele</Link>
            </div>
            {document.versions.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">Sürüm yok.</p> : <ol className="mt-3 space-y-3">
              {document.versions.map(version => <li key={version.versionId} className="flex flex-col gap-2 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0"><p className="break-words font-medium">Sürüm {version.versionNumber}{version.isCurrent ? " · Güncel" : ""}</p><p className="text-sm text-muted-foreground">{version.fileNameSafe} · {new Intl.DateTimeFormat("tr-TR", { dateStyle: "short", timeStyle: "short" }).format(new Date(version.createdAt))}</p>
                  <p className="text-sm" role="status">Analiz: {version.analysisStatus === "queued" ? "Kuyrukta" : version.analysisStatus === "running" ? "İnceleniyor" : version.analysisStatus === "completed" ? "Tamamlandı" : version.analysisStatus === "failed" ? "Teknik hata" : version.analysisStatus === "cancelled" ? "Durduruldu" : "Başlatılmadı"}</p>
                </div>
                <a className={secondary} href={"/api/v1/document-versions/" + encodeURIComponent(version.versionId) + "/download"}>Dosyayı indir</a>
              </li>)}
            </ol>}
          </article>)}
        </div>}
      </>}
    </section>
    {error !== null && <Notice error={error}>{error instanceof ApiError && error.status === 409 &&
      <button className={secondary + " mt-3"} onClick={() => { setError(null); load.reload(); }}>Yeniden yükle</button>}</Notice>}
    {editable(app.status) && <>
      <p className="text-muted-foreground">Zorunlu belgeleri yükle, analiz durumunu izle ve hazır olduğunda başvurunu gönder.</p>
      <div className="flex flex-wrap gap-3">
        <Link to={"/basvurular/" + id + "/duzenle"} navigate={navigate}>Bilgileri düzenle</Link>
        {app.canSubmit && <button className={primary} disabled={busy} onClick={() => { void action("submit"); }}>Gönder</button>}
        <button className={secondary} onClick={() => setConfirm(true)}>Başvuruyu iptal et</button>
      </div>
      {confirm && <div role="group" aria-label="İptal onayı" className="space-y-3 rounded-lg border border-border p-4">
        <p>Başvuruyu iptal etmek istiyor musun? Bu işlem geri alınamaz.</p>
        <div className="flex flex-wrap gap-3">
          <button className={primary} disabled={busy} onClick={() => { void action("cancel"); }}>Evet, iptal et</button>
          <button className={secondary} onClick={() => setConfirm(false)}>Vazgeç</button>
        </div>
      </div>}
    </>}
  </section>;
}
export const internshipRoutes: readonly FeatureRoute[] = [
  { path: "/", access: ["student"], render: ctx => <Home {...ctx} /> },
  { path: "/profil", access: ["student"], render: ctx => <Profile {...ctx} /> },
  { path: "/basvurular/yeni", access: ["student"], render: ctx => <ApplicationForm key="new" {...ctx} /> },
  { path: "/basvurular/:applicationId/duzenle", access: ["student"], render: ctx => <ApplicationForm key={ctx.params.applicationId} {...ctx} /> },
  { path: "/basvurular/:applicationId", access: ["student"], render: ctx => <ApplicationDetail key={ctx.params.applicationId} {...ctx} /> },
];
