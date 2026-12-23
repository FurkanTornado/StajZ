import { useCallback, useEffect, useState } from "react";
import type { AuditEventItem, AuditEventListResponse } from "@stajz/contracts";
import { Button, Card, CardContent, CardHeader, CardTitle } from "@stajz/ui";
import { buildQuery, requestJson } from "./api.js";
import { ErrorNotice, selectClassName, StatusBadge, StatusNotice } from "./components.js";
import { auditActionLabel, auditTargetLabel, formatDateTime, roleLabel } from "./labels.js";

export function AdminAuditPanel() {
  const [targetType, setTargetType] = useState("");
  const [items, setItems] = useState<AuditEventItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  const loadEvents = useCallback(async (cursor?: string) => {
    const append = cursor !== undefined;
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError("");
    const query = buildQuery({
      targetType: targetType || undefined,
      limit: 20,
      cursor,
    });
    const result = await requestJson<AuditEventListResponse>(`/api/v1/admin/audit-events${query}`, { noStore: true });
    if (!result.ok) {
      setError(result.message);
      setLoading(false);
      setLoadingMore(false);
      return;
    }
    setItems((prev) => (append ? [...prev, ...result.data.items] : result.data.items));
    setNextCursor(result.data.nextCursor);
    setHasMore(result.data.hasMore);
    setLoading(false);
    setLoadingMore(false);
  }, [targetType]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  return (
    <div className="space-y-6">
      {error && <ErrorNotice message={error} />}

      <Card className="p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="audit-target-filter" className="text-sm font-semibold">Kayıt türü</label>
            <select id="audit-target-filter" value={targetType} onChange={(e) => setTargetType(e.target.value)} className={selectClassName}>
              <option value="">Tüm işlemler</option>
              <option value="user">Kullanıcı</option>
              <option value="knowledge_version">Belge sürümü</option>
              <option value="academic_calendar">Akademik takvim</option>
              <option value="rule_set_version">Kural profili</option>
              <option value="faq_correction">Cevap düzeltme</option>
              <option value="system_setting">Sistem ayarı</option>
              <option value="session">Oturum</option>
            </select>
          </div>
          <div className="flex items-end">
            <Button variant="outline" onClick={() => { void loadEvents(); }}>Listeyi yenile</Button>
          </div>
        </div>
      </Card>

      {loading ? (
        <StatusNotice message="Denetim kayıtları yükleniyor…" />
      ) : items.length === 0 ? (
        <StatusNotice message="Bu filtreye uygun denetim kaydı bulunamadı." />
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <Card key={item.id} className="p-4">
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge>{auditTargetLabel(item.targetType)}</StatusBadge>
                    <StatusBadge tone="neutral">{item.actorRole === "system" ? "Sistem" : roleLabel(item.actorRole)}</StatusBadge>
                  </div>
                  <span className="text-[13px] text-muted-foreground">{formatDateTime(item.createdAt)}</span>
                </div>
                <CardTitle className="mt-1 text-base">{auditActionLabel(item.action)}</CardTitle>
              </CardHeader>
              <CardContent className="pt-2">
                <p className="text-[13px] text-muted-foreground break-words">
                  İşlem kaydı doğrulandı; kişisel içerik veya belge metni saklanmadı.
                </p>
              </CardContent>
            </Card>
          ))}

          {hasMore && nextCursor !== null && (
            <div>
              <Button variant="outline" disabled={loadingMore} onClick={() => { void loadEvents(nextCursor); }}>
                {loadingMore ? "Yükleniyor…" : "Daha fazla kayıt yükle"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
