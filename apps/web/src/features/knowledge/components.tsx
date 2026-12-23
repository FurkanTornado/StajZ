import type { ReactNode } from "react";
import { Button } from "@stajz/ui";

export type BadgeTone = "neutral" | "success" | "warning" | "danger";

const toneStyles: Record<BadgeTone, string> = {
  neutral: "border-border bg-secondary text-foreground",
  success: "border-border bg-[var(--success-background)] text-[var(--success)]",
  warning: "border-border bg-[var(--warning-background)] text-[var(--warning)]",
  danger: "border-destructive bg-[var(--destructive-background)] text-destructive",
};

export function StatusBadge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center rounded-md border px-2.5 py-1 text-[13px] font-semibold leading-none ${toneStyles[tone]}`}>
      {children}
    </span>
  );
}

export function PageBanner({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <section className="rounded-2xl bg-primary px-5 py-7 text-primary-foreground sm:px-8 sm:py-9">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 max-w-2xl">
          <p className="text-sm font-semibold text-accent">{eyebrow}</p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
          <p className="mt-3 text-base leading-7 text-white/80">{description}</p>
        </div>
        {action !== undefined && <div className="shrink-0">{action}</div>}
      </div>
    </section>
  );
}

export function StatusNotice({ message }: { message: string }) {
  return (
    <p role="status" className="rounded-xl border border-border bg-secondary px-4 py-4 text-sm leading-6 text-muted-foreground">
      {message}
    </p>
  );
}

export function ErrorNotice({
  message,
  isConflict = false,
  onReload,
}: {
  message: string;
  isConflict?: boolean;
  onReload?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-xl border border-destructive bg-[var(--destructive-background)] px-4 py-3 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between"
    >
      <p className="m-0 leading-6 font-medium">{message}</p>
      {isConflict && onReload !== undefined && (
        <Button variant="outline" size="sm" onClick={onReload} className="shrink-0 bg-background">
          Bilgileri yenile
        </Button>
      )}
    </div>
  );
}

export function SuccessNotice({ message }: { message: string }) {
  return (
    <p role="status" className="rounded-xl border border-border bg-[var(--success-background)] px-4 py-3 text-sm font-medium text-[var(--success)]">
      {message}
    </p>
  );
}

export const selectClassName =
  "min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

export const textareaClassName =
  "min-h-24 w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";
