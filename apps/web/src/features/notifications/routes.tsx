import { useEffect, useState } from "react";
import type { FeatureRoute, PageContext } from "../../routing.js";
import { api, refreshNotifications, type NotificationPage, type NotificationItem } from "./api.js";

export function NotificationLink({ pathname,navigate }: { pathname:string; navigate:(path:string) => void }) {
  const [count,setCount] = useState(0);
  useEffect(() => {
    let active = true;
    const load = () => { void api<NotificationPage>("/notifications?unreadOnly=true&limit=1").then(p => { if (active) setCount(p.unreadCount); }).catch(() => undefined); };
    load();
    const timer = window.setInterval(load,15000);
    window.addEventListener("notifications-changed",load);
    return () => { active = false; clearInterval(timer); window.removeEventListener("notifications-changed",load); };
  },[pathname]);
  return <a href="/bildirimler" onClick={event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate("/bildirimler");
  }} className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-semibold text-white"
    aria-label={`Bildirimler, ${count} okunmamış`}>Bildirimler <span className="ml-2 rounded-full bg-accent px-2 py-1 text-xs text-accent-foreground">{count}</span></a>;
}

function Notifications({ user,csrfToken,navigate }: PageContext) {
  const [page,setPage] = useState<NotificationPage|null>(null);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  async function load(cursor?:string) {
    const next = await api<NotificationPage>("/notifications"+(cursor ? "?cursor="+cursor : ""));
    setPage(old => cursor && old ? { ...next,items:[...old.items,...next.items] } : next);
  }
  useEffect(() => { void load().catch(e => setError(e.message)); },[]);
  async function read(n?:NotificationItem, open = false) {
    setBusy(true); setError("");
    try {
      if (n) await api("/notifications/"+n.id+"/read",csrfToken,undefined,"PATCH");
      else await api("/notifications/read-all",csrfToken,undefined,"POST");
      if (open && n) {
        navigate((user?.roles.includes("commission") ? "/komisyon/" : "/basvurular/")+n.targetId);
      } else await load();
      refreshNotifications();
    } catch (e) { setError(e instanceof Error ? e.message : "İşlem tamamlanamadı."); }
    finally { setBusy(false); }
  }
  return <section className="mx-auto max-w-3xl space-y-5">
    <h1 className="text-3xl font-semibold">Bildirimler</h1>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {!page ? <p role="status">Yükleniyor…</p> : <>
      <button disabled={busy || !page.unreadCount} className="min-h-11 rounded-lg border border-border px-4" onClick={() => void read()}>Tümünü okundu işaretle</button>
      {!page.items.length && <p>Bildirim yok.</p>}
      <ul className="space-y-3">{page.items.map(n => <li key={n.id} className="space-y-2 rounded-xl border border-border p-4">
        <p className="font-semibold">{n.title} · {n.readAt ? "Okundu" : "Okunmadı"}</p><p className="break-words">{n.body}</p>
        <p className="text-sm text-muted-foreground">{new Date(n.createdAt).toLocaleString("tr-TR")}</p>
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} className="min-h-11 rounded-lg border border-border px-4" onClick={() => void read(n,true)}>Başvuruya git</button>
          {!n.readAt && <button disabled={busy} className="min-h-11 rounded-lg border border-border px-4" onClick={() => void read(n)}>Okundu işaretle</button>}
        </div>
      </li>)}</ul>
      {page.hasMore && <button className="min-h-11 rounded-lg border border-border px-4" onClick={() => void load(page.nextCursor ?? undefined).catch(e => setError(e.message))}>Daha fazla</button>}
    </>}
  </section>;
}
export const notificationRoutes: readonly FeatureRoute[] = [{ path:"/bildirimler",access:["student","commission","admin"],
  render:ctx => <Notifications {...ctx}/> }];
