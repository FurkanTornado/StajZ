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

function markerStyles(fill: string, activeFill: string, outline: string) {
  return {
    markerStyle: {
      borderColor: "transparent",
      backgroundColor: fill,
      boxShadow: `0 0 0 2px ${fill}`,
      mixBlendMode: "multiply" as const,
    },
    activeMarkerStyle: {
      borderColor: "transparent",
      backgroundColor: activeFill,
      boxShadow: `0 0 0 2px white, 0 0 0 3px ${outline}`,
      mixBlendMode: "multiply" as const,
    },
    surfaceStyle: {
      borderColor: "transparent",
      backgroundColor: fill,
      color: "var(--foreground)",
    },
    activeSurfaceStyle: {
      borderColor: "transparent",
      backgroundColor: activeFill,
      color: "var(--foreground)",
    },
  };
}

/** Document highlights use translucent theme colors so the source text stays readable. */
export function getToneStyles(tone: FindingTone): ToneStyleSet {
  switch (tone) {
    case "blocking": {
      const badgeStyle = {
        color: "var(--destructive)",
        backgroundColor: "var(--destructive-background)",
        borderColor: "var(--destructive)",
      };
      return {
        badgeStyle,
        activeBadgeStyle: badgeStyle,
        ...markerStyles(
          "var(--document-marker-blocking-fill)",
          "var(--document-marker-blocking-fill-active)",
          "var(--document-marker-blocking-outline)",
        ),
      };
    }

    case "review": {
      const badgeStyle = {
        color: "var(--warning)",
        backgroundColor: "var(--warning-background)",
        borderColor: "var(--warning)",
      };
      return {
        badgeStyle,
        activeBadgeStyle: badgeStyle,
        ...markerStyles(
          "var(--document-marker-review-fill)",
          "var(--document-marker-review-fill-active)",
          "var(--document-marker-review-outline)",
        ),
      };
    }

    case "pass": {
      const badgeStyle = {
        color: "var(--success)",
        backgroundColor: "var(--success-background)",
        borderColor: "var(--success)",
      };
      return {
        badgeStyle,
        activeBadgeStyle: badgeStyle,
        ...markerStyles(
          "var(--document-marker-pass-fill)",
          "var(--document-marker-pass-fill-active)",
          "var(--document-marker-pass-outline)",
        ),
      };
    }

    case "technical": {
      const badgeStyle = {
        color: "var(--foreground)",
        backgroundColor: "var(--secondary)",
        borderColor: "var(--border)",
      };
      return {
        badgeStyle,
        activeBadgeStyle: {
          color: "var(--primary)",
          backgroundColor: "var(--accent)",
          borderColor: "var(--accent)",
        },
        ...markerStyles(
          "var(--document-marker-technical-fill)",
          "var(--document-marker-technical-fill-active)",
          "var(--document-marker-technical-outline)",
        ),
      };
    }

    case "neutral": {
      const badgeStyle = {
        color: "var(--muted-foreground)",
        backgroundColor: "var(--secondary)",
        borderColor: "var(--border)",
      };
      return {
        badgeStyle,
        activeBadgeStyle: {
          color: "var(--foreground)",
          backgroundColor: "var(--secondary)",
          borderColor: "var(--border)",
        },
        ...markerStyles(
          "var(--document-marker-neutral-fill)",
          "var(--document-marker-neutral-fill-active)",
          "var(--document-marker-neutral-outline)",
        ),
      };
    }
  }
}
