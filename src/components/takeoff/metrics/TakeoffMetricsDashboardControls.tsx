"use client";

import type { TakeoffMetricsPeriod } from "@/lib/takeoff/types";
import { TAKEOFF_METRICS_PERIODS } from "@/lib/takeoff/types";
import { ChoiceChips } from "@/components/ui/chips";

const PERIOD_LABELS: Record<TakeoffMetricsPeriod, string> = {
  "7d": "7 jours",
  "30d": "30 jours",
  "90d": "90 jours",
};

export function PeriodSelector({
  value,
  onChange,
}: {
  value: TakeoffMetricsPeriod;
  onChange: (period: TakeoffMetricsPeriod) => void;
}) {
  return (
    <ChoiceChips
      label="Période"
      size="compact"
      options={TAKEOFF_METRICS_PERIODS.map((period) => ({ value: period, label: PERIOD_LABELS[period] }))}
      value={value}
      onValueChange={(period) => onChange(period as TakeoffMetricsPeriod)}
    />
  );
}
