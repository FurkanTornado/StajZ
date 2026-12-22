import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { Role, ScenarioAccount, SessionResponse, SessionUser } from "@stajz/contracts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@stajz/ui";

type ViewState = "checking" | "anonymous" | "authenticated";

async function readApiError(response: Response): Promise<string> {
  try {
    const payload = await response.json() as { error?: { message?: string } };
    return payload.error?.message ?? "İstek tamamlanamadı.";
  } catch {
    return "İstek tamamlanamadı.";
  }
}

async function readSession(path: string): Promise<SessionResponse> {
  const response = await fetch(path, { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(await readApiError(response));
  return await response.json() as SessionResponse;
}

function roleLabel(role: Role): string {
  if (role === "student") return "Öğrenci";
  if (role === "commission") return "Komisyon";
  return "Yönetici";
}

function roleCopy(role: Role): { heading: string; detail: string } {
  if (role === "student") return { heading: "Öğrenci ana sayfası", detail: "Oturumunuz doğrulandı. Öğrenci alanı sonraki modüller için hazır." };
  if (role === "commission") return { heading: "Komisyon ana sayfası", detail: "Oturumunuz doğrulandı. Yalnızca atanmış bölümünüzün kapsamı kullanılabilir." };
  return { heading: "Yönetici ana sayfası", detail: "Oturumunuz doğrulandı. Yönetici alanı en az ayrıcalık ilkesiyle sınırlandırılmıştır." };
}

function LoginView({ onLogin }: { onLogin: (accountHandle: string, csrfToken: string) => Promise<void> }) {
  const [accounts, setAccounts] = useState<ScenarioAccount[]>([]);
  const [selectedAccount, setSelectedAccount] = useState("");
  const [preAuthCsrfToken, setPreAuthCsrfToken] = useState("");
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
        if (payload.items.length > 0) {
          const csrfResponse = await fetch("/api/v1/auth/csrf", { credentials: "include", cache: "no-store" });
          if (!csrfResponse.ok) throw new Error("Güvenlik belirteci alınamadı.");
          const csrfPayload = await csrfResponse.json() as { csrfToken: string };
          if (active) setPreAuthCsrfToken(csrfPayload.csrfToken);
        }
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
    if (selectedAccount.length === 0 || preAuthCsrfToken.length === 0) return;
    setSubmitting(true);
    setError("");
    try {
      await onLogin(selectedAccount, preAuthCsrfToken);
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
            <p className="mt-4 max-w-sm text-base leading-7 text-white/80">Rol ve bölüm erişimi sunucuda doğrulanır. Oturumunuz yalnızca bu tarayıcıda kullanılır.</p>
          </div>
          <p className="text-sm text-white/70">StajZ · Bölüm staj süreci</p>
        </div>

        <div className="flex items-center p-6 sm:p-10">
          <Card className="w-full border-0">
            <CardHeader>
              <CardTitle className="text-2xl">Giriş yap</CardTitle>
              <CardDescription>Devam etmek için senaryo hesabınızı seçin.</CardDescription>
            </CardHeader>
            <CardContent>
              {loading ? (
                <p role="status" className="text-sm text-muted-foreground">Oturum seçenekleri yükleniyor…</p>
              ) : demoOpen && accounts.length > 0 ? (
                <form className="space-y-5" onSubmit={(event) => { void submit(event); }}>
                  <div className="space-y-2">
                    <label htmlFor="scenario-account" className="text-sm font-semibold">Senaryo hesabı</label>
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
                    <p className="text-[13px] leading-5 text-muted-foreground">Yalnız sentetik demo hesapları gösterilir. Şifre ve token istemciye yazılmaz.</p>
                  </div>
                  {error && <p role="alert" className="rounded-md border border-destructive bg-destructive-background px-3 py-2 text-sm text-destructive">{error}</p>}
                  <Button type="submit" variant="accent" className="w-full" disabled={submitting || selectedAccount.length === 0 || preAuthCsrfToken.length === 0}>
                    {submitting ? "Giriş yapılıyor…" : "Güvenli giriş yap"}
                  </Button>
                </form>
              ) : demoOpen ? (
                <p role="status" className="rounded-lg bg-secondary p-4 text-sm leading-6 text-muted-foreground">Bu veritabanında senaryo hesabı yok. Giriş açılmadan önce sentetik seed çalıştırılmalı.</p>
              ) : (
                <div className="space-y-4">
                  <p role="status" className="rounded-lg bg-secondary p-4 text-sm leading-6 text-muted-foreground">Senaryo girişi bu ortamda kapalı. Hesap seçimi yalnız açık demo/dev ayarıyla kullanılabilir.</p>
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

function RoleShell({ user, onLogout }: { user: SessionUser; onLogout: () => Promise<void> }) {
  const activeRole = user.roles.includes("student")
    ? "student"
    : user.roles.includes("commission")
      ? "commission"
      : "admin";
  const copy = roleCopy(activeRole);
  const [logoutError, setLogoutError] = useState("");

  async function logout() {
    setLogoutError("");
    try {
      await onLogout();
    } catch {
      setLogoutError("Çıkış isteği tamamlanamadı. Oturum bilgileri bu sayfadan temizlendi.");
    }
  }

  return (
    <div className="min-h-svh bg-background">
      <header className="bg-primary text-primary-foreground">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <div className="flex min-w-0 items-center justify-between gap-4">
            <a href="/" className="shrink-0 text-xl font-bold tracking-tight focus-visible:rounded-sm focus-visible:outline-accent">StajZ</a>
            <a href="/" aria-current="page" className="min-h-11 rounded-md px-3 py-3 text-sm font-semibold text-white focus-visible:outline-accent">Ana sayfa</a>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/15 pt-3 sm:border-0 sm:pt-0">
            <div className="min-w-0">
                  <p className="text-[13px] text-white/70">{roleLabel(activeRole)}</p>
              <p className="max-w-[14rem] truncate text-sm font-semibold" title={user.displayName}>{user.displayName}</p>
            </div>
            <Button variant="outline" className="border-white/30 bg-transparent text-white hover:bg-white/10" onClick={() => { void logout(); }}>Çıkış yap</Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8 sm:py-12">
        <section className="rounded-2xl bg-primary px-5 py-8 text-primary-foreground sm:px-10 sm:py-12" aria-labelledby="home-title">
          <p className="text-sm font-semibold text-accent">{roleLabel(activeRole)} alanı</p>
          <h1 id="home-title" className="mt-3 max-w-3xl text-3xl font-semibold tracking-tight sm:text-5xl">{copy.heading}</h1>
          <p className="mt-4 max-w-2xl text-base leading-7 text-white/80">{copy.detail}</p>
        </section>
        <Card className="mt-6 max-w-2xl">
          <CardHeader className="p-5 sm:p-7">
            <CardTitle>Başlangıç alanı</CardTitle>
            <CardDescription>Bu sayfa, oturum ve role göre çerçeveyi gösterir. Modül içerikleri hazır olduğunda kendi sunucu politikaları üzerinden bağlanır.</CardDescription>
          </CardHeader>
          <CardContent className="hidden" />
        </Card>
        {user.isSynthetic && <p className="mt-5 text-sm text-muted-foreground">Sentetik demo oturumu</p>}
        {logoutError && <p role="status" className="mt-4 text-sm text-destructive">{logoutError}</p>}
      </main>
    </div>
  );
}

export function App() {
  const [view, setView] = useState<ViewState>("checking");
  const [user, setUser] = useState<SessionUser | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void readSession("/api/v1/auth/me")
      .then((session) => {
        if (!active) return;
        setUser(session.user);
        setCsrfToken(session.csrfToken);
        setView("authenticated");
      })
      .catch(() => {
        if (active) setView("anonymous");
      });
    return () => { active = false; };
  }, []);

  async function login(accountHandle: string, loginCsrfToken: string) {
    const response = await fetch("/api/v1/auth/login", {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers: { "content-type": "application/json", "x-csrf-token": loginCsrfToken },
      body: JSON.stringify({ accountHandle }),
    });
    if (!response.ok) throw new Error(await readApiError(response));
    const session = await response.json() as SessionResponse;
    setUser(session.user);
    setCsrfToken(session.csrfToken);
    setView("authenticated");
    window.history.replaceState(null, "", "/");
  }

  async function logout() {
    try {
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "x-csrf-token": csrfToken ?? "" },
      });
    } finally {
      setUser(null);
      setCsrfToken(null);
      setView("anonymous");
      window.history.replaceState(null, "", "/login");
    }
  }

  if (view === "checking") {
    return <main className="flex min-h-svh items-center justify-center bg-background px-4"><p role="status" className="text-sm text-muted-foreground">Oturum doğrulanıyor…</p></main>;
  }
  if (view === "authenticated" && user !== null) return <RoleShell user={user} onLogout={logout} />;
  return <LoginView onLogin={login} />;
}
