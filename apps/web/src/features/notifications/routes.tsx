import { useEffect, useState } from "react";
import type { FeatureRoute, PageContext } from "../../routing.js";
import { api, refreshNotifications, type NotificationPage, type NotificationItem } from "./api.js";

export function NotificationLink({
  pathname,
  navigate,
  compact = false,
}: {
  pathname: string;
  navigate: (path: string) => void;
  compact?: boolean;
}) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let active = true;
    const load = () => {
      void api<NotificationPage>("/notifications?unreadOnly=true&limit=1")
        .then((p) => {
          if (active) setCount(p.unreadCount);
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 15000);
    window.addEventListener("notifications-changed", load);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("notifications-changed", load);
    };
  }, [pathname]);
  const isCurrent = pathname === "/bildirimler";
  return (
    <a
      href="/bildirimler"
      aria-current={isCurrent ? "page" : undefined}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate("/bildirimler");
      }}
      className={
        compact
          ? "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-[13px] font-semibold text-white hover:bg-white/10 focus-visible:outline-accent"
          : "inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 text-sm font-semibold text-white/85 hover:text-white aria-[current=page]:text-white aria-[current=page]:underline aria-[current=page]:underline-offset-8 focus-visible:outline-accent"
      }
      aria-label={`Bildirimler, ${count} okunmamış`}
    >
      {compact ? (
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
      ) : (
        <span>Bildirimler</span>
      )}
      {(!compact || count > 0) && (
        <span className="inline-flex min-w-[1.375rem] items-center justify-center rounded-full bg-accent px-1.5 py-0.5 text-[13px] leading-none font-bold text-accent-foreground tabular-nums">
          {count}
        </span>
      )}
    </a>
  );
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
