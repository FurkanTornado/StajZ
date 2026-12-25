import { Component, useEffect, useState, type ReactNode } from "react";
import type { PageContext } from "../../routing.js";
import { createHttpDocumentCheckClient, resolveDocumentCheckClient } from "./client.js";
import { DocumentCheckWorkspace } from "./DocumentCheckWorkspace.js";
import type { DocumentCheckClient } from "./types.js";

interface ScenarioOption {
  readonly id: string;
  readonly label: string;
}

interface ErrorBoundaryProps {
  readonly backHref: string;
  readonly onNavigate: PageContext["navigate"];
  readonly resetKey: string;
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly retryTick: number;
}

class DocumentCheckErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false, retryTick: 0 };

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { hasError: true };
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  override render() {
    if (this.state.hasError) {
      return (
        <section
          role="alert"
          data-error-boundary="true"
          className="space-y-4 rounded-2xl border border-destructive bg-[var(--destructive-background)] p-6 text-destructive"
        >
          <h1 className="text-xl font-semibold">Belge ekranı beklenmeyen bir hatayla karşılaştı</h1>
          <p className="text-sm leading-6 text-foreground">
            Belge verisi gösterilirken beklenmeyen bir sorun oluştu. Yeniden deneyebilir veya başvuru ayrıntısına dönebilirsiniz.
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() =>
                this.setState((prev) => ({ hasError: false, retryTick: prev.retryTick + 1 }))
              }
              className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground"
            >
              Yeniden dene
            </button>
            <a
              href={this.props.backHref}
              onClick={(event) => {
                if (
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return;
                }
                event.preventDefault();
                this.props.onNavigate(this.props.backHref);
              }}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border bg-background px-4 py-2.5 text-sm font-semibold text-foreground"
            >
              Başvuru ayrıntısı
            </a>
          </div>
        </section>
      );
    }

    return <div key={this.state.retryTick}>{this.props.children}</div>;
  }
}

export function DocumentCheckPage({ csrfToken, params, navigate }: PageContext) {
  const applicationId = params.applicationId ?? "";
  const documentId = params.documentId ?? "";
  const [search, setSearch] = useState(() =>
    typeof window !== "undefined" ? window.location.search : "",
  );
  const [client, setClient] = useState<DocumentCheckClient | null>(() =>
    import.meta.env.DEV ? null : createHttpDocumentCheckClient(),
  );
  const [devScenarios, setDevScenarios] = useState<readonly ScenarioOption[]>([]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    let active = true;
    void resolveDocumentCheckClient(search, documentId).then(async (resolved) => {
      if (!active) return;
      setClient(resolved);
      if (resolved.isMockClient) {
        const mod = await import("./mock-client.js");
        if (active) setDevScenarios(mod.MOCK_SCENARIO_OPTIONS);
      } else {
        setDevScenarios([]);
      }
    });
    return () => {
      active = false;
    };
  }, [search, documentId]);

  function selectDevScenario(scenarioId: string) {
    if (!import.meta.env.DEV || typeof window === "undefined") return;
    const nextSearch = `?mock=1&mockScenario=${encodeURIComponent(scenarioId)}`;
    const nextUrl = `${window.location.pathname}${nextSearch}`;
    window.history.replaceState(null, "", nextUrl);
    setSearch(nextSearch);
  }

  const activeScenario = import.meta.env.DEV
    ? (new URLSearchParams(search).get("mockScenario") ?? "pdf")
    : null;

  const applicationHref = `/basvurular/${encodeURIComponent(applicationId)}`;
  const uploadHref = `${applicationHref}?belge=${encodeURIComponent(documentId)}`;

  return (
    <div>
      {import.meta.env.DEV && client?.isMockClient === true && devScenarios.length > 0 && (
        <div className="mx-auto max-w-[88rem] px-4 pt-3 sm:px-8">
          <section
            aria-label="Geliştirme senaryo seçici"
            className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-secondary p-3"
          >
            <span className="text-[13px] font-semibold text-foreground">Geliştirme örneği:</span>
            {devScenarios.map((item) => {
              const active = activeScenario === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => selectDevScenario(item.id)}
                  className={
                    "min-h-11 cursor-pointer rounded-lg border px-3 py-1.5 text-[13px] font-semibold " +
                    (active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-muted")
                  }
                >
                  {item.label}
                </button>
              );
            })}
          </section>
        </div>
      )}

      {client === null ? (
        <div className="mx-auto max-w-[88rem] px-4 py-8 sm:px-8">
          <p role="status" className="rounded-xl border border-border bg-secondary p-6 text-sm text-muted-foreground">
            Belge ekranı hazırlanıyor…
          </p>
        </div>
      ) : (
        <DocumentCheckErrorBoundary
          backHref={applicationHref}
          onNavigate={navigate}
          resetKey={`${applicationId}:${documentId}:${search}`}
        >
          <DocumentCheckWorkspace
            key={`${applicationId}:${documentId}:${search}`}
            applicationId={applicationId}
            documentId={documentId}
            client={client}
            csrfToken={csrfToken}
            backHref={applicationHref}
            backLabel="Başvuru ayrıntısı"
            uploadNewVersionHref={uploadHref}
            actionHintLabel="Ne yapmalısın?"
            onNavigate={navigate}
          />
        </DocumentCheckErrorBoundary>
      )}
    </div>
  );
}
