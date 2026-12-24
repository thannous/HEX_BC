"use client";

import type { TakeoffLevel, TakeoffMetricsPeriod } from "@/lib/takeoff/types";
import { TAKEOFF_METRICS_PERIODS } from "@/lib/takeoff/types";
import { ChoiceChips } from "@/components/ui/chips";
import { NativeSelect } from "@/components/ui/native-select";

const PERIOD_LABELS: Record<TakeoffMetricsPeriod, string> = {
  "7d": "7 jours",
  "30d": "30 jours",
  "90d": "90 jours",
};

/** A period's whole name, « 30 jours »: what the period's chips and the figures' card say. */
export function periodName(period: TakeoffMetricsPeriod) {
  return PERIOD_LABELS[period];
}

const LEVEL_FILTER_OPTIONS: Array<{ value: "all" | TakeoffLevel; label: string }> = [
  { value: "all", label: "Tous" },
  { value: "A", label: "Niveau A" },
  { value: "B", label: "Niveau B" },
  { value: "C", label: "Niveau C" },
];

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

export function LevelSelector({
  value,
  onChange,
}: {
  value: "all" | TakeoffLevel;
  onChange: (value: "all" | TakeoffLevel) => void;
}) {
  return (
    <label className="inline-flex items-center gap-2 text-sm text-muted-foreground">
      Niveau
      <NativeSelect
        size="sm"
        wrapperClassName="w-auto"
        className="text-sm pointer-coarse:min-h-11"
        value={value}
        onChange={(event) => onChange(event.target.value as "all" | TakeoffLevel)}
      >
        {LEVEL_FILTER_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </label>
  );
}
