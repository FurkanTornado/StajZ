import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import type {
  AcademicTermSummary,
  AdminCalendarResponse,
  DepartmentSummary,
} from "@stajz/contracts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@stajz/ui";
import { requestJson } from "./api.js";
import { ErrorNotice, selectClassName, StatusBadge, StatusNotice, SuccessNotice } from "./components.js";

type EditableEvent = {
  eventType: string;
  label: string;
  eventDate: string;
  isPublished: boolean;
  sourceRef: string;
};

export function AdminCalendarPanel({
  csrfToken,
  departments,
  terms,
}: {
  csrfToken: string | null;
  departments: DepartmentSummary[];
  terms: AcademicTermSummary[];
}) {
  const [departmentId, setDepartmentId] = useState(departments[0]?.id ?? "");
  const [termId, setTermId] = useState(terms[0]?.id ?? "");
  const [version, setVersion] = useState(0);
  const [events, setEvents] = useState<EditableEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [isConflict, setIsConflict] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    if (departmentId.length === 0 && departments[0] !== undefined) setDepartmentId(departments[0].id);
    if (termId.length === 0 && terms[0] !== undefined) setTermId(terms[0].id);
  }, [departments, terms, departmentId, termId]);

  const loadCalendar = useCallback(async () => {
    if (departmentId.length === 0 || termId.length === 0) return;
    setLoading(true);
    setError("");
    setIsConflict(false);
    const result = await requestJson<AdminCalendarResponse>(
      `/api/v1/admin/knowledge/calendar/${encodeURIComponent(departmentId)}/${encodeURIComponent(termId)}`,
      { noStore: true },
    );
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      setLoading(false);
      return;
    }
    setVersion(result.data.version);
    setEvents(result.data.items.map((item) => ({
      eventType: item.eventType,
      label: item.label,
      eventDate: item.eventDate ?? "",
      isPublished: item.isPublished,
      sourceRef: item.sourceRef ?? "",
    })));
    setLoading(false);
  }, [departmentId, termId]);

  useEffect(() => {
    void loadCalendar();
  }, [loadCalendar]);

  function addRow() {
    setEvents((current) => [
      ...current,
      { eventType: `etkinlik_${current.length + 1}`, label: "", eventDate: "", isPublished: false, sourceRef: "" },
    ]);
  }

  function updateRow(index: number, patch: Partial<EditableEvent>) {
    setEvents((current) => current.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  }

  function removeRow(index: number) {
    setEvents((current) => current.filter((_, idx) => idx !== index));
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setIsConflict(false);
    setFeedback("");
    const result = await requestJson<AdminCalendarResponse>(
      `/api/v1/admin/knowledge/calendar/${encodeURIComponent(departmentId)}/${encodeURIComponent(termId)}`,
      {
        method: "PUT",
        csrfToken,
        body: {
          expectedVersion: version,
          items: events.map((item) => ({
            eventType: item.eventType,
            label: item.label,
            eventDate: item.eventDate.trim().length > 0 ? item.eventDate.trim() : null,
            isPublished: item.isPublished,
            sourceRef: item.sourceRef.trim().length > 0 ? item.sourceRef.trim() : null,
          })),
        },
      },
    );
    setSaving(false);
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      return;
    }
    setVersion(result.data.version);
    setFeedback("Takvim güncellendi.");
    await loadCalendar();
  }

  return (
    <div className="space-y-6">
      {error && <ErrorNotice message={error} isConflict={isConflict} onReload={() => { void loadCalendar(); }} />}
      {feedback && <SuccessNotice message={feedback} />}

      <Card className="p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="adm-cal-dept" className="text-sm font-semibold">Bölüm</label>
            <select id="adm-cal-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} className={selectClassName}>
              {departments.map((department) => (
                <option key={department.id} value={department.id}>{department.name}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="adm-cal-term" className="text-sm font-semibold">Akademik dönem</label>
            <select id="adm-cal-term" value={termId} onChange={(e) => setTermId(e.target.value)} className={selectClassName}>
              {terms.map((term) => (
                <option key={term.id} value={term.id}>{term.name}</option>
              ))}
            </select>
          </div>
        </div>
      </Card>

      {loading ? (
        <StatusNotice message="Takvim kayıtları yükleniyor…" />
      ) : (
        <Card className="p-5">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-lg">Takvim maddeleri</CardTitle>
                <CardDescription>Yayımda olmayan maddelerin tarihleri öğrencilere gösterilmez.</CardDescription>
              </div>
              <StatusBadge>Sürüm {version}</StatusBadge>
            </div>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={(event) => { void handleSave(event); }}>
              {events.length === 0 ? (
                <StatusNotice message="Bu kapsamda henüz takvim maddesi yok." />
              ) : (
                <div className="space-y-4">
                  {events.map((item, index) => (
                    <div key={`${item.eventType}-${index}`} className="space-y-3 rounded-lg border border-border bg-secondary p-4">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <label htmlFor={`cal-type-${index}`} className="text-sm font-semibold">Madde kodu</label>
                          <Input id={`cal-type-${index}`} value={item.eventType} onChange={(e) => updateRow(index, { eventType: e.target.value })} required />
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor={`cal-label-${index}`} className="text-sm font-semibold">Başlık</label>
                          <Input id={`cal-label-${index}`} value={item.label} onChange={(e) => updateRow(index, { label: e.target.value })} placeholder="Örn. Başvuru için son gün" required />
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor={`cal-date-${index}`} className="text-sm font-semibold">Tarih</label>
                          <Input id={`cal-date-${index}`} type="date" value={item.eventDate} onChange={(e) => updateRow(index, { eventDate: e.target.value })} />
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor={`cal-source-${index}`} className="text-sm font-semibold">Kaynak</label>
                          <Input id={`cal-source-${index}`} value={item.sourceRef} onChange={(e) => updateRow(index, { sourceRef: e.target.value })} placeholder="Örn. Bölüm takvimi" />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium">
                          <input type="checkbox" className="size-4" checked={item.isPublished} onChange={(e) => updateRow(index, { isPublished: e.target.checked })} />
                          Herkese açık yayımla
                        </label>
                        <Button variant="outline" size="sm" onClick={() => removeRow(index)}>Satırı kaldır</Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap gap-3">
                <Button variant="outline" onClick={addRow}>Yeni madde ekle</Button>
                <Button type="submit" disabled={saving}>{saving ? "Kaydediliyor…" : "Takvimi kaydet"}</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
