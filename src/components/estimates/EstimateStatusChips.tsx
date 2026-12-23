"use client";

import { estimateStatusLabel, type EstimateStatus } from "@/lib/estimates/status";
import { cn } from "@/lib/utils";

type EstimateStatusChipsProps = {
  counts: Record<EstimateStatus, number>;
  selected: EstimateStatus[];
  onChange: (selected: EstimateStatus[]) => void;
};

const CHIPS: { status: EstimateStatus; dot: string }[] = [
  { status: "draft", dot: "bg-subtle-foreground" },
  { status: "sending", dot: "bg-warning" },
  { status: "sent", dot: "bg-info" },
  { status: "accepted", dot: "bg-success" },
  { status: "archived", dot: "bg-border-strong" },
];

export function EstimateStatusChips({ counts, selected, onChange }: EstimateStatusChipsProps) {
  const toggle = (status: EstimateStatus) => {
    if (selected.includes(status)) {
      onChange(selected.filter((s) => s !== status));
    } else {
      onChange([...selected, status]);
    }
  };

  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrer par statut">
      {CHIPS.map(({ status, dot }) => {
        const isActive = selected.includes(status);
        const count = counts[status] ?? 0;

        return (
          <button
            key={status}
            type="button"
            onClick={() => toggle(status)}
            className={cn(
              "inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-4 py-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:min-h-0",
              isActive
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-surface text-foreground-secondary hover:border-border-strong hover:bg-surface-subtle"
            )}
            aria-pressed={isActive}
          >
            <span
              aria-hidden="true"
              className={cn("size-1.5 shrink-0 rounded-full", isActive ? "bg-primary-foreground" : dot)}
            />
            {estimateStatusLabel(status)}
            <span
              className={cn(
                "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-micro font-bold leading-none tabular-nums",
                isActive ? "bg-on-dark/20" : "bg-muted text-foreground-secondary"
              )}
            >
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}
