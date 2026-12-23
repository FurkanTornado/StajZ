import { useCallback, useEffect, useState } from "react";
import type { SystemSetting, SystemSettingKey, SystemSettingListResponse } from "@stajz/contracts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@stajz/ui";
import { requestJson } from "./api.js";
import { ErrorNotice, selectClassName, StatusBadge, StatusNotice, SuccessNotice } from "./components.js";
import { formatDateTime, settingMeta } from "./labels.js";

export function AdminSettingsPanel({ csrfToken }: { csrfToken: string | null }) {
  const [settings, setSettings] = useState<SystemSetting[]>([]);
  const [draftValues, setDraftValues] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [isConflict, setIsConflict] = useState(false);
  const [feedback, setFeedback] = useState("");

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError("");
    setIsConflict(false);
    const result = await requestJson<SystemSettingListResponse>("/api/v1/admin/settings", { noStore: true });
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      setLoading(false);
      return;
    }
    setSettings(result.data.items);
    const nextDrafts: Record<string, unknown> = {};
    for (const item of result.data.items) {
      nextDrafts[`${item.settingKey}:${item.departmentId ?? "global"}`] = item.valueJson;
    }
    setDraftValues(nextDrafts);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  async function saveSetting(item: SystemSetting) {
    const mapKey = `${item.settingKey}:${item.departmentId ?? "global"}`;
    const valueJson = draftValues[mapKey];
    setSavingKey(mapKey);
    setError("");
    setIsConflict(false);
    setFeedback("");
    const result = await requestJson<SystemSetting>(`/api/v1/admin/settings/${encodeURIComponent(item.settingKey)}`, {
      method: "PATCH",
      csrfToken,
      body: {
        departmentId: item.departmentId,
        valueJson,
        expectedVersion: item.version,
      },
    });
    setSavingKey(null);
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      return;
    }
    setFeedback("Ayar kaydedildi.");
    await loadSettings();
  }

  function renderControl(key: SystemSettingKey, mapKey: string, value: unknown) {
    if (key === "ai.external_data_transfer_enabled") {
      return (
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge tone="warning">Kapalı</StatusBadge>
          <span className="text-sm text-muted-foreground">Kurum onayı olmadan değiştirilemez.</span>
        </div>
      );
    }

    if (key === "review.require_revision_reason") {
      return (
        <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            className="size-4"
            checked={value === true}
            onChange={(e) => setDraftValues((prev) => ({ ...prev, [mapKey]: e.target.checked }))}
          />
          Gerekçe yazılması zorunlu olsun
        </label>
      );
    }

    if (key === "ai.default_mode") {
      return (
        <select
          aria-label={settingMeta(key).label}
          value={typeof value === "string" ? value : "mock"}
          onChange={(e) => setDraftValues((prev) => ({ ...prev, [mapKey]: e.target.value }))}
          className={selectClassName}
        >
          <option value="mock">Deneme modu</option>
          <option value="local">Yerel servis</option>
          <option value="disabled">Kapalı</option>
        </select>
      );
    }

    if (key === "knowledge.default_page_size") {
      return (
        <Input
          type="number"
          min={1}
          max={100}
          aria-label={settingMeta(key).label}
          value={typeof value === "number" ? String(value) : "20"}
          onChange={(e) => setDraftValues((prev) => ({ ...prev, [mapKey]: Number(e.target.value) }))}
        />
      );
    }

    return (
      <Input
        aria-label={settingMeta(key).label}
        value={typeof value === "string" ? value : ""}
        onChange={(e) => setDraftValues((prev) => ({ ...prev, [mapKey]: e.target.value }))}
      />
    );
  }

  return (
    <div className="space-y-6">
      {error && <ErrorNotice message={error} isConflict={isConflict} onReload={() => { void loadSettings(); }} />}
      {feedback && <SuccessNotice message={feedback} />}

      {loading ? (
        <StatusNotice message="Ayarlar yükleniyor…" />
      ) : settings.length === 0 ? (
        <StatusNotice message="Yapılandırılmış ayar bulunamadı." />
      ) : (
        <div className="space-y-3">
          {settings.map((item) => {
            const mapKey = `${item.settingKey}:${item.departmentId ?? "global"}`;
            const meta = settingMeta(item.settingKey);
            const isLocked = item.settingKey === "ai.external_data_transfer_enabled";
            return (
              <Card key={mapKey} className="p-5">
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-lg">{meta.label}</CardTitle>
                      {meta.unused && <StatusBadge tone="neutral">Henüz kullanılmıyor</StatusBadge>}
                    </div>
                    <StatusBadge>Sürüm {item.version}</StatusBadge>
                  </div>
                  <CardDescription>{meta.hint} · Son güncelleme: {formatDateTime(item.updatedAt)}</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1">{renderControl(item.settingKey, mapKey, draftValues[mapKey])}</div>
                  {!isLocked && (
                    <Button
                      size="sm"
                      disabled={savingKey === mapKey}
                      onClick={() => { void saveSetting(item); }}
                      className="shrink-0"
                    >
                      {savingKey === mapKey ? "Kaydediliyor…" : "Kaydet"}
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
