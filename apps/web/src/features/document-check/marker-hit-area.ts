import { useCallback } from "react";

type Rect = { left: number; right: number; top: number; bottom: number };
type HorizontalBounds = Pick<Rect, "left" | "right">;

const MARKER_BADGE_GAP = 8;

export function getMarkerBadgeSide(
  marker: HorizontalBounds,
  overlay: HorizontalBounds,
  badgeWidth: number,
): "left" | "right" {
  return overlay.right - marker.right >= badgeWidth + MARKER_BADGE_GAP ? "right" : "left";
}

export function markerExpansion(box: Rect, others: Rect[]): { x: number; y: number } {
  let x = Math.max(0, (44 - (box.right - box.left)) / 2);
  let y = Math.max(0, (44 - (box.bottom - box.top)) / 2);
  for (const other of others) {
    const horizontalGap = Math.max(other.left - box.right, box.left - other.right);
    const verticalGap = Math.max(other.top - box.bottom, box.top - other.bottom);
    if (horizontalGap > 0) x = Math.min(x, horizontalGap / 2);
    if (verticalGap > 0) y = Math.min(y, verticalGap / 2);
    if (horizontalGap <= 0 && verticalGap <= 0) {
      x = 0;
      y = 0;
    }
  }
  return { x, y };
}

export function useMarkerHitAreas() {
  return useCallback((overlay: HTMLDivElement | null) => {
    if (!overlay) return;
    const update = () => {
      const markers = Array.from(overlay.querySelectorAll<HTMLElement>("[data-marker-key]"));
      const boxes = markers.map((marker) => marker.getBoundingClientRect());
      const overlayBox = overlay.getBoundingClientRect();
      markers.forEach((marker, index) => {
        const expansion = markerExpansion(boxes[index]!, boxes.filter((_, otherIndex) => otherIndex !== index));
        marker.style.setProperty("--marker-hit-x", `${expansion.x}px`);
        marker.style.setProperty("--marker-hit-y", `${expansion.y}px`);
        const badge = marker.querySelector<HTMLElement>("[data-marker-badge]");
        if (badge !== null) {
          marker.dataset.markerBadgeSide = getMarkerBadgeSide(
            boxes[index]!,
            overlayBox,
            badge.getBoundingClientRect().width,
          );
        }
      });
    };
    const resize = new ResizeObserver(update);
    resize.observe(overlay);
    const mutation = new MutationObserver(update);
    mutation.observe(overlay, { childList: true, subtree: true });
    update();
    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
  }, []);
}
