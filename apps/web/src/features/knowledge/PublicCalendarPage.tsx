import { useCallback, useEffect, useState } from "react";
import type {
  AcademicTermSummary,
  DepartmentSummary,
  KnowledgeCalendarResponse,
  KnowledgeScopesResponse,
} from "@stajz/contracts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@stajz/ui";
import { buildQuery, requestJson } from "./api.js";
import { ErrorNotice, PageBanner, selectClassName, StatusBadge, StatusNotice } from "./components.js";
import { formatIsoDate, verificationLabel } from "./labels.js";

export function PublicCalendarPage() {
  const [departments, setDepartments] = useState<DepartmentSummary[]>([]);
  const [terms, setTerms] = useState<AcademicTermSummary[]>([]);
  const [departmentId, setDepartmentId] = useState("");
  const [termId, setTermId] = useState("");
  const [calendar, setCalendar] = useState<KnowledgeCalendarResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void requestJson<KnowledgeScopesResponse>("/api/v1/knowledge/scopes").then((result) => {
      if (!active) return;
      if (!result.ok) {
        setError(result.message);
        setLoading(false);
        return;
      }
      setDepartments(result.data.departments);
      setTerms(result.data.terms);
      setDepartmentId(result.data.departments[0]?.id ?? "");
      const activeTerm = result.data.terms.find((term) => term.active) ?? result.data.terms[0];
      setTermId(activeTerm?.id ?? "");
    });
    return () => { active = false; };
  }, []);

  const loadCalendar = useCallback(async () => {
    if (departmentId.length === 0 || termId.length === 0) return;
    setLoading(true);
    setError("");
    const query = buildQuery({ departmentId, termId });
    const result = await requestJson<KnowledgeCalendarResponse>(`/api/v1/knowledge/calendar${query}`);
    if (!result.ok) {
      setError(result.message);
      setLoading(false);
      return;
    }
    setCalendar(result.data);
    setLoading(false);
  }, [departmentId, termId]);

  useEffect(() => {
    void loadCalendar();
  }, [loadCalendar]);

  return (
    <div className="space-y-6">
      <PageBanner
        eyebrow="Staj tarihleri"
        title="Akademik takvim"
        description="Yalnızca yayımlanan tarihler kesin olarak gösterilir. Henüz açıklanmayan tarihler boş bırakılır."
      />

      <Card className="p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="cal-dept" className="text-sm font-semibold">Bölüm</label>
            <select id="cal-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} className={selectClassName}>
              {departments.map((department) => (
                <option key={department.id} value={department.id}>{department.name}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="cal-term" className="text-sm font-semibold">Akademik dönem</label>
            <select id="cal-term" value={termId} onChange={(e) => setTermId(e.target.value)} className={selectClassName}>
              {terms.map((term) => (
                <option key={term.id} value={term.id}>{term.name}</option>
              ))}
            </select>
          </div>
        </div>
      </Card>

      {error && <ErrorNotice message={error} />}

      {loading ? (
        <StatusNotice message="Takvim yükleniyor…" />
      ) : calendar === null || calendar.items.length === 0 ? (
        <StatusNotice message="Bu bölüm ve dönem için henüz takvim maddesi eklenmemiş." />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={calendar.isInstitutionVerified ? "success" : "warning"}>
              {verificationLabel(calendar.isInstitutionVerified)}
            </StatusBadge>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {calendar.items.map((item) => (
              <Card key={item.eventId} className="p-5">
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-lg">{item.label}</CardTitle>
                    <StatusBadge tone={item.isPublished ? "success" : "warning"}>
                      {item.isPublished ? "Yayımlandı" : "Açıklanmadı"}
                    </StatusBadge>
                  </div>
                  <CardDescription>
                    {item.isPublished && item.sourceRef ? `Kaynak: ${item.sourceRef}` : "Henüz kesinleşmedi"}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-semibold tracking-tight text-foreground break-words">
                    {item.isPublished ? formatIsoDate(item.eventDate) : calendar.unpublishedNotice}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
