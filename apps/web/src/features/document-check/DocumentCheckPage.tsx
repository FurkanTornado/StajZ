import { useEffect, useState } from "react";
import type { PageContext } from "../../routing.js";
import { createHttpDocumentCheckClient, resolveDocumentCheckClient } from "./client.js";
import { DocumentCheckWorkspace } from "./DocumentCheckWorkspace.js";
import type { DocumentCheckClient } from "./types.js";

interface ScenarioOption {
  readonly id: string;
  readonly label: string;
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
    void resolveDocumentCheckClient(search).then(async (resolved) => {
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
  }, [search]);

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
    <div className="space-y-4">
      {import.meta.env.DEV && client?.isMockClient === true && devScenarios.length > 0 && (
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
      )}

      {client === null ? (
        <p role="status" className="rounded-xl border border-border bg-secondary p-6 text-sm text-muted-foreground">
          Belge ekranı hazırlanıyor…
        </p>
      ) : (
        <DocumentCheckWorkspace
          key={`${documentId}:${search}`}
          documentId={documentId}
          client={client}
          csrfToken={csrfToken}
          backHref={applicationHref}
          backLabel="Başvuru ayrıntısı"
          uploadNewVersionHref={uploadHref}
          actionHintLabel="Ne yapmalısın?"
          onNavigate={navigate}
        />
      )}
    </div>
  );
}
