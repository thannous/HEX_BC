"use client";

import type { TakeoffMetricsPeriod } from "@/lib/takeoff/types";
import { TAKEOFF_METRICS_PERIODS } from "@/lib/takeoff/types";

const PERIOD_LABELS: Record<TakeoffMetricsPeriod, { short: string; long: string }> = {
  "7d": { short: "7j", long: "7 jours" },
  "30d": { short: "30j", long: "30 jours" },
  "90d": { short: "90j", long: "90 jours" },
};

/** A period's whole name, « 30 jours »: what the period buttons are named by and what the figures' card says. */
export function periodName(period: TakeoffMetricsPeriod) {
  return PERIOD_LABELS[period].long;
}

export function PeriodSelector({
  value,
  onChange,
}: {
  value: TakeoffMetricsPeriod;
  onChange: (period: TakeoffMetricsPeriod) => void;
}) {
  return (
    <div role="group" aria-label="Période" className="inline-flex h-9 items-center gap-1 rounded-control border border-border bg-surface px-1">
      {TAKEOFF_METRICS_PERIODS.map((period) => (
        <button
          key={period}
          type="button"
          onClick={() => onChange(period)}
          aria-pressed={value === period}
          aria-label={PERIOD_LABELS[period].long}
          // The chosen period in Bleu, the selected state of the register.
          className={`typo-data h-7 rounded-tag px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-safe:transition-colors motion-safe:duration-120 ${
            value === period
              ? "bg-info-light font-medium text-brand-blue"
              : "text-muted-foreground hover:bg-muted hover:text-foreground"
          }`}
        >
          {PERIOD_LABELS[period].short}
        </button>
      ))}
    </div>
  );
}
