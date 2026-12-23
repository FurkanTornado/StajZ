import { commissionFormState } from "./form-state.js";
import { useEffect, useState, type FormEvent } from "react";
import type { FeatureRoute, PageContext } from "../../routing.js";
import { api, ApiError, refreshNotifications } from "../notifications/api.js";
import { DocumentCheckWorkspace } from "../document-check/DocumentCheckWorkspace.js";
import { createHttpDocumentCheckClient } from "../document-check/client.js";
import type { DocumentFindingItem } from "../document-check/types.js";

const labels: Record<string,string> = { GONDERILDI:"Gönderildi",ON_INCELEMEDE:"Ön incelemede",
  KOMISYON_INCELEMESINDE:"Karar bekliyor",DUZELTME_ISTENDI:"Düzeltme istendi",ONAYLANDI:"Onaylandı",REDDEDILDI:"Reddedildi",IPTAL_EDILDI:"İptal edildi",TASLAK:"Taslak" };
const btn = "min-h-11 rounded-lg border border-border px-4 py-2 font-semibold hover:bg-secondary focus-visible:outline-2 disabled:opacity-50";
const primary = "min-h-11 rounded-lg bg-accent px-4 py-2 font-semibold text-accent-foreground disabled:opacity-50";
const field = "min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2";
type Page = { departments:Array<{ id:string; name:string }>; items:Entry[]; nextCursor:string|null; hasMore:boolean };
type Entry = { id:string; status:string; studentDisplayName:string; studentNumber:string; departmentId:string; departmentName:string; companyName:string|null;
  submittedAt:string; version:number; currentDocumentCount:number; aiWarningsCount:number; uncertainCount:number; technicalErrorCount:number };
type Snapshot = { documentId:string; versionId:string };
type Detail = { id:string; status:string; version:number; studentSummary:{ fullName:string; studentNumber:string }|null;
  company:{ name?:string }|null; departmentId:string; documentsSummary:Array<{ documentId:string; currentVersionId:string; applicationDocumentType:string }> };
type Decision = { decisionId:string; decisionType:string; reason:string; internalNote:string|null; actorDisplayName:string; createdAt:string; items:Array<{ note:string }> };
type Event = { id:string; transitionId:string; toStatus:string; actorRole:string; createdAt:string; reason:string|null };
type Item = { ruleId?:string; documentVersionId?:string; locationRef?:unknown; note:string };
const client = createHttpDocumentCheckClient();

function Queue({ navigate }: PageContext) {
  const [status,setStatus] = useState("");
  const [department,setDepartment] = useState("");
  const [flags,setFlags] = useState({ hasAiWarning:false,hasUncertain:false,hasTechnicalError:false });
  const [page,setPage] = useState<Page|null>(null);
  const [error,setError] = useState("");
  const [reload,setReload] = useState(0);
  const query = new URLSearchParams();
  if (status) query.set("status",status);
  if (department) query.set("departmentId",department);
  for (const [key,value] of Object.entries(flags)) if (value) query.set(key,"true");
  const qs = query.toString();
  useEffect(() => {
    let live = true; setPage(null); setError("");
    void api<Page>("/commission/applications?"+qs).then(p => { if (live) setPage(p); }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  },[qs,reload]);
  async function more() {
    if (!page?.nextCursor) return;
    try {
      const next = await api<Page>("/commission/applications?"+qs+"&cursor="+page.nextCursor);
      setPage({ ...next,items:[...page.items,...next.items] });
    } catch (e) { setError(e instanceof Error ? e.message : "Liste yüklenemedi."); }
  }
  return <section className="space-y-5">
    <h1 className="text-3xl font-semibold">Komisyon başvuruları</h1>
    <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border p-4">
      <label className="space-y-1"><span className="text-sm">Durum</span><select aria-label="Durum" className={field} value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">Tümü</option>{Object.entries(labels).filter(([k]) => k !== "TASLAK").map(([k,v]) => <option key={k} value={k}>{v}</option>)}
      </select></label>
      <label className="space-y-1"><span className="text-sm">Bölüm</span><select aria-label="Bölüm" className={field} value={department} onChange={e => setDepartment(e.target.value)}>
        <option value="">Atanan bölümler</option>{(page?.departments ?? []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select></label>
      {([["hasAiWarning","AI uyarısı"],["hasUncertain","Belirsiz"],["hasTechnicalError","Teknik hata"]] as const).map(([key,label]) =>
        <label key={key} className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={flags[key]} onChange={e => setFlags(f => ({ ...f,[key]:e.target.checked }))}/>{label}</label>)}
    </div>
    {error && <p role="alert" className="text-destructive">{error} <button className={btn} onClick={() => setReload(n => n+1)}>Yeniden dene</button></p>}
    {!page && !error && <p role="status">Yükleniyor…</p>}
    {page?.items.length === 0 && <p>Başvuru bulunamadı.</p>}
    <ul className="space-y-3">{page?.items.map(i => <li key={i.id} className="rounded-xl border border-border bg-background p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-lg font-semibold">{i.studentDisplayName} · {i.studentNumber}</h2>
          <p>{i.companyName ?? "Firma belirtilmedi"} · {labels[i.status] ?? i.status}</p>
          <p className="break-all text-sm text-muted-foreground">Bölüm: {i.departmentName}</p>
          <p className="text-sm text-muted-foreground">{i.currentDocumentCount} belge · AI uyarısı {i.aiWarningsCount} · Belirsiz {i.uncertainCount} · Teknik hata {i.technicalErrorCount}</p>
        </div>
        <button className={btn} onClick={() => navigate("/komisyon/"+i.id)}>Başvuruyu incele</button>
      </div>
    </li>)}</ul>
    {page?.hasMore && <button className={btn} onClick={() => void more()}>Daha fazla</button>}
  </section>;
}

function Review({ params,csrfToken,navigate }: PageContext) {
  const id = params.applicationId ?? "";
  const [detail,setDetail] = useState<Detail|null>(null);
  const [departments,setDepartments] = useState<Array<{id:string;name:string}>>([]);
  useEffect(() => {
    void api<{departments:Array<{id:string;name:string}>}>("/knowledge/scopes")
      .then(d => setDepartments(d.departments)).catch(() => undefined);
  },[]);
  const [decisions,setDecisions] = useState<Decision[]>([]);
  const [events,setEvents] = useState<Event[]>([]);
  const [doc,setDoc] = useState("");
  const [kind,setKind] = useState<"revision"|"approve"|"reject"|"cancel">("revision");
  const [reason,setReason] = useState("");
  const [internal,setInternal] = useState("");
  const [items,setItems] = useState<Item[]>([{ note:"" }]);
  const [confirm,setConfirm] = useState(false);
  const [error,setError] = useState("");
  const [conflict,setConflict] = useState(false);
  const [busy,setBusy] = useState(false);
  const [operation,setOperation] = useState<{ signature:string; key:string }|null>(null);
  async function load() {
    const [d,h,e] = await Promise.all([api<Detail>("/applications/"+id),api<{items:Decision[]}>("/commission/applications/"+id+"/decisions"),
      api<{items:Event[]}>("/applications/"+id+"/events")]);
    setDetail(d); setDecisions(h.items); setEvents(e.items);
    setKind(old => commissionFormState(d.status,old,[],[]).kind);
    setItems(old => commissionFormState(d.status,"revision",old,d.documentsSummary.map(x => x.currentVersionId)).items);
    setDoc(old => d.documentsSummary.some(x => x.documentId === old) ? old : d.documentsSummary[0]?.documentId ?? "");
  }
  useEffect(() => { void load().catch(e => setError(e.message)); },[id]);
  useEffect(() => {
    if (!detail || !["GONDERILDI","ON_INCELEMEDE"].includes(detail.status)) return;
    const timer = window.setInterval(() => { void load().catch(() => undefined); },3000);
    return () => clearInterval(timer);
  },[id,detail?.status]);
  async function refresh() {
    try { await load(); setConflict(false); setError(""); setConfirm(false); setOperation(null); }
    catch (e) { setError(e instanceof Error ? e.message : "Veri yüklenemedi."); }
  }
  function addFinding(f:DocumentFindingItem,versionId:string) {
    if (!canDecide) return;
    setKind("revision");
    const item = { ruleId:f.ruleId,documentVersionId:versionId,locationRef:f.location,note:f.recommendedAction || f.summary };
    setItems(old => [...old.filter(i => i.note.trim() || i.ruleId),item]);
    document.getElementById("karar")?.scrollIntoView({ block:"start" });
  }
  async function submit(e:FormEvent) {
    e.preventDefault();
    if (!detail || busy) return;
    if (kind !== "revision" && !confirm) { setConfirm(true); return; }
    const docs:Snapshot[] = detail.documentsSummary.map(d => ({ documentId:d.documentId,versionId:d.currentVersionId }));
    const base = { expectedVersion:detail.version,internalNote:internal || undefined };
    const body = kind === "cancel" ? { ...base,reason } : kind === "revision" ?
      { ...base,expectedDocumentVersions:docs,reason,items } :
      { ...base,expectedDocumentVersions:docs,decision:kind,reason:reason || undefined };
    const signature = JSON.stringify(body)+kind;
    const key = operation?.signature === signature ? operation.key : crypto.randomUUID();
    setOperation({ signature,key }); setBusy(true); setError("");
    try {
      const path = kind === "revision" ? "request-revision" : kind === "cancel" ? "cancel" : "decision";
      await api("/commission/applications/"+id+"/"+path,csrfToken,body,"POST",key);
      refreshNotifications(); navigate("/komisyon");
    } catch (e) {
      setError(e instanceof Error ? e.message : "İşlem tamamlanamadı.");
      if (e instanceof ApiError && e.status === 409) { setConflict(true); setConfirm(false); }
    } finally { setBusy(false); }
  }
  if (!detail) return <p role={error ? "alert" : "status"}>{error || "Başvuru yükleniyor…"}</p>;
  const canDecide = detail.status === "KOMISYON_INCELEMESINDE";
  const canCancel = canDecide || detail.status === "DUZELTME_ISTENDI";
  return <section className="min-w-0 space-y-6">
    <button className={btn} onClick={() => navigate("/komisyon")}>Kuyruğa dön</button>
    <header className="rounded-xl border border-border bg-secondary p-5">
      <h1 className="text-3xl font-semibold">Başvuru incelemesi</h1>
      <p className="mt-2 font-semibold">{detail.studentSummary?.fullName} · {detail.studentSummary?.studentNumber}</p>
      <p>{detail.company?.name ?? "Firma belirtilmedi"} · {labels[detail.status] ?? detail.status}</p>
      <p className="break-all text-sm text-muted-foreground">Bölüm: {departments.find(d => d.id === detail.departmentId)?.name ?? detail.departmentId}</p>
    </header>
    <section className="min-w-0 space-y-4">
      <h2 className="text-xl font-semibold">Belgeler ve bulgular</h2>
      <div className="flex flex-wrap gap-2">{detail.documentsSummary.map(d => <button key={d.documentId}
        aria-pressed={doc === d.documentId} className={btn} onClick={() => setDoc(d.documentId)}>{d.applicationDocumentType}</button>)}</div>
      {doc && <DocumentCheckWorkspace key={doc} applicationId={id} documentId={doc} client={client} csrfToken={csrfToken}
        readOnly backHref="/komisyon" backLabel="Komisyon kuyruğu" onNavigate={navigate}
        {...(canDecide ? { onRevisionFinding:addFinding } : {})}/>}
    </section>
    <section id="karar" className="space-y-4 rounded-xl border border-border p-5">
      <h2 className="text-xl font-semibold">Komisyon kararı</h2>
      {canCancel ? <form className="space-y-4" onSubmit={e => void submit(e)}>
        <fieldset className="flex flex-wrap gap-2"><legend className="mb-2 text-sm font-semibold">İşlem seçin</legend>
          {([["revision","Düzeltme iste"],["approve","Onayla"],["reject","Reddet"],["cancel","İptal et"]] as const)
            .filter(([k]) => canDecide || k === "cancel").map(([k,label]) => <button key={k} type="button" aria-pressed={kind === k}
              className={kind === k ? primary : btn} onClick={() => { setKind(k); setConfirm(false); }}>{label}</button>)}
        </fieldset>
        <label className="block space-y-1"><span>Gerekçe</span><textarea className={field} value={reason} maxLength={1000}
          required={kind !== "approve"} onChange={e => { setReason(e.target.value); setConfirm(false); }}/></label>
        {kind === "revision" && <div className="space-y-3">
          <h3 className="font-semibold">Düzeltme maddeleri</h3>
          {items.map((item,i) => <div key={i} className="space-y-2 rounded-lg border border-border p-3">
            {item.ruleId && <p className="text-sm">{item.ruleId}</p>}
            <label className="block"><span className="sr-only">Madde {i+1}</span><textarea className={field} required maxLength={1000}
              value={item.note} onChange={e => setItems(old => old.map((v,j) => i === j ? { ...v,note:e.target.value } : v))}/></label>
            <button type="button" className={btn} onClick={() => setItems(old => old.filter((_,j) => j !== i))}>Maddeyi kaldır</button>
          </div>)}
          <button type="button" className={btn} onClick={() => setItems(old => [...old,{ note:"" }])}>Madde ekle</button>
        </div>}
        <label className="block space-y-1"><span>İç not · yalnız komisyon</span><textarea className={field} maxLength={1000}
          value={internal} onChange={e => { setInternal(e.target.value); setConfirm(false); }}/></label>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {conflict && <button type="button" className={btn} onClick={() => void refresh()}>Güncel veriyi yükle</button>}
        {confirm && <p role="status">Bu kararı kaydetmek istediğinizi doğrulayın.</p>}
        <div className="flex flex-wrap gap-2">
          <button className={primary} disabled={busy || conflict || (kind === "revision" && !items.length)}>{confirm ? "Kararı doğrula" : "İşlemi kaydet"}</button>
          {confirm && <button type="button" className={btn} onClick={() => setConfirm(false)}>Vazgeç</button>}
        </div>
      </form> : <p>Bu durumda karar verilemez.</p>}
    </section>
    <section className="space-y-3"><h2 className="text-xl font-semibold">Karar geçmişi</h2>
      {decisions.map(d => <article key={d.decisionId} className="rounded-xl border border-border p-4">
        <p className="font-semibold">{({ revision:"Düzeltme",approve:"Onay",reject:"Ret",cancel:"İptal" } as Record<string,string>)[d.decisionType]} · {d.actorDisplayName}</p>
        <p>{d.reason}</p>{d.internalNote && <p>İç not: {d.internalNote}</p>}
        <ul>{d.items.map((i,n) => <li key={n}>{i.note}</li>)}</ul>
      </article>)}
    </section>
    <section className="space-y-2"><h2 className="text-xl font-semibold">Durum geçmişi</h2>
      <ol>{events.map(e => <li key={e.id} className="border-b border-border py-2">{labels[e.toStatus] ?? e.toStatus} · {e.actorRole === "system" ? "Sistem" : e.actorRole === "commission" ? "Komisyon" : "Öğrenci"} · {new Date(e.createdAt).toLocaleString("tr-TR")}</li>)}</ol>
    </section>
  </section>;
}
export const commissionRoutes: readonly FeatureRoute[] = [
  { path:"/komisyon",access:["commission"],navLabel:"Komisyon",render:ctx => <Queue {...ctx}/> },
  { path:"/komisyon/:applicationId",access:["commission"],render:ctx => <Review key={ctx.params.applicationId} {...ctx}/> },
];
