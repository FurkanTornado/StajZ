import { useCallback } from "react";

type Rect = { left:number; right:number; top:number; bottom:number };

export function markerExpansion(box: Rect, others: Rect[]): { x:number; y:number } {
  let x = Math.max(0,(44-(box.right-box.left))/2);
  let y = Math.max(0,(44-(box.bottom-box.top))/2);
  for (const other of others) {
    const horizontalGap = Math.max(other.left-box.right,box.left-other.right);
    const verticalGap = Math.max(other.top-box.bottom,box.top-other.bottom);
    if (horizontalGap > 0) x = Math.min(x,horizontalGap/2);
    if (verticalGap > 0) y = Math.min(y,verticalGap/2);
    if (horizontalGap <= 0 && verticalGap <= 0) { x = 0; y = 0; }
  }
  return { x,y };
}

export function useMarkerHitAreas() {
  return useCallback((overlay: HTMLDivElement | null) => {
    if (!overlay) return;
    const update = () => {
      const markers = Array.from(overlay.querySelectorAll<HTMLElement>("[data-marker-key]"));
      const boxes = markers.map(marker => marker.getBoundingClientRect());
      markers.forEach((marker,i) => {
        const expansion = markerExpansion(boxes[i]!,boxes.filter((_,j) => i !== j));
        marker.style.setProperty("--marker-hit-x", expansion.x + "px");
        marker.style.setProperty("--marker-hit-y", expansion.y + "px");
      });
    };
    const resize = new ResizeObserver(update);
    resize.observe(overlay);
    const mutation = new MutationObserver(update);
    mutation.observe(overlay,{ childList:true,subtree:true });
    update();
    return () => { resize.disconnect(); mutation.disconnect(); };
  },[]);
}
