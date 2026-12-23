import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type {
  AcademicTermSummary,
  DepartmentSummary,
  DocumentType,
  PolicyVersionSummary,
  RuleProfile,
  RuleProfileListResponse,
} from "@stajz/contracts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@stajz/ui";
import { IdempotencyKeyStore, requestJson } from "./api.js";
import { ErrorNotice, selectClassName, StatusBadge, StatusNotice, SuccessNotice } from "./components.js";
import { documentFormatLabel, internshipTypeLabel, ruleStatusLabel, verificationLabel } from "./labels.js";

const ALL_FORMATS: readonly DocumentType[] = ["pdf", "jpeg", "png", "docx", "xlsx"];

export function AdminRuleProfilesPanel({
  csrfToken,
  departments,
  terms,
  policyVersions,
}: {
  csrfToken: string | null;
  departments: DepartmentSummary[];
  terms: AcademicTermSummary[];
  policyVersions: PolicyVersionSummary[];
}) {
  const [profiles, setProfiles] = useState<RuleProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [isConflict, setIsConflict] = useState(false);
  const [feedback, setFeedback] = useState("");
  const idempotencyKeysRef = useRef<IdempotencyKeyStore>(new IdempotencyKeyStore());

  // Yeni taslak profil formu
  const [departmentId, setDepartmentId] = useState(departments[0]?.id ?? "");
  const [termId, setTermId] = useState(terms[0]?.id ?? "");
  const [policyVersionId, setPolicyVersionId] = useState(policyVersions[0]?.id ?? "");
  const [internshipType, setInternshipType] = useState("zorunlu_yaz");
  const [sourceRef, setSourceRef] = useState("Kurgusal bölüm referans profili");
  const [formats, setFormats] = useState<DocumentType[]>(["pdf", "jpeg", "png", "docx", "xlsx"]);
  const [minWorkDays, setMinWorkDays] = useState("20");
  const [leadDays, setLeadDays] = useState("20");

  const matchingPolicyVersions = policyVersions.filter((pv) => pv.departmentId === departmentId);

  useEffect(() => {
    if (departmentId.length === 0 && departments[0] !== undefined) setDepartmentId(departments[0].id);
    if (termId.length === 0 && terms[0] !== undefined) setTermId(terms[0].id);
  }, [departments, terms, departmentId, termId]);

  useEffect(() => {
    if (matchingPolicyVersions.length === 0) {
      if (policyVersionId.length > 0) setPolicyVersionId("");
      return;
    }
    if (!matchingPolicyVersions.some((pv) => pv.id === policyVersionId)) {
      setPolicyVersionId(matchingPolicyVersions[0]!.id);
    }
  }, [matchingPolicyVersions, policyVersionId]);

  const loadProfiles = useCallback(async () => {
    setLoading(true);
    setError("");
    setIsConflict(false);
    const result = await requestJson<RuleProfileListResponse>("/api/v1/admin/rule-profiles", { noStore: true });
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      setLoading(false);
      return;
    }
    setProfiles(result.data.items);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  function toggleFormat(format: DocumentType) {
    setFormats((current) =>
      current.includes(format) ? current.filter((item) => item !== format) : [...current, format]);
  }

  async function handleCreateDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    setIsConflict(false);
    setFeedback("");
    const body = {
      policyVersionId,
      departmentId,
      termId,
      internshipType,
      acceptedDocumentTypes: formats,
      calendarRules: [
        { parameterKey: "EK1-26", value: minWorkDays, unit: "business_day" },
        { parameterKey: "EK1-21", value: leadDays, unit: "unconfirmed_day" },
      ],
      sourceRef,
    };
    const key = idempotencyKeysRef.current.getOrCreate("create-draft", JSON.stringify(body));
    const result = await requestJson<RuleProfile>("/api/v1/admin/rule-profiles", {
      method: "POST",
      csrfToken,
      idempotencyKey: key,
      body,
    });
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      return;
    }
    idempotencyKeysRef.current.clear("create-draft");
    setFeedback("Yeni kural profili taslağı oluşturuldu.");
    await loadProfiles();
  }

  async function handleActivate(profile: RuleProfile) {
    setSubmitting(true);
    setError("");
    setIsConflict(false);
    setFeedback("");
    const scope = `activate:${profile.ruleSetVersionId}`;
    const body = { expectedVersion: profile.revision };
    const key = idempotencyKeysRef.current.getOrCreate(scope, JSON.stringify(body));
    const result = await requestJson(`/api/v1/admin/rule-profiles/${encodeURIComponent(profile.ruleSetVersionId)}/activate`, {
      method: "POST",
      csrfToken,
      idempotencyKey: key,
      body,
    });
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      return;
    }
    idempotencyKeysRef.current.clear(scope);
    setFeedback("Seçilen kural profili etkinleştirildi; önceki etkin sürüm arşive alındı.");
    await loadProfiles();
  }

  const departmentName = (id: string) => departments.find((item) => item.id === id)?.name ?? "Bölüm";
  const termName = (id: string) => terms.find((item) => item.id === id)?.name ?? "Dönem";

  return (
    <div className="space-y-6">
      {error && <ErrorNotice message={error} isConflict={isConflict} onReload={() => { void loadProfiles(); }} />}
      {feedback && <SuccessNotice message={feedback} />}

      <Card className="p-5">
        <CardHeader>
          <CardTitle className="text-lg">Yeni kural profili taslağı oluştur</CardTitle>
          <CardDescription>Etkin profiller değiştirilmez. Yeni sürüm önce taslak olarak açılır, ardından etkinleştirilir.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={(event) => { void handleCreateDraft(event); }}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="rp-dept" className="text-sm font-semibold">Bölüm</label>
                <select id="rp-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} className={selectClassName} required>
                  {departments.map((department) => (
                    <option key={department.id} value={department.id}>{department.name}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="rp-term" className="text-sm font-semibold">Akademik dönem</label>
                <select id="rp-term" value={termId} onChange={(e) => setTermId(e.target.value)} className={selectClassName} required>
                  {terms.map((term) => (
                    <option key={term.id} value={term.id}>{term.name}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="rp-policy" className="text-sm font-semibold">Politika sürümü</label>
                <select id="rp-policy" value={policyVersionId} onChange={(e) => setPolicyVersionId(e.target.value)} className={selectClassName} required>
                  {matchingPolicyVersions.map((pv) => (
                    <option key={pv.id} value={pv.id}>{pv.profileName} · Sürüm {pv.version}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="rp-type" className="text-sm font-semibold">Staj türü</label>
                <Input id="rp-type" value={internshipType} onChange={(e) => setInternshipType(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="rp-workdays" className="text-sm font-semibold">En az staj süresi (iş günü)</label>
                <Input id="rp-workdays" value={minWorkDays} onChange={(e) => setMinWorkDays(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="rp-leaddays" className="text-sm font-semibold">Başlangıçtan önce teslim süresi (gün)</label>
                <Input id="rp-leaddays" value={leadDays} onChange={(e) => setLeadDays(e.target.value)} required />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="rp-source" className="text-sm font-semibold">Kaynak açıklaması</label>
              <Input id="rp-source" value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} required />
            </div>

            <fieldset className="space-y-2 border-0 p-0">
              <legend className="text-sm font-semibold">Kabul edilen belge biçimleri</legend>
              <div className="flex flex-wrap gap-3">
                {ALL_FORMATS.map((format) => (
                  <label key={format} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border bg-secondary px-3 text-sm font-medium">
                    <input type="checkbox" className="size-4" checked={formats.includes(format)} onChange={() => toggleFormat(format)} />
                    {documentFormatLabel(format)}
                  </label>
                ))}
              </div>
            </fieldset>

            <div>
              <Button type="submit" disabled={submitting || formats.length === 0}>
                {submitting ? "Oluşturuluyor…" : "Taslak oluştur"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {loading ? (
        <StatusNotice message="Kural profilleri yükleniyor…" />
      ) : profiles.length === 0 ? (
        <StatusNotice message="Henüz kural profili bulunmuyor." />
      ) : (
        <div className="space-y-3">
          {profiles.map((profile) => (
            <Card key={profile.ruleSetVersionId} className="p-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={profile.status === "active" ? "success" : profile.status === "draft" ? "warning" : "neutral"}>
                      {ruleStatusLabel(profile.status)}
                    </StatusBadge>
                    <StatusBadge tone={profile.isInstitutionVerified ? "success" : "warning"}>
                      {verificationLabel(profile.isInstitutionVerified)}
                    </StatusBadge>
                    <StatusBadge>Sürüm {profile.version}</StatusBadge>
                  </div>
                  <h3 className="text-base font-semibold break-words">
                    {departmentName(profile.departmentId)} · {termName(profile.termId)} · {internshipTypeLabel(profile.internshipType)}
                  </h3>
                  <p className="text-sm text-muted-foreground break-words">
                    Kaynak: {profile.sourceRef} · Belgeler: {profile.acceptedDocumentTypes.map(documentFormatLabel).join(", ")}
                  </p>
                  {profile.calendarRules.length > 0 && (
                    <p className="text-sm text-muted-foreground break-words">
                      Süre kuralları: {profile.calendarRules.map((rule) => `${rule.parameterKey}: ${rule.value}`).join(" · ")}
                    </p>
                  )}
                </div>
                {profile.status === "draft" && (
                  <Button
                    size="sm"
                    disabled={submitting}
                    onClick={() => { void handleActivate(profile); }}
                    className="shrink-0"
                  >
                    Etkinleştir
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
