import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { AdminScopesResponse } from "@stajz/contracts";
import type { PageContext } from "../../routing.js";
import { requestJson } from "./api.js";
import { AdminAuditPanel } from "./AdminAuditPanel.js";
import { AdminCalendarPanel } from "./AdminCalendarPanel.js";
import { AdminKnowledgePanel } from "./AdminKnowledgePanel.js";
import { AdminRuleProfilesPanel } from "./AdminRuleProfilesPanel.js";
import { AdminSettingsPanel } from "./AdminSettingsPanel.js";
import { AdminUsersPanel } from "./AdminUsersPanel.js";
import { ErrorNotice, PageBanner, StatusNotice } from "./components.js";
import { FaqCorrectionsPage } from "./FaqCorrectionsPage.js";

type AdminTab = "users" | "knowledge" | "calendar" | "rules" | "faq" | "settings" | "audit";

const ADMIN_TABS: readonly { id: AdminTab; label: string }[] = [
  { id: "users", label: "Kullanıcılar" },
  { id: "knowledge", label: "Bilgi içerikleri" },
  { id: "calendar", label: "Takvim" },
  { id: "rules", label: "Kural profilleri" },
  { id: "faq", label: "Cevap düzeltme" },
  { id: "settings", label: "Ayarlar" },
  { id: "audit", label: "Denetim kayıtları" },
];

export function AdminDashboardPage({ context }: { context: PageContext }) {
  const [activeTab, setActiveTab] = useState<AdminTab>("users");
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [scopes, setScopes] = useState<AdminScopesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % ADMIN_TABS.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + ADMIN_TABS.length) % ADMIN_TABS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = ADMIN_TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const target = ADMIN_TABS[nextIndex];
    if (target !== undefined) {
      setActiveTab(target.id);
      tabRefs.current[nextIndex]?.focus();
    }
  }

  useEffect(() => {
    let active = true;
    void requestJson<AdminScopesResponse>("/api/v1/admin/scopes", { noStore: true }).then((result) => {
      if (!active) return;
      if (!result.ok) {
        setError(result.message);
        setLoading(false);
        return;
      }
      setScopes(result.data);
      setLoading(false);
    });
    return () => { active = false; };
  }, []);

  return (
    <div className="space-y-6">
      <PageBanner
        eyebrow="Sistem yönetimi"
        title="Yönetim"
        description="Kullanıcıları, bilgi belgelerini, akademik takvimi, kural profillerini, sistem ayarlarını ve denetim kayıtlarını tek ekrandan yönetin."
      />

      <div role="tablist" aria-label="Yönetim bölümleri" className="flex flex-wrap gap-2 border-b border-border pb-3">
        {ADMIN_TABS.map((tab, index) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(element) => { tabRefs.current[index] = element; }}
              type="button"
              role="tab"
              id={`admin-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`admin-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={`min-h-11 rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
                selected
                  ? "bg-primary text-primary-foreground"
                  : "border border-border bg-secondary text-foreground hover:bg-muted"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {error && <ErrorNotice message={error} />}

      {loading || scopes === null ? (
        <StatusNotice message="Yönetim verileri hazırlanıyor…" />
      ) : (
        <div role="tabpanel" id={`admin-panel-${activeTab}`} aria-labelledby={`admin-tab-${activeTab}`}>
          {activeTab === "users" && (
            <AdminUsersPanel
              csrfToken={context.csrfToken}
              currentUserId={context.user?.id ?? ""}
              departments={scopes.departments}
            />
          )}
          {activeTab === "knowledge" && (
            <AdminKnowledgePanel
              csrfToken={context.csrfToken}
              departments={scopes.departments}
              terms={scopes.terms}
            />
          )}
          {activeTab === "calendar" && (
            <AdminCalendarPanel
              csrfToken={context.csrfToken}
              departments={scopes.departments}
              terms={scopes.terms}
            />
          )}
          {activeTab === "rules" && (
            <AdminRuleProfilesPanel
              csrfToken={context.csrfToken}
              departments={scopes.departments}
              terms={scopes.terms}
              policyVersions={scopes.policyVersions}
            />
          )}
          {activeTab === "faq" && <FaqCorrectionsPage context={context} embedded />}
          {activeTab === "settings" && <AdminSettingsPanel csrfToken={context.csrfToken} />}
          {activeTab === "audit" && <AdminAuditPanel />}
        </div>
      )}
    </div>
  );
}
