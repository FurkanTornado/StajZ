import type { CSSProperties } from "react";
import type { FindingTone } from "./findings-model.js";

export interface ToneStyleSet {
  readonly badgeStyle: CSSProperties;
  readonly activeBadgeStyle: CSSProperties;
  readonly markerStyle: CSSProperties;
  readonly activeMarkerStyle: CSSProperties;
  readonly surfaceStyle: CSSProperties;
  readonly activeSurfaceStyle: CSSProperties;
}

/**
 * Belge üzerindeki işaret dolgusu düşük opaklık ve `mix-blend-mode: multiply` kullanır;
 * böylece altındaki koyu belge yazısı solmaz ve okunur kalır.
 */
export function getToneStyles(tone: FindingTone): ToneStyleSet {
  switch (tone) {
    case "blocking":
      return {
        badgeStyle: {
          color: "var(--destructive)",
          backgroundColor: "var(--destructive-background)",
          borderColor: "var(--destructive)",
        },
        activeBadgeStyle: {
          color: "var(--destructive)",
          backgroundColor: "var(--destructive-background)",
          borderColor: "var(--destructive)",
        },
        markerStyle: {
          borderColor: "var(--destructive)",
          backgroundColor: "color-mix(in srgb, var(--destructive) 12%, transparent)",
          mixBlendMode: "multiply",
          color: "var(--destructive)",
        },
        activeMarkerStyle: {
          borderColor: "var(--destructive)",
          backgroundColor: "color-mix(in srgb, var(--destructive) 20%, transparent)",
          mixBlendMode: "multiply",
          boxShadow: "0 0 0 3px var(--destructive)",
          color: "var(--destructive)",
        },
        surfaceStyle: {
          borderColor: "var(--destructive)",
          backgroundColor: "var(--destructive-background)",
          color: "var(--foreground)",
        },
        activeSurfaceStyle: {
          borderColor: "var(--destructive)",
          backgroundColor: "var(--destructive-background)",
          boxShadow: "0 0 0 2px var(--destructive)",
          color: "var(--foreground)",
        },
      };

    case "review":
      return {
        badgeStyle: {
          color: "var(--warning)",
          backgroundColor: "var(--warning-background)",
          borderColor: "var(--warning)",
        },
        activeBadgeStyle: {
          color: "var(--warning)",
          backgroundColor: "var(--warning-background)",
          borderColor: "var(--warning)",
        },
        markerStyle: {
          borderColor: "var(--warning)",
          backgroundColor: "color-mix(in srgb, var(--warning) 14%, transparent)",
          mixBlendMode: "multiply",
          color: "var(--warning)",
        },
        activeMarkerStyle: {
          borderColor: "var(--warning)",
          backgroundColor: "color-mix(in srgb, var(--warning) 22%, transparent)",
          mixBlendMode: "multiply",
          boxShadow: "0 0 0 3px var(--warning)",
          color: "var(--warning)",
        },
        surfaceStyle: {
          borderColor: "var(--warning)",
          backgroundColor: "var(--warning-background)",
          color: "var(--foreground)",
        },
        activeSurfaceStyle: {
          borderColor: "var(--warning)",
          backgroundColor: "var(--warning-background)",
          boxShadow: "0 0 0 2px var(--warning)",
          color: "var(--foreground)",
        },
      };

    case "pass":
      return {
        badgeStyle: {
          color: "var(--success)",
          backgroundColor: "var(--success-background)",
          borderColor: "var(--success)",
        },
        activeBadgeStyle: {
          color: "var(--success)",
          backgroundColor: "var(--success-background)",
          borderColor: "var(--success)",
        },
        markerStyle: {
          borderColor: "var(--success)",
          backgroundColor: "color-mix(in srgb, var(--success) 12%, transparent)",
          mixBlendMode: "multiply",
          color: "var(--success)",
        },
        activeMarkerStyle: {
          borderColor: "var(--success)",
          backgroundColor: "color-mix(in srgb, var(--success) 20%, transparent)",
          mixBlendMode: "multiply",
          boxShadow: "0 0 0 3px var(--success)",
          color: "var(--success)",
        },
        surfaceStyle: {
          borderColor: "var(--success)",
          backgroundColor: "var(--success-background)",
          color: "var(--foreground)",
        },
        activeSurfaceStyle: {
          borderColor: "var(--success)",
          backgroundColor: "var(--success-background)",
          boxShadow: "0 0 0 2px var(--success)",
          color: "var(--foreground)",
        },
      };

    case "technical":
      return {
        badgeStyle: {
          color: "var(--foreground)",
          backgroundColor: "var(--secondary)",
          borderColor: "var(--border)",
        },
        activeBadgeStyle: {
          color: "var(--primary)",
          backgroundColor: "var(--accent)",
          borderColor: "var(--accent)",
        },
        markerStyle: {
          borderColor: "var(--foreground)",
          borderStyle: "dashed",
          backgroundColor: "color-mix(in srgb, var(--foreground) 10%, transparent)",
          mixBlendMode: "multiply",
          color: "var(--foreground)",
        },
        activeMarkerStyle: {
          borderColor: "var(--primary)",
          borderStyle: "dashed",
          backgroundColor: "color-mix(in srgb, var(--primary) 16%, transparent)",
          mixBlendMode: "multiply",
          boxShadow: "0 0 0 3px var(--ring)",
          color: "var(--foreground)",
        },
        surfaceStyle: {
          borderColor: "var(--border)",
          borderStyle: "dashed",
          backgroundColor: "var(--secondary)",
          color: "var(--foreground)",
        },
        activeSurfaceStyle: {
          borderColor: "var(--primary)",
          borderStyle: "dashed",
          backgroundColor: "var(--secondary)",
          boxShadow: "0 0 0 2px var(--ring)",
          color: "var(--foreground)",
        },
      };

    case "neutral":
      return {
        badgeStyle: {
          color: "var(--muted-foreground)",
          backgroundColor: "var(--secondary)",
          borderColor: "var(--border)",
        },
        activeBadgeStyle: {
          color: "var(--foreground)",
          backgroundColor: "var(--secondary)",
          borderColor: "var(--border)",
        },
        markerStyle: {
          borderColor: "var(--border)",
          backgroundColor: "color-mix(in srgb, var(--muted-foreground) 10%, transparent)",
          mixBlendMode: "multiply",
          color: "var(--foreground)",
        },
        activeMarkerStyle: {
          borderColor: "var(--ring)",
          backgroundColor: "color-mix(in srgb, var(--muted-foreground) 16%, transparent)",
          mixBlendMode: "multiply",
          boxShadow: "0 0 0 3px var(--ring)",
          color: "var(--foreground)",
        },
        surfaceStyle: {
          borderColor: "var(--border)",
          backgroundColor: "var(--secondary)",
          color: "var(--foreground)",
        },
        activeSurfaceStyle: {
          borderColor: "var(--ring)",
          backgroundColor: "var(--secondary)",
          boxShadow: "0 0 0 2px var(--ring)",
          color: "var(--foreground)",
        },
      };
  }
}
