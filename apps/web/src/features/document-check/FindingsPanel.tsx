import { useEffect, useMemo, useRef, useState } from "react";
import {
  formatLocationLabel,
  getCoLocatedFindings,
  getFindingPresentation,
  sortFindingsForDisplay,
  statusFilterLabel,
  type FindingsSummary,
} from "./findings-model.js";
import { getToneStyles } from "./styles.js";
import type { DocumentFindingItem, ResultStatus } from "./types.js";

const FILTER_OPTIONS: readonly (ResultStatus | "all")[] = [
  "all",
  "issue",
  "uncertain",
  "pass",
  "not_applicable",
  "technical_error",
];

export interface FindingsPanelProps {
  readonly findings: readonly DocumentFindingItem[];
  readonly summary: FindingsSummary;
  readonly selectedFindingId: string | null;
  readonly reducedMotion: boolean;
  readonly focusFindingSignal: number;
  readonly actionHintLabel?: string;
  readonly onSelectFinding: (findingId: string) => void;
  readonly onJumpToMarker: (finding: DocumentFindingItem) => void;
}

export function FindingsPanel({
  findings,
  summary,
  selectedFindingId,
  reducedMotion,
  focusFindingSignal,
  actionHintLabel = "Ne yapılmalı?",
  onSelectFinding,
  onJumpToMarker,
}: FindingsPanelProps) {
  const [filter, setFilter] = useState<ResultStatus | "all">("all");
  const itemRefs = useRef(new Map<string, HTMLButtonElement | null>());

  const sortedFindings = useMemo(() => sortFindingsForDisplay(findings), [findings]);
  const visibleFindings = useMemo(
    () => (filter === "all" ? sortedFindings : sortedFindings.filter((item) => item.status === filter)),
    [sortedFindings, filter],
  );

  // Seçili bulgu aktif filtrenin dışında kalırsa filtreyi "Tümü"ne çek.
  useEffect(() => {
    if (selectedFindingId === null || filter === "all") return;
    const stillVisible = visibleFindings.some((item) => item.findingId === selectedFindingId);
    if (!stillVisible) {
      setFilter("all");
    }
  }, [selectedFindingId, filter, visibleFindings]);

  useEffect(() => {
    if (selectedFindingId === null) return;
    const el = itemRefs.current.get(selectedFindingId);
    el?.scrollIntoView({
      block: "nearest",
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [selectedFindingId, reducedMotion]);

  useEffect(() => {
    if (focusFindingSignal === 0 || selectedFindingId === null) return;
    const el = itemRefs.current.get(selectedFindingId);
    if (el !== undefined && el !== null) {
      el.focus();
      el.scrollIntoView({
        block: "nearest",
        behavior: reducedMotion ? "auto" : "smooth",
      });
    }
  }, [focusFindingSignal, selectedFindingId, reducedMotion]);

  const coLocated = useMemo(
    () => getCoLocatedFindings(sortedFindings, selectedFindingId),
    [sortedFindings, selectedFindingId],
  );

  const presentStatuses = useMemo(() => {
    const set = new Set<ResultStatus>();
    for (const item of findings) {
      set.add(item.status);
    }
    return set;
  }, [findings]);

  return (
    <aside aria-labelledby="findings-panel-title" className="flex min-w-0 flex-col gap-4">
      <div>
        <h2 id="findings-panel-title" className="text-xl font-semibold text-foreground">
          Bu belgede
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Bir bulgu seçince belgede yeri belirginleşir.
        </p>
      </div>

      {findings.length > 0 && (
        <div role="group" aria-label="Duruma göre filtrele" className="flex flex-wrap gap-1.5">
          {FILTER_OPTIONS.filter((option) => option === "all" || presentStatuses.has(option)).map((option) => {
            const active = filter === option;
            return (
              <button
                key={option}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(option)}
                className={
                  "min-h-11 cursor-pointer rounded-lg border px-3 py-1.5 text-[13px] font-semibold focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring " +
                  (active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-secondary text-foreground hover:bg-muted")
                }
              >
                {statusFilterLabel(option)}
              </button>
            );
          })}
        </div>
      )}

      {coLocated.length > 1 && (
        <section
          aria-label="Aynı konumdaki bulgular"
          className="space-y-2 rounded-xl border border-border bg-secondary p-3"
        >
          <p className="text-[13px] font-semibold text-foreground">
            Bu konumda {coLocated.length} bulgu var:
          </p>
          <div className="flex flex-wrap gap-1.5">
            {coLocated.map((item, idx) => {
              const isCurrent = item.findingId === selectedFindingId;
              const pres = getFindingPresentation(item);
              return (
                <button
                  key={item.findingId}
                  type="button"
                  aria-pressed={isCurrent}
                  onClick={() => onSelectFinding(item.findingId)}
                  className={
                    "min-h-11 cursor-pointer rounded-lg border px-3 py-1.5 text-[13px] font-semibold focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring " +
                    (isCurrent
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-muted")
                  }
                >
                  {idx + 1}. {pres.label} ({item.ruleId})
                </button>
              );
            })}
          </div>
        </section>
      )}

      {findings.length === 0 ? (
        <div
          role="status"
          className="rounded-xl border border-border bg-secondary p-5 text-sm leading-6 text-foreground"
        >
          <p className="font-semibold">Bu sürüm için kayıtlı bulgu bulunmuyor.</p>
          <p className="mt-1 text-muted-foreground">
            Belge içeriğini soldaki alandan inceleyebilirsiniz.
          </p>
        </div>
      ) : (
        <ul className="space-y-2.5" aria-label="Belge bulguları">
          {visibleFindings.map((finding) => {
            const isSelected = finding.findingId === selectedFindingId;
            const presentation = getFindingPresentation(finding);
            const toneStyles = getToneStyles(presentation.tone);
            const locationLabel = formatLocationLabel(finding.location);
            const hasDocumentMarker = finding.location.kind !== "document";

            return (
              <li
                key={finding.findingId}
                data-finding-id={finding.findingId}
                data-finding-selected={isSelected ? "true" : "false"}
                className={
                  "rounded-xl border " +
                  (isSelected
                    ? "border-primary bg-primary text-primary-foreground shadow-sm"
                    : "border-border bg-secondary text-foreground hover:border-foreground/30") +
                  (reducedMotion ? "" : " transition-colors duration-150")
                }
              >
                <button
                  ref={(el) => {
                    if (el === null) itemRefs.current.delete(finding.findingId);
                    else itemRefs.current.set(finding.findingId, el);
                  }}
                  type="button"
                  aria-expanded={isSelected}
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => onSelectFinding(finding.findingId)}
                  className="block min-h-11 w-full cursor-pointer rounded-xl p-4 text-left focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className="inline-flex items-center rounded-md border px-2 py-0.5 text-[13px] font-semibold"
                        style={isSelected ? toneStyles.activeBadgeStyle : toneStyles.badgeStyle}
                      >
                        {presentation.label}
                      </span>
                      {finding.aiExecution?.isMock === true && (
                        <span
                          data-finding-mock-badge="true"
                          className={
                            "inline-flex items-center rounded-md px-2 py-0.5 text-[13px] font-semibold " +
                            (isSelected
                              ? "bg-accent text-accent-foreground"
                              : "border border-border bg-background text-foreground")
                          }
                        >
                          Mock AI
                        </span>
                      )}
                    </div>
                    <span
                      className={
                        "text-[13px] font-medium " +
                        (isSelected ? "text-primary-foreground/80" : "text-muted-foreground")
                      }
                    >
                      {locationLabel}
                    </span>
                  </div>

                  <p className="mt-2.5 text-sm font-semibold leading-5 break-words">
                    {finding.summary}
                  </p>
                </button>

                {isSelected && (
                  <div className="space-y-3 border-t border-white/15 px-4 pt-3 pb-4 text-sm leading-6">
                    {(finding.expectedValue !== undefined || finding.observedValue !== undefined) && (
                      <dl className="space-y-1.5 rounded-lg bg-white/10 p-3 text-[13px]">
                        {finding.expectedValue !== undefined && (
                          <div>
                            <dt className="font-semibold text-accent">Beklenen</dt>
                            <dd className="break-words text-primary-foreground">{finding.expectedValue}</dd>
                          </div>
                        )}
                        {finding.observedValue !== undefined && (
                          <div>
                            <dt className="font-semibold text-accent">Bulunan</dt>
                            <dd className="break-words text-primary-foreground">{finding.observedValue}</dd>
                          </div>
                        )}
                      </dl>
                    )}

                    <p className="break-words text-primary-foreground/95">
                      <span className="font-semibold text-accent">{actionHintLabel} </span>
                      {finding.recommendedAction}
                    </p>

                    {presentation.isTechnicalError && (
                      <p
                        role="note"
                        className="rounded-lg border border-white/25 bg-white/10 px-3 py-2 text-[13px] text-primary-foreground"
                      >
                        Bu sonuç sistem veya analiz servisi kaynaklı bir teknik hatadır; belge eksikliği sayılmaz ve gönderimi engellemez.
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 text-[13px] text-primary-foreground/80">
                      <span>Kural {finding.ruleId}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {presentation.blocksSubmission
                          ? "Gönderimi engeller"
                          : "Gönderimi engellemez"}
                      </span>
                      {finding.aiExecution?.isMock === true && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="rounded bg-accent px-2 py-0.5 font-semibold text-accent-foreground">
                            Mock AI sonucu
                          </span>
                        </>
                      )}
                    </div>

                    {hasDocumentMarker ? (
                      <button
                        type="button"
                        onClick={() => onJumpToMarker(finding)}
                        className="min-h-11 w-full cursor-pointer rounded-lg bg-accent px-3.5 py-2 text-sm font-semibold text-accent-foreground hover:opacity-90 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        Belgedeki işarete git
                      </button>
                    ) : (
                      <p className="text-[13px] text-primary-foreground/80">
                        Bu bulgu belgenin geneline aittir; belge üzerinde tek bir nokta işaretlenmez.
                      </p>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-1 space-y-1.5 border-t border-border pt-3 text-[13px] leading-5 text-muted-foreground">
        <p>
          Yalnızca kesin eksikler gönderimi engeller. Komisyon incelemesi uyarıları, belirsiz sonuçlar ve teknik hatalar gönderimi engellemez.
        </p>
        {summary.hasMockAi && (
          <p className="font-semibold text-foreground">
            Bu ekranda mock AI sonuçları etiketli olarak gösterilir.
          </p>
        )}
      </div>
    </aside>
  );
}
