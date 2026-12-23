import { useMarkerHitAreas } from "./marker-hit-area.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { GlobalWorkerOptions, getDocument, VerbosityLevel } from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api.js";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  formatLocationLabel,
  type FindingLocationGroup,
} from "./findings-model.js";
import { pageRegionToPercentBox } from "./geometry.js";
import { getToneStyles } from "./styles.js";

if (typeof window !== "undefined" && GlobalWorkerOptions.workerSrc !== pdfWorkerUrl) {
  GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

const ZOOM_STEPS = [0.75, 1, 1.25, 1.5, 2] as const;

export interface PdfCanvasViewProps {
  readonly bytes: Uint8Array | null;
  readonly locationGroups: readonly FindingLocationGroup[];
  readonly selectedLocationKey: string | null;
  readonly selectedFindingId: string | null;
  readonly reducedMotion: boolean;
  readonly focusMarkerSignal: number;
  readonly onActivateGroup: (group: FindingLocationGroup) => void;
  readonly onJumpToFindings: () => void;
}

interface PageMeta {
  readonly pageNumber: number;
  readonly baseWidth: number;
  readonly baseHeight: number;
  readonly rotate: number;
}

interface PdfPageCanvasProps {
  readonly pdfDoc: PDFDocumentProxy;
  readonly meta: PageMeta;
  readonly zoom: number;
  readonly groups: readonly FindingLocationGroup[];
  readonly selectedLocationKey: string | null;
  readonly reducedMotion: boolean;
  readonly registerMarkerRef: (locationKey: string, el: HTMLButtonElement | null) => void;
  readonly registerPageRef: (pageNumber: number, el: HTMLElement | null) => void;
  readonly onActivateGroup: (group: FindingLocationGroup) => void;
}

function PdfPageCanvas({
  pdfDoc,
  meta,
  zoom,
  groups,
  selectedLocationKey,
  reducedMotion,
  registerMarkerRef,
  registerPageRef,
  onActivateGroup,
}: PdfPageCanvasProps) {
  const hitAreaRef = useMarkerHitAreas();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel(): void; promise: Promise<void> } | null = null;

    void (async () => {
      try {
        const page = await pdfDoc.getPage(meta.pageNumber);
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (canvas === null) return;
        const context = canvas.getContext("2d");
        if (context === null) return;

        // Varsayılan sayfa döndürmesi (/Rotate) pdfjs viewport'u tarafından uygulanır.
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssViewport = page.getViewport({ scale: zoom });
        const pixelViewport = page.getViewport({ scale: zoom * dpr });

        canvas.width = Math.max(1, Math.floor(pixelViewport.width));
        canvas.height = Math.max(1, Math.floor(pixelViewport.height));

        const task = page.render({
          canvas,
          canvasContext: context,
          viewport: pixelViewport,
        });
        renderTask = task;
        await task.promise;
        if (!cancelled) {
          setRenderError(null);
          // CSS genişlik/yükseklik oranını sarmalayıcıya sabitle.
          canvas.style.width = "100%";
          canvas.style.height = "auto";
          canvas.dataset.renderedWidth = String(Math.round(cssViewport.width));
          canvas.dataset.renderedHeight = String(Math.round(cssViewport.height));
        }
      } catch (error) {
        if (cancelled) return;
        const name = error instanceof Error ? error.name : "";
        if (name === "RenderingCancelledException") return;
        setRenderError("PDF sayfası çizilemedi.");
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, meta.pageNumber, zoom]);

  const stageWidthPx = Math.round(meta.baseWidth * zoom);

  return (
    <section
      ref={(el) => registerPageRef(meta.pageNumber, el)}
      aria-label={`PDF Sayfa ${meta.pageNumber}`}
      data-pdf-page={meta.pageNumber}
      data-pdf-rotate={meta.rotate}
      className="space-y-2"
    >
      <div className="flex items-center justify-between gap-2 text-[13px] font-semibold text-muted-foreground">
        <span>
          Sayfa {meta.pageNumber}
          {meta.rotate !== 0 ? ` (${meta.rotate}° döndürülmüş)` : ""}
        </span>
        {groups.length > 0 && <span>{groups.length} işaretli alan</span>}
      </div>

      <div className="max-w-full overflow-x-auto pb-1">
        <div
          className="relative isolate mx-auto border border-border bg-background shadow-sm"
          style={{
            width: zoom <= 1 ? `min(100%, ${stageWidthPx}px)` : `${stageWidthPx}px`,
            aspectRatio: `${meta.baseWidth} / ${meta.baseHeight}`,
            lineHeight: 0,
          }}
        >
          <canvas
            ref={canvasRef}
            className="block h-full w-full"
            aria-label={`Belge sayfası ${meta.pageNumber}`}
          />
          {renderError !== null && (
            <p role="alert" className="absolute inset-0 flex items-center justify-center bg-background/95 p-4 text-sm text-destructive">
              {renderError}
            </p>
          )}

          {/* Katman doğrudan canvas sınırına yapışır; yakınlaştırma/döndürmede kayma olmaz. */}
          <div ref={hitAreaRef} className="pointer-events-none absolute inset-0" data-pdf-overlay={meta.pageNumber}>
            {groups.map((group) => {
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
                  ref={(el) => registerMarkerRef(group.locationKey, el)}
                  type="button"
                  data-marker-key={group.locationKey}
                  data-marker-selected={isSelected ? "true" : "false"}
                  aria-pressed={isSelected}
                  aria-label={ariaLabel}
                  onClick={() => onActivateGroup(group)}
                  className={
                    "marker-hit-area pointer-events-auto absolute cursor-pointer rounded-xs border-2 text-left focus-visible:z-20 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring " +
                    (isSelected ? "z-10" : "z-0") +
                    (reducedMotion ? "" : " transition-shadow duration-150")
                  }
                  style={{
                    left: `${box.leftPercent}%`,
                    top: `${box.topPercent}%`,
                    width: `${box.widthPercent}%`,
                    height: `${box.heightPercent}%`,
                    outlineOffset: "3px",
                    ...(isSelected ? toneStyles.activeMarkerStyle : toneStyles.markerStyle),
                    borderWidth: 0,
                    outlineStyle: "solid",
                    outlineWidth: "2px",
                    outlineColor: (isSelected ? toneStyles.activeMarkerStyle : toneStyles.markerStyle).borderColor,
                  }}
                >
                  {count > 1 && (
                    <span
                      className="absolute -top-3 -right-1 rounded-full border px-1.5 py-0.5 text-[13px] leading-none font-bold"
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
    </section>
  );
}

export function PdfCanvasView({
  bytes,
  locationGroups,
  selectedLocationKey,
  selectedFindingId,
  reducedMotion,
  focusMarkerSignal,
  onActivateGroup,
  onJumpToFindings,
}: PdfCanvasViewProps) {
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pages, setPages] = useState<readonly PageMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [zoomIndex, setZoomIndex] = useState(1); // 100%
  const [activePage, setActivePage] = useState(1);

  const markerRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const pageRefs = useRef(new Map<number, HTMLElement | null>());
  const zoom = ZOOM_STEPS[zoomIndex] ?? 1;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setPdfDoc(null);
    setPages([]);

    if (bytes === null || bytes.byteLength === 0) {
      setLoading(false);
      setLoadError("PDF içeriği yüklenemedi.");
      return;
    }

    const copied = new Uint8Array(bytes.byteLength);
    copied.set(bytes);
    const loadingTask = getDocument({
      data: copied,
      stopAtErrors: true,
      useSystemFonts: false,
      verbosity: VerbosityLevel.ERRORS,
    });

    let loadedDoc: PDFDocumentProxy | null = null;
    void (async () => {
      try {
        loadedDoc = await loadingTask.promise;
        const jsActions = await loadedDoc.getJSActions();
        if (jsActions !== null && jsActions.size > 0) {
          throw new Error("PDF betiği güvenlik nedeniyle çalıştırılmaz ve belge gösterilemez.");
        }

        const metaList: PageMeta[] = [];
        for (let pageNumber = 1; pageNumber <= loadedDoc.numPages; pageNumber += 1) {
          const page = await loadedDoc.getPage(pageNumber);
          const pageJs = await page.getJSActions();
          if (pageJs !== null && pageJs.size > 0) {
            throw new Error("PDF sayfasındaki betik güvenlik nedeniyle engellendi.");
          }
          const viewport = page.getViewport({ scale: 1 });
          metaList.push({
            pageNumber,
            baseWidth: viewport.width,
            baseHeight: viewport.height,
            rotate: page.rotate ?? 0,
          });
        }

        if (!cancelled) {
          setPdfDoc(loadedDoc);
          setPages(metaList);
          setActivePage(1);
          setLoading(false);
        }
      } catch (error) {
        if (!cancelled) {
          setLoadError(
            error instanceof Error && error.message.length > 0
              ? error.message
              : "PDF dosyası tarayıcıda açılamadı.",
          );
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      void loadingTask.destroy();
    };
  }, [bytes]);

  const groupsByPage = useMemo(() => {
    const map = new Map<number, FindingLocationGroup[]>();
    for (const group of locationGroups) {
      if (group.location.kind !== "page_region") continue;
      if (pages.length > 0 && group.location.page > pages.length) continue;
      const list = map.get(group.location.page) ?? [];
      list.push(group);
      map.set(group.location.page, list);
    }
    return map;
  }, [locationGroups, pages.length]);

  useEffect(() => {
    if (selectedLocationKey === null) return;
    const selectedGroup = locationGroups.find((g) => g.locationKey === selectedLocationKey);
    if (selectedGroup === undefined || selectedGroup.location.kind !== "page_region") return;
    const pageNumber = selectedGroup.location.page;
    setActivePage(pageNumber);
    const markerEl = markerRefs.current.get(selectedLocationKey);
    if (markerEl !== undefined && markerEl !== null) {
      markerEl.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: reducedMotion ? "auto" : "smooth",
      });
    } else {
      const pageEl = pageRefs.current.get(pageNumber);
      pageEl?.scrollIntoView({
        block: "nearest",
        behavior: reducedMotion ? "auto" : "smooth",
      });
    }
  }, [selectedLocationKey, selectedFindingId, locationGroups, reducedMotion]);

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

  function scrollToPage(nextPage: number) {
    const clamped = Math.max(1, Math.min(pages.length, nextPage));
    setActivePage(clamped);
    const el = pageRefs.current.get(clamped);
    el?.scrollIntoView({ block: "start", behavior: reducedMotion ? "auto" : "smooth" });
  }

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

        {pages.length > 1 && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm font-semibold text-foreground hover:bg-secondary disabled:opacity-50"
              disabled={activePage <= 1}
              onClick={() => scrollToPage(activePage - 1)}
            >
              Önceki sayfa
            </button>
            <span className="text-sm font-semibold text-muted-foreground">
              Sayfa {activePage} / {pages.length}
            </span>
            <button
              type="button"
              className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm font-semibold text-foreground hover:bg-secondary disabled:opacity-50"
              disabled={activePage >= pages.length}
              onClick={() => scrollToPage(activePage + 1)}
            >
              Sonraki sayfa
            </button>
          </div>
        )}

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

      {loading ? (
        <p role="status" className="rounded-xl border border-border bg-background p-6 text-sm text-muted-foreground">
          PDF sayfaları hazırlanıyor…
        </p>
      ) : loadError !== null ? (
        <p role="alert" className="rounded-xl border border-destructive bg-[var(--destructive-background)] p-5 text-sm text-destructive">
          {loadError}
        </p>
      ) : pdfDoc !== null ? (
        <div className="space-y-6">
          {pages.map((meta) => (
            <PdfPageCanvas
              key={meta.pageNumber}
              pdfDoc={pdfDoc}
              meta={meta}
              zoom={zoom}
              groups={groupsByPage.get(meta.pageNumber) ?? []}
              selectedLocationKey={selectedLocationKey}
              reducedMotion={reducedMotion}
              registerMarkerRef={(key, el) => {
                if (el === null) markerRefs.current.delete(key);
                else markerRefs.current.set(key, el);
              }}
              registerPageRef={(pageNum, el) => {
                if (el === null) pageRefs.current.delete(pageNum);
                else pageRefs.current.set(pageNum, el);
              }}
              onActivateGroup={onActivateGroup}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
