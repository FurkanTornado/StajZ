import { useEffect, useMemo, useRef, useState } from "react";
import {
  formatLocationLabel,
  type FindingLocationGroup,
} from "./findings-model.js";
import {
  columnLettersToIndex,
  indexToColumnLetters,
  isXlsxCellInRange,
  parseXlsxRange,
} from "./geometry.js";
import { getToneStyles } from "./styles.js";
import type { XlsxPreviewCell, XlsxPreviewSheet, XlsxSafePreview } from "./types.js";

export interface XlsxPreviewViewProps {
  readonly preview: XlsxSafePreview;
  readonly locationGroups: readonly FindingLocationGroup[];
  readonly selectedLocationKey: string | null;
  readonly selectedFindingId: string | null;
  readonly reducedMotion: boolean;
  readonly focusMarkerSignal: number;
  readonly onActivateGroup: (group: FindingLocationGroup) => void;
  readonly onJumpToFindings: () => void;
}

function buildGridDimensions(sheet: XlsxPreviewSheet, sheetGroups: readonly FindingLocationGroup[]) {
  const rowSet = new Set<number>();
  let maxColIndex = 0;

  for (const row of sheet.rows) {
    if (row.rowIndex >= 1) rowSet.add(row.rowIndex);
    for (const cell of row.cells) {
      if (cell.row >= 1) rowSet.add(cell.row);
      const colIdx = columnLettersToIndex(cell.column);
      if (colIdx > maxColIndex) maxColIndex = colIdx;
    }
  }

  for (const group of sheetGroups) {
    if (group.location.kind !== "xlsx_cell") continue;
    const parsed = parseXlsxRange(group.location.range);
    if (parsed === null) continue;
    if (parsed.end.columnIndex > maxColIndex) maxColIndex = parsed.end.columnIndex;
    // Aralık içindeki satırları en fazla 25 ek satırla sınırlı göster.
    const cappedEndRow = Math.min(parsed.end.row, parsed.start.row + 24);
    for (let r = parsed.start.row; r <= cappedEndRow; r += 1) {
      rowSet.add(r);
    }
  }

  const columns: string[] = [];
  for (let c = 1; c <= Math.max(maxColIndex, 1); c += 1) {
    columns.push(indexToColumnLetters(c));
  }
  const rows = [...rowSet].sort((a, b) => a - b);

  const cellByCoord = new Map<string, XlsxPreviewCell>();
  for (const row of sheet.rows) {
    for (const cell of row.cells) {
      cellByCoord.set(`${cell.column.toUpperCase()}:${cell.row}`, cell);
    }
  }

  return { columns, rows, cellByCoord };
}

export function XlsxPreviewView({
  preview,
  locationGroups,
  selectedLocationKey,
  selectedFindingId,
  reducedMotion,
  focusMarkerSignal,
  onActivateGroup,
  onJumpToFindings,
}: XlsxPreviewViewProps) {
  const [activeSheetName, setActiveSheetName] = useState<string>(
    () => preview.sheets[0]?.sheetName ?? "",
  );
  const markerRefs = useRef(new Map<string, HTMLButtonElement | null>());

  useEffect(() => {
    if (!preview.sheets.some((sheet) => sheet.sheetName === activeSheetName)) {
      setActiveSheetName(preview.sheets[0]?.sheetName ?? "");
    }
  }, [preview.sheets, activeSheetName]);

  const sheetGroupsMap = useMemo(() => {
    const map = new Map<string, FindingLocationGroup[]>();
    for (const group of locationGroups) {
      if (group.location.kind !== "xlsx_cell") continue;
      const list = map.get(group.location.sheetName) ?? [];
      list.push(group);
      map.set(group.location.sheetName, list);
    }
    return map;
  }, [locationGroups]);

  // Farklı sayfadaki bulgu seçilince ilgili çalışma sayfası sekmesine otomatik geç.
  useEffect(() => {
    if (selectedLocationKey === null) return;
    const selectedGroup = locationGroups.find((g) => g.locationKey === selectedLocationKey);
    if (selectedGroup === undefined || selectedGroup.location.kind !== "xlsx_cell") return;
    if (selectedGroup.location.sheetName !== activeSheetName) {
      setActiveSheetName(selectedGroup.location.sheetName);
    }
  }, [selectedLocationKey, selectedFindingId, locationGroups, activeSheetName]);

  useEffect(() => {
    if (selectedLocationKey === null) return;
    const markerEl = markerRefs.current.get(selectedLocationKey);
    markerEl?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [selectedLocationKey, selectedFindingId, activeSheetName, reducedMotion]);

  useEffect(() => {
    if (focusMarkerSignal === 0 || selectedLocationKey === null) return;
    const markerEl = markerRefs.current.get(selectedLocationKey);
    if (markerEl !== undefined && markerEl !== null) {
      markerEl.focus();
      markerEl.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: reducedMotion ? "auto" : "smooth",
      });
    }
  }, [focusMarkerSignal, selectedLocationKey, activeSheetName, reducedMotion]);

  const currentSheet =
    preview.sheets.find((sheet) => sheet.sheetName === activeSheetName) ?? preview.sheets[0];

  const currentSheetGroups = useMemo(
    () => (currentSheet !== undefined ? (sheetGroupsMap.get(currentSheet.sheetName) ?? []) : []),
    [currentSheet, sheetGroupsMap],
  );

  const grid = useMemo(
    () => (currentSheet !== undefined ? buildGridDimensions(currentSheet, currentSheetGroups) : null),
    [currentSheet, currentSheetGroups],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2">
        <div role="tablist" aria-label="Çalışma sayfaları" className="flex flex-wrap gap-2">
          {preview.sheets.map((sheet) => {
            const selected = sheet.sheetName === currentSheet?.sheetName;
            const count = (sheetGroupsMap.get(sheet.sheetName) ?? []).reduce(
              (acc, group) => acc + group.findings.length,
              0,
            );
            return (
              <button
                key={sheet.sheetName}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveSheetName(sheet.sheetName)}
                className={
                  "min-h-11 cursor-pointer rounded-lg border px-3.5 text-sm font-semibold focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring " +
                  (selected
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-secondary text-foreground hover:bg-muted")
                }
              >
                <span>{sheet.sheetName}</span>
                {count > 0 && (
                  <span
                    className={
                      "ml-2 rounded-full px-2 py-0.5 text-[13px] " +
                      (selected ? "bg-accent text-accent-foreground" : "bg-background text-foreground")
                    }
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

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

      {currentSheet === undefined || grid === null || grid.rows.length === 0 ? (
        <p className="rounded-xl border border-border bg-background p-6 text-sm text-muted-foreground">
          Bu çalışma sayfasında gösterilecek hücre bulunamadı.
        </p>
      ) : (
        <div
          role="tabpanel"
          aria-label={`Çalışma sayfası ${currentSheet.sheetName}`}
          className="max-w-full overflow-x-auto rounded-xl border border-border bg-background shadow-sm"
        >
          <table className="w-full min-w-[26rem] border-collapse text-left text-sm">
            <thead>
              <tr className="bg-muted text-muted-foreground">
                <th scope="col" className="w-12 border border-border px-2 py-2.5 text-center text-[13px] font-semibold">
                  #
                </th>
                {grid.columns.map((column) => (
                  <th
                    key={column}
                    scope="col"
                    className="border border-border px-3 py-2.5 text-center text-[13px] font-semibold"
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grid.rows.map((rowNumber) => (
                <tr key={rowNumber}>
                  <th
                    scope="row"
                    className="border border-border bg-muted px-2 py-2.5 text-center text-[13px] font-semibold text-muted-foreground"
                  >
                    {rowNumber}
                  </th>
                  {grid.columns.map((column) => {
                    const address = `${column}${rowNumber}`;
                    const cell = grid.cellByCoord.get(`${column}:${rowNumber}`);
                    const matchingGroups = currentSheetGroups.filter(
                      (group) =>
                        group.location.kind === "xlsx_cell" &&
                        isXlsxCellInRange(column, rowNumber, group.location.range),
                    );

                    const activeMatch =
                      matchingGroups.find((g) => g.locationKey === selectedLocationKey) ??
                      matchingGroups[0];

                    const displayText =
                      cell === undefined
                        ? ""
                        : cell.valueStatus === "formula_missing_value"
                          ? "Değer okunamadı (formül)"
                          : cell.text;

                    if (activeMatch === undefined) {
                      return (
                        <td
                          key={address}
                          data-xlsx-cell={address}
                          className={
                            "border border-border px-3 py-2.5 align-top whitespace-pre-wrap break-words " +
                            (rowNumber === 1 ? "font-semibold" : "font-normal")
                          }
                        >
                          {displayText}
                        </td>
                      );
                    }

                    const isSelected = activeMatch.locationKey === selectedLocationKey;
                    const toneStyles = getToneStyles(activeMatch.primaryTone);
                    const totalFindingsHere = matchingGroups.reduce(
                      (sum, g) => sum + g.findings.length,
                      0,
                    );
                    const parsedRange =
                      activeMatch.location.kind === "xlsx_cell"
                        ? parseXlsxRange(activeMatch.location.range)
                        : null;
                    const isRangeAnchor =
                      parsedRange !== null &&
                      parsedRange.start.column === column &&
                      parsedRange.start.row === rowNumber;

                    return (
                      <td
                        key={address}
                        data-xlsx-cell={address}
                        data-xlsx-highlighted="true"
                        className="border border-border p-1 align-top"
                      >
                        <button
                          ref={(el) => {
                            if (isRangeAnchor) {
                              if (el === null) markerRefs.current.delete(activeMatch.locationKey);
                              else markerRefs.current.set(activeMatch.locationKey, el);
                            }
                          }}
                          type="button"
                          data-marker-key={activeMatch.locationKey}
                          data-marker-selected={isSelected ? "true" : "false"}
                          aria-pressed={isSelected}
                          aria-label={`${activeMatch.primaryLabel}, ${formatLocationLabel(activeMatch.location)}${totalFindingsHere > 1 ? `, ${totalFindingsHere} bulgu` : ""}: ${activeMatch.findings[0]?.summary ?? ""}`}
                          onClick={() => onActivateGroup(activeMatch)}
                          className={
                            "block min-h-11 w-full cursor-pointer rounded-md border-2 px-2.5 py-2 text-left text-sm focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring " +
                            (reducedMotion ? "" : "transition-shadow duration-150")
                          }
                          style={isSelected ? toneStyles.activeSurfaceStyle : toneStyles.surfaceStyle}
                        >
                          <span className="block whitespace-pre-wrap break-words font-semibold">
                            {displayText.length > 0 ? displayText : "Boş hücre"}
                          </span>
                          {isRangeAnchor && totalFindingsHere > 1 && (
                            <span
                              className="mt-1 inline-block rounded border px-1.5 py-0.5 text-[13px] leading-tight font-semibold"
                              style={toneStyles.badgeStyle}
                            >
                              {totalFindingsHere} bulgu
                            </span>
                          )}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
