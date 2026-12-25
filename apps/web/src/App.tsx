import { useEffect, useState } from "react";
import type { FormEvent, MouseEvent, ReactNode } from "react";
import type { Role, ScenarioAccount, SessionResponse, SessionUser } from "@stajz/contracts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@stajz/ui";
import { NotificationLink } from "./features/notifications/routes.js";
import { featureRoutes } from "./features/index.js";
import { canOpen, findRoute, usePathname } from "./routing.js";
import { requestLogout, requestScenarioLogin } from "./session-client.js";

type ViewState = "checking" | "anonymous" | "authenticated";

async function readApiError(response: Response): Promise<string> {
  try {
    const payload = await response.json() as { error?: { message?: string } };
    return payload.error?.message ?? "İstek tamamlanamadı.";
  } catch {
    return "İstek tamamlanamadı.";
  }
}

async function readSession(path: string): Promise<SessionResponse | null> {
  const response = await fetch(path, { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(await readApiError(response));
  return (await response.json() as { session: SessionResponse | null }).session;
}

function roleLabel(role: Role): string {
  if (role === "student") return "Öğrenci";
  if (role === "commission") return "Komisyon";
  return "Yönetici";
}

function roleCopy(role: Role): { heading: string; detail: string } {
  if (role === "student") return { heading: "Öğrenci ana sayfası", detail: "Giriş yaptınız. Öğrenci işlemleri burada yer alacak." };
  if (role === "commission") return { heading: "Komisyon ana sayfası", detail: "Size atanan bölümün başvurularını bu alanda görebilirsiniz." };
  return { heading: "Yönetici ana sayfası", detail: "Yönetici işlemleri bu alanda yer alacak." };
}

function LoginView({ onLogin }: { onLogin: (accountHandle: string) => Promise<void> }) {
  const [accounts, setAccounts] = useState<ScenarioAccount[]>([]);
  const [selectedAccount, setSelectedAccount] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch("/api/v1/auth/scenario-accounts", { credentials: "include", cache: "no-store" });
        if (!response.ok) {
          if (active) setDemoOpen(false);
          return;
        }
        const payload = await response.json() as { items: ScenarioAccount[] };
        if (!active) return;
        setAccounts(payload.items);
        setSelectedAccount(payload.items[0]?.accountHandle ?? "");
        setDemoOpen(true);
      } catch {
        if (active) setError("Sunucuya ulaşılamadı. Daha sonra yeniden deneyin.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selectedAccount.length === 0) return;
    setSubmitting(true);
    setError("");
    try {
      await onLogin(selectedAccount);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Giriş yapılamadı.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-svh items-center justify-center bg-secondary px-4 py-8 sm:px-8">
      <section className="grid w-full max-w-5xl overflow-hidden rounded-2xl border border-border bg-background shadow-sm md:grid-cols-[1.05fr_0.95fr]">
        <div className="flex min-h-56 flex-col justify-between gap-12 bg-primary p-6 text-primary-foreground sm:p-10 md:min-h-[34rem]">
          <a href="/" aria-label="StajZ ana sayfa" className="w-fit text-2xl font-bold tracking-tight focus-visible:rounded-sm focus-visible:outline-accent">StajZ</a>
          <div className="max-w-md">
            <p className="mb-3 text-sm font-semibold text-accent">Güvenli oturum</p>
            <h1 className="text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">Staj sürecine güvenle başlayın.</h1>
            <p className="mt-4 max-w-sm text-base leading-7 text-white/80">Hesabınızla yalnızca size açık işlemleri yapabilirsiniz. Girişiniz bu tarayıcıda sürer.</p>
          </div>
          <p className="text-sm text-white/70">StajZ · Bölüm staj süreci</p>
        </div>

        <div className="flex items-center p-6 sm:p-10">
          <Card className="w-full border-0">
            <CardHeader>
              <CardTitle className="text-2xl">Giriş yap</CardTitle>
              <CardDescription>Devam etmek için demo hesabınızı seçin.</CardDescription>
            </CardHeader>
            <CardContent>
              {loading ? (
                <p role="status" className="text-sm text-muted-foreground">Giriş seçenekleri yükleniyor…</p>
              ) : demoOpen && accounts.length > 0 ? (
                <form className="space-y-5" onSubmit={(event) => { void submit(event); }}>
                  <div className="space-y-2">
                    <label htmlFor="scenario-account" className="text-sm font-semibold">Demo hesabı</label>
                    <select
                      id="scenario-account"
                      value={selectedAccount}
                      onChange={(event) => setSelectedAccount(event.target.value)}
                      className="h-11 w-full rounded-md border border-input bg-background px-3 text-base focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {accounts.map((account) => (
                        <option key={account.accountHandle} value={account.accountHandle}>
                          {account.displayLabel} · {roleLabel(account.role)}
                        </option>
                      ))}
                    </select>
                    <p className="text-[13px] leading-5 text-muted-foreground">Yalnızca örnek hesaplar gösterilir. Giriş bilgileriniz güvende tutulur.</p>
                  </div>
                  {error && <p role="alert" className="rounded-md border border-destructive bg-destructive-background px-3 py-2 text-sm text-destructive">{error}</p>}
                  <Button type="submit" variant="accent" className="w-full" disabled={submitting || selectedAccount.length === 0}>
                    {submitting ? "Giriş yapılıyor…" : "Güvenli giriş yap"}
                  </Button>
                </form>
              ) : demoOpen ? (
                <p role="status" className="rounded-lg bg-secondary p-4 text-sm leading-6 text-muted-foreground">Demo hesapları henüz hazır değil. Daha sonra tekrar deneyin.</p>
              ) : (
                <div className="space-y-4">
                  <p role="status" className="rounded-lg bg-secondary p-4 text-sm leading-6 text-muted-foreground">Giriş seçenekleri şu anda kullanılamıyor. Lütfen daha sonra tekrar deneyin.</p>
                  {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </section>
    </main>
  );
}

type ShellProps = {
  user: SessionUser | null;
  pathname: string;
  fullBleed: boolean;
  navigate: (path: string) => void;
  onLogout: () => Promise<void>;
  children: ReactNode;
};

function Shell({ user, pathname, fullBleed, navigate, onLogout, children }: ShellProps) {
  const [logoutError, setLogoutError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const links = [
    { path: "/", label: user === null ? "Giriş" : "Ana sayfa" },
    ...featureRoutes.flatMap((route) =>
      route.navLabel !== undefined && route.path !== "/" && canOpen(route, user) ? [{ path: route.path, label: route.navLabel }] : []),
  ];

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  async function logout() {
    setLogoutError("");
    try {
      await onLogout();
    } catch {
      setLogoutError("Oturumunuz açık kaldı. Bağlantınızı kontrol edip yeniden deneyin.");
    }
  }

  return (
    <div className="min-h-svh bg-background">
      <a href="#icerik" className="sr-only focus:not-sr-only focus:block focus:min-h-11 focus:bg-accent focus:p-3 focus:font-semibold focus:text-accent-foreground">İçeriğe geç</a>
      <header className="bg-primary text-primary-foreground">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-2 px-4 py-2 sm:px-8 lg:gap-4 lg:py-3">
          <div className="flex min-w-0 items-center gap-3 lg:gap-5">
            <a href="/" onClick={(event) => followLink(event, "/", navigate)} className="inline-flex min-h-11 shrink-0 items-center text-xl font-bold tracking-tight focus-visible:rounded-sm focus-visible:outline-accent">StajZ</a>
            <nav aria-label="Ana menü" className="hidden items-center gap-1 lg:flex">
              {links.map((link) => {
                const current = link.path === "/" ? pathname === "/" : pathname === link.path || pathname.startsWith(link.path + "/");
                return (
                  <a
                    key={link.path}
                    href={link.path}
                    aria-current={current ? "page" : undefined}
                    onClick={(event) => followLink(event, link.path, navigate)}
                    className="inline-flex min-h-11 items-center whitespace-nowrap rounded-md px-2.5 text-sm font-semibold text-white/80 hover:text-white aria-[current=page]:text-white aria-[current=page]:underline aria-[current=page]:underline-offset-8 focus-visible:outline-accent"
                  >
                    {link.label}
                  </a>
                );
              })}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2 lg:gap-3">
            {user !== null && (
              <>
                <div className="hidden lg:flex lg:items-center lg:gap-3">
                  <NotificationLink pathname={pathname} navigate={navigate} />
                  <div className="hidden min-w-0 border-l border-white/20 pl-3 xl:block">
                    <p className="text-[13px] leading-tight text-white/75">{roleLabel(activeRoleOf(user))}</p>
                    <p className="max-w-[11rem] truncate text-sm leading-tight font-semibold" title={user.displayName}>{user.displayName}</p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 lg:hidden">
                  <NotificationLink pathname={pathname} navigate={navigate} compact />
                </div>
                <Button
                  variant="outline-dark"
                  size="sm"
                  className="px-3"
                  onClick={() => { void logout(); }}
                >
                  Çıkış yap
                </Button>
              </>
            )}
            <Button
              variant="outline-dark"
              size="sm"
              className="px-3 lg:hidden"
              aria-expanded={menuOpen}
              aria-controls="mobile-nav-drawer"
              onClick={() => setMenuOpen((open) => !open)}
            >
              {menuOpen ? "Kapat" : "Menü"}
            </Button>
          </div>
        </div>

        {menuOpen && (
          <div id="mobile-nav-drawer" className="border-t border-white/15 bg-primary lg:hidden">
            <div className="mx-auto max-w-6xl space-y-3 px-4 py-3 sm:px-8">
              <nav aria-label="Mobil menü" className="grid grid-cols-2 gap-1.5">
                {links.map((link) => {
                  const current = link.path === "/" ? pathname === "/" : pathname === link.path || pathname.startsWith(link.path + "/");
                  return (
                    <a
                      key={link.path}
                      href={link.path}
                      aria-current={current ? "page" : undefined}
                      onClick={(event) => {
                        followLink(event, link.path, navigate);
                        setMenuOpen(false);
                      }}
                      className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold text-white/85 hover:bg-white/10 hover:text-white aria-[current=page]:bg-white/15 aria-[current=page]:text-white focus-visible:outline-accent"
                    >
                      {link.label}
                    </a>
                  );
                })}
              </nav>
              {user !== null && (
                <p className="border-t border-white/15 pt-3 text-[13px] text-white/80">
                  <span className="font-semibold text-white">{user.displayName}</span> · {roleLabel(activeRoleOf(user))}
                </p>
              )}
            </div>
          </div>
        )}
      </header>

      <main id="icerik" className={fullBleed ? "w-full" : "mx-auto w-full max-w-6xl px-4 py-8 sm:px-8 sm:py-12"}>
        {logoutError && (
          <div className={fullBleed ? "mx-auto w-full max-w-6xl px-4 pt-4 sm:px-8" : "mb-4"}>
            <p role="alert" className="rounded-lg border border-destructive-border bg-destructive-background px-4 py-3 text-sm font-medium text-destructive">{logoutError}</p>
          </div>
        )}
        {children}
        {user?.isSynthetic === true && (
          <p className={fullBleed ? "mx-auto w-full max-w-6xl px-4 pt-2 pb-8 text-[13px] text-muted-foreground sm:px-8" : "mt-5 text-[13px] text-muted-foreground"}>
            Demo hesabıyla giriş yaptınız.
          </p>
        )}
      </main>
    </div>
  );
}

function activeRoleOf(user: SessionUser): Role {
  if (user.roles.includes("student")) return "student";
  return user.roles.includes("commission") ? "commission" : "admin";
}

function followLink(event: MouseEvent<HTMLAnchorElement>, path: string, navigate: (path: string) => void) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(path);
}

function RoleHome({ role }: { role: Role }) {
  const copy = roleCopy(role);
  return (
    <section className="rounded-2xl bg-primary px-5 py-8 text-primary-foreground sm:px-10 sm:py-12" aria-labelledby="home-title">
      <p className="text-sm font-semibold text-accent">{roleLabel(role)} alanı</p>
      <h1 id="home-title" className="mt-3 max-w-3xl text-3xl font-semibold tracking-tight sm:text-5xl">{copy.heading}</h1>
      <p className="mt-4 max-w-2xl text-base leading-7 text-white/80">{copy.detail}</p>
    </section>
  );
}

function PageNotFound() {
  return (
    <section aria-labelledby="missing-title">
      <h1 id="missing-title" className="text-2xl font-semibold">Sayfa bulunamadı</h1>
      <p className="mt-2 text-muted-foreground">Adres yanlış olabilir veya bu sayfa hesabınıza kapalıdır.</p>
    </section>
  );
}

export function App() {
  const [view, setView] = useState<ViewState>("checking");
  const [user, setUser] = useState<SessionUser | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [pathname, navigate] = usePathname();

  useEffect(() => {
    let active = true;
    void readSession("/api/v1/auth/session")
      .then((session) => {
        if (!active) return;
        setUser(session?.user ?? null);
        setCsrfToken(session?.csrfToken ?? null);
        setView(session ? "authenticated" : "anonymous");
      })
      .catch(() => {
        if (active) setView("anonymous");
      });
    return () => { active = false; };
  }, []);

  async function login(accountHandle: string) {
    const session = await requestScenarioLogin(accountHandle);
    setUser(session.user);
    setCsrfToken(session.csrfToken);
    setView("authenticated");
    if (window.location.pathname === "/login") navigate("/");
  }

  async function logout() {
    await requestLogout(csrfToken ?? "");
    setUser(null);
    setCsrfToken(null);
    setView("anonymous");
    navigate("/login");
  }

  if (view === "checking") {
    return <main className="flex min-h-svh items-center justify-center bg-background px-4"><p role="status" className="text-sm text-muted-foreground">Oturum doğrulanıyor…</p></main>;
  }
  const match = findRoute(featureRoutes, pathname, user);
  if (user === null && match === null) return <LoginView onLogin={login} />;

  // Kullanıcı değişince sayfa durumu sıfırlanır; önceki hesabın verisi ekranda kalmaz.
  const fullBleed = match?.route.fullBleed === true;
  return (
    <Shell key={user?.id ?? "anonymous"} user={user} pathname={pathname} fullBleed={fullBleed} navigate={navigate} onLogout={logout}>
      {match !== null
        ? match.route.render({ user, csrfToken, params: match.params, navigate })
        : user !== null && (pathname === "/" || pathname === "/login")
          ? <RoleHome role={activeRoleOf(user)} />
          : <PageNotFound />}
    </Shell>
  );
}
