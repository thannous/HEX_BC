"use client";

import type { ReactNode } from "react";

import { Chip, ChipRow } from "@/components/ui/chips";

/** One counter above a list: the size of the list one filter shows, and whether that filter is applied. */
export type QuickFilterChip = {
  /** Unique among the chips. */
  id: string;
  label: string;
  /** Undefined until the counters are read. */
  count: number | undefined;
  active: boolean;
};

/** A counter is active when its filter holds its value alone. */
export function isQuickFilterValueActive(value: string, values: readonly string[]) {
  return values.length === 1 && values[0] === value;
}

/**
 * The counters above a table, each a toggle of the filter it counts (« Sans prix de référence 2 076 », « Expirés 12 »):
 * pressed when its filter is applied, a click applies it or clears it. A row of a flush card, over the table; the
 * table's own controls stand at its end, so the card has a single row of them.
 */
export function QuickFilterChips({
  chips,
  onToggle,
  trailing,
}: {
  chips: readonly QuickFilterChip[];
  /** Applies the chip's filter, or clears it when the chip is active. */
  onToggle: (id: string, active: boolean) => void;
  /** The table's controls at the end of the row: density, columns, « Actualiser ». */
  trailing?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle px-6 py-2">
      <ChipRow label="Filtres rapides">
        {chips.map((chip) => (
          <Chip
            key={chip.id}
            variant="filter"
            count={chip.count ?? null}
            aria-pressed={chip.active}
            onClick={() => onToggle(chip.id, chip.active)}
          >
            {chip.label}
          </Chip>
        ))}
      </ChipRow>
      {trailing ? <div className="ms-auto flex flex-wrap items-center gap-1">{trailing}</div> : null}
    </div>
  );
}
