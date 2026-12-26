import { useMarkerHitAreas } from "./marker-hit-area.js";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  formatLocationLabel,
  type FindingLocationGroup,
} from "./findings-model.js";
import { pageRegionToPercentBox } from "./geometry.js";
import { getToneStyles } from "./styles.js";
import type { ImageSafePreview } from "./types.js";

const ZOOM_STEPS = [0.75, 1, 1.25, 1.5, 2] as const;

export interface ImageCanvasViewProps {
  readonly preview: ImageSafePreview;
  readonly bytes: Uint8Array | null;
  readonly mimeType: string;
  readonly locationGroups: readonly FindingLocationGroup[];
  readonly selectedLocationKey: string | null;
  readonly selectedFindingId: string | null;
  readonly reducedMotion: boolean;
  readonly focusMarkerSignal: number;
  readonly onActivateGroup: (group: FindingLocationGroup) => void;
  readonly onJumpToFindings: () => void;
}

export function ImageCanvasView({
  preview,
  bytes,
  mimeType,
  locationGroups,
  selectedLocationKey,
  selectedFindingId,
  reducedMotion,
  focusMarkerSignal,
  onActivateGroup,
  onJumpToFindings,
}: ImageCanvasViewProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [zoomIndex, setZoomIndex] = useState(1);
  const hitAreaRef = useMarkerHitAreas();
  const markerRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const zoom = ZOOM_STEPS[zoomIndex] ?? 1;

  useEffect(() => {
    if (bytes === null || bytes.byteLength === 0) {
      setObjectUrl(null);
      return;
    }
    const safeBytes = new Uint8Array(bytes.byteLength);
    safeBytes.set(bytes);
    const blob = new Blob([safeBytes], {
      type: mimeType.startsWith("image/") ? mimeType : "image/png",
    });
    const url = URL.createObjectURL(blob);
    setObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [bytes, mimeType]);

  const page1Groups = useMemo(
    () => locationGroups.filter((group) => group.location.kind === "page_region" && group.location.page === 1),
    [locationGroups],
  );

  useEffect(() => {
    if (selectedLocationKey === null) return;
    const markerEl = markerRefs.current.get(selectedLocationKey);
    markerEl?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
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
        inline: "nearest",
        behavior: reducedMotion ? "auto" : "smooth",
      });
    }
  }, [focusMarkerSignal, selectedLocationKey, reducedMotion]);

  const baseWidth = Math.max(preview.width, 320);
  const baseHeight = Math.max(preview.height, 200);
  const stageWidthPx = Math.round(baseWidth * zoom);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="min-h-11 min-w-11 rounded-lg border border-border bg-background px-3 text-sm font-semibold text-foreground hover:bg-secondary disabled:opacity-50"
            aria-label="Uzaklaştır"
            disabled={zoomIndex <= 0}
            onClick={() => setZoomIndex((idx) => Math.max(0, idx - 1))}
          >
            −
          </button>
          <span className="min-w-14 text-center text-sm font-semibold" data-zoom-percent={Math.round(zoom * 100)}>
            %{Math.round(zoom * 100)}
          </span>
          <button
            type="button"
            className="min-h-11 min-w-11 rounded-lg border border-border bg-background px-3 text-sm font-semibold text-foreground hover:bg-secondary disabled:opacity-50"
            aria-label="Yakınlaştır"
            disabled={zoomIndex >= ZOOM_STEPS.length - 1}
            onClick={() => setZoomIndex((idx) => Math.min(ZOOM_STEPS.length - 1, idx + 1))}
          >
            +
          </button>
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

      {objectUrl === null ? (
        <p role="alert" className="rounded-xl border border-destructive bg-[var(--destructive-background)] p-5 text-sm text-destructive">
          Belge görüntüsü yüklenemedi.
        </p>
      ) : (
        <div className="max-w-full overflow-x-auto pb-1">
          <div
            className="relative isolate mx-auto border border-border bg-background shadow-sm"
            style={{
              width: zoom <= 1 ? `min(100%, ${stageWidthPx}px)` : `${stageWidthPx}px`,
              aspectRatio: `${baseWidth} / ${baseHeight}`,
              lineHeight: 0,
            }}
          >
            <img
              src={objectUrl}
              alt="Yüklenen belge görüntüsü"
              className="block h-full w-full select-none object-fill"
              draggable={false}
            />
            <div ref={hitAreaRef} className="pointer-events-none absolute inset-0" data-image-overlay="1">
              {page1Groups.map((group) => {
                if (group.location.kind !== "page_region") return null;
                const box = pageRegionToPercentBox(group.location);
                if (box === null) return null;
                const isSelected = group.locationKey === selectedLocationKey;
                const toneStyles = getToneStyles(group.primaryTone);
                const count = group.findings.length;
                const ariaLabel = `${group.primaryLabel}, ${formatLocationLabel(group.location)}${count > 1 ? `, ${count} bulgu` : ""}: ${group.findings[0]?.summary ?? ""}`;

                return (
                  <button
                    key={group.locationKey}
                    ref={(el) => {
                      if (el === null) markerRefs.current.delete(group.locationKey);
                      else markerRefs.current.set(group.locationKey, el);
                    }}
                    type="button"
                    data-marker-key={group.locationKey}
                    data-marker-selected={isSelected ? "true" : "false"}
                    aria-pressed={isSelected}
                    aria-label={ariaLabel}
                    onClick={() => onActivateGroup(group)}
                    className={
                      "marker-hit-area pointer-events-auto absolute cursor-pointer text-left focus-visible:z-20 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring " +
                      (isSelected ? "z-10" : "z-0") +
                      (reducedMotion ? "" : " transition-shadow duration-150")
                    }
                    style={{
                      left: `${box.leftPercent}%`,
                      top: `${box.topPercent}%`,
                      width: `${box.widthPercent}%`,
                      height: `${box.heightPercent}%`,
                      border: "none",
                      borderRadius: "2px",
                      ...(isSelected ? toneStyles.activeMarkerStyle : toneStyles.markerStyle),
                    }}
                    data-marker-badge-side="right"
                  >
                    {count > 1 && (
                      <span
                        data-marker-badge="true"
                        className="marker-count-badge rounded-full border px-1 py-0.5 text-[11px] leading-none font-bold"
                        style={toneStyles.badgeStyle}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
