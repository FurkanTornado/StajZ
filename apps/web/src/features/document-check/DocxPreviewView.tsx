import { useEffect, useMemo, useRef } from "react";
import {
  formatLocationLabel,
  getLocationKey,
  type FindingLocationGroup,
} from "./findings-model.js";
import { splitTextByRange } from "./geometry.js";
import { getToneStyles } from "./styles.js";
import type { DocxSafePreview } from "./types.js";

export interface DocxPreviewViewProps {
  readonly preview: DocxSafePreview;
  readonly locationGroups: readonly FindingLocationGroup[];
  readonly selectedLocationKey: string | null;
  readonly selectedFindingId: string | null;
  readonly reducedMotion: boolean;
  readonly focusMarkerSignal: number;
  readonly onActivateGroup: (group: FindingLocationGroup) => void;
  readonly onJumpToFindings: () => void;
}

function renderPlainOrRangeText(
  text: string,
  group: FindingLocationGroup,
  selectedFindingId: string | null,
) {
  const activeFinding =
    group.findings.find((f) => f.findingId === selectedFindingId) ?? group.findings[0];
  const loc = activeFinding?.location;
  const textRange =
    loc !== undefined && (loc.kind === "docx_paragraph" || loc.kind === "docx_table_cell")
      ? loc.textRange
      : undefined;

  if (text.length === 0) {
    return <span className="font-semibold">Boş bırakılmış</span>;
  }

  const slice = splitTextByRange(text, textRange);
  if (!slice.applied) {
    return <>{text}</>;
  }

  const toneStyles = getToneStyles(group.primaryTone);
  const isSelected = group.findings.some((finding) => finding.findingId === selectedFindingId);
  return (
    <>
      {slice.before}
      <mark
        className="rounded-xs border px-1 py-0.5 font-semibold"
        style={isSelected ? toneStyles.activeSurfaceStyle : toneStyles.surfaceStyle}
      >
        {slice.highlight}
      </mark>
      {slice.after}
    </>
  );
}

export function DocxPreviewView({
  preview,
  locationGroups,
  selectedLocationKey,
  selectedFindingId,
  reducedMotion,
  focusMarkerSignal,
  onActivateGroup,
  onJumpToFindings,
}: DocxPreviewViewProps) {
  const markerRefs = useRef(new Map<string, HTMLButtonElement | null>());

  const groupMap = useMemo(() => {
    const map = new Map<string, FindingLocationGroup>();
    for (const group of locationGroups) {
      if (group.location.kind === "docx_paragraph" || group.location.kind === "docx_table_cell") {
        map.set(group.locationKey, group);
      }
    }
    return map;
  }, [locationGroups]);

  useEffect(() => {
    if (selectedLocationKey === null) return;
    const markerEl = markerRefs.current.get(selectedLocationKey);
    markerEl?.scrollIntoView({
      block: "nearest",
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [selectedLocationKey, selectedFindingId, reducedMotion]);

  useEffect(() => {
    if (focusMarkerSignal === 0 || selectedLocationKey === null) return;
    const markerEl = markerRefs.current.get(selectedLocationKey);
    if (markerEl !== undefined && markerEl !== null) {
      markerEl.focus();
      markerEl.scrollIntoView({
        block: "nearest",
        behavior: reducedMotion ? "auto" : "smooth",
      });
    }
  }, [focusMarkerSignal, selectedLocationKey, reducedMotion]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2">
        <p className="text-[13px] font-semibold text-muted-foreground">
          Güvenli metin önizlemesi · Bağlantı ve makrolar çalıştırılmaz
        </p>
        {selectedFindingId !== null && (
          <button
            type="button"
            className="min-h-11 rounded-lg border border-border bg-secondary px-3 text-sm font-semibold text-foreground hover:bg-muted"
            onClick={onJumpToFindings}
          >
            Bulgu listesine git
          </button>
        )}
      </div>

      <article
        aria-label="DOCX belge içeriği"
        className="mx-auto max-w-3xl space-y-4 rounded-xl border border-border bg-background p-5 shadow-sm sm:p-8"
      >
        {preview.blocks.length === 0 ? (
          <p className="text-sm text-muted-foreground">Bu belgede gösterilecek metin içeriği bulunamadı.</p>
        ) : (
          preview.blocks.map((block) => {
            if (block.kind === "paragraph") {
              const key = getLocationKey(block.location);
              const group = groupMap.get(key);
              if (group === undefined) {
                return (
                  <p
                    key={`p-${block.paragraphIndex}`}
                    data-docx-paragraph={block.paragraphIndex}
                    className="whitespace-pre-wrap break-words text-[15px] leading-7 text-foreground"
                  >
                    {block.text}
                  </p>
                );
              }

              const isSelected = key === selectedLocationKey;
              const toneStyles = getToneStyles(group.primaryTone);
              const count = group.findings.length;

              return (
                <button
                  key={`p-${block.paragraphIndex}`}
                  ref={(el) => {
                    if (el === null) markerRefs.current.delete(key);
                    else markerRefs.current.set(key, el);
                  }}
                  type="button"
                  data-docx-paragraph={block.paragraphIndex}
                  data-marker-key={key}
                  data-marker-selected={isSelected ? "true" : "false"}
                  aria-pressed={isSelected}
                  aria-label={`${group.primaryLabel}, ${formatLocationLabel(group.location)}${count > 1 ? `, ${count} bulgu` : ""}: ${group.findings[0]?.summary ?? ""}`}
                  onClick={() => onActivateGroup(group)}
                  className={
                    "block min-h-11 w-full cursor-pointer rounded-lg border-2 px-3 py-2.5 text-left text-[15px] leading-7 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring " +
                    (reducedMotion ? "" : "transition-shadow duration-150")
                  }
                  style={isSelected ? toneStyles.activeSurfaceStyle : toneStyles.surfaceStyle}
                >
                  <span className="mb-1 flex flex-wrap items-center gap-2 text-[13px] font-semibold">
                    <span className="rounded-md border px-2 py-0.5" style={toneStyles.badgeStyle}>
                      {group.primaryLabel}
                    </span>
                    {count > 1 && <span className="text-foreground">{count} bulgu</span>}
                  </span>
                  <span className="block whitespace-pre-wrap break-words">
                    {renderPlainOrRangeText(block.text, group, selectedFindingId)}
                  </span>
                </button>
              );
            }

            return (
              <div key={`t-${block.tableIndex}`} className="max-w-full overflow-x-auto">
                <table
                  data-docx-table={block.tableIndex}
                  className="w-full border-collapse border border-border text-left text-sm"
                >
                  <tbody>
                    {block.rows.map((row) => (
                      <tr key={`t-${block.tableIndex}-r-${row.rowIndex}`} className="border-b border-border">
                        {row.cells.map((cell) => {
                          const key = getLocationKey(cell.location);
                          const group = groupMap.get(key);
                          if (group === undefined) {
                            return (
                              <td
                                key={key}
                                data-docx-cell={`${block.tableIndex}:${row.rowIndex}:${cell.cellIndex}`}
                                className="border border-border px-3 py-2.5 align-top whitespace-pre-wrap break-words text-foreground"
                              >
                                {cell.text}
                              </td>
                            );
                          }

                          const isSelected = key === selectedLocationKey;
                          const toneStyles = getToneStyles(group.primaryTone);
                          const count = group.findings.length;

                          return (
                            <td
                              key={key}
                              data-docx-cell={`${block.tableIndex}:${row.rowIndex}:${cell.cellIndex}`}
                              className="border border-border p-1 align-top"
                            >
                              <button
                                ref={(el) => {
                                  if (el === null) markerRefs.current.delete(key);
                                  else markerRefs.current.set(key, el);
                                }}
                                type="button"
                                data-marker-key={key}
                                data-marker-selected={isSelected ? "true" : "false"}
                                aria-pressed={isSelected}
                                aria-label={`${group.primaryLabel}, ${formatLocationLabel(group.location)}${count > 1 ? `, ${count} bulgu` : ""}: ${group.findings[0]?.summary ?? ""}`}
                                onClick={() => onActivateGroup(group)}
                                className={
                                  "block min-h-11 w-full cursor-pointer rounded-md border-2 px-2.5 py-2 text-left text-sm focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring " +
                                  (reducedMotion ? "" : "transition-shadow duration-150")
                                }
                                style={isSelected ? toneStyles.activeSurfaceStyle : toneStyles.surfaceStyle}
                              >
                                <span className="mb-1 flex flex-wrap items-center gap-1.5 text-[13px] font-semibold">
                                  <span className="rounded border px-1.5 py-0.5 leading-tight" style={toneStyles.badgeStyle}>
                                    {group.primaryLabel}
                                  </span>
                                  {count > 1 && <span>{count} bulgu</span>}
                                </span>
                                <span className="block whitespace-pre-wrap break-words">
                                  {renderPlainOrRangeText(cell.text, group, selectedFindingId)}
                                </span>
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })
        )}
      </article>
    </div>
  );
}
