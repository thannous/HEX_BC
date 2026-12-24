"use client";

import { estimateStatusLabel, type EstimateStatus } from "@/lib/estimates/status";
import { Chip, ChipRow } from "@/components/ui/chips";

type EstimateStatusChipsProps = {
  counts: Record<EstimateStatus, number>;
  selected: EstimateStatus[];
  onChange: (selected: EstimateStatus[]) => void;
};

const CHIPS: EstimateStatus[] = ["draft", "sending", "sent", "accepted", "archived"];

export function EstimateStatusChips({ counts, selected, onChange }: EstimateStatusChipsProps) {
  const toggle = (status: EstimateStatus) => {
    if (selected.includes(status)) {
      onChange(selected.filter((s) => s !== status));
    } else {
      onChange([...selected, status]);
    }
  };

  // A status nobody is in filters nothing: it shows only while it is pressed, so that it can be let go.
  const shown = CHIPS.filter((status) => (counts[status] ?? 0) > 0 || selected.includes(status));
  if (shown.length === 0) return null;

  return (
    <ChipRow label="Filtrer par statut">
      {shown.map((status) => (
        <Chip key={status} variant="filter" count={counts[status] ?? 0} aria-pressed={selected.includes(status)} onClick={() => toggle(status)}>
          {estimateStatusLabel(status)}
        </Chip>
      ))}
    </ChipRow>
  );
}
