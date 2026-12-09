"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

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
 * The counters above a list, each a toggle of the filter it counts (« Sans prix de référence 2 076 », « Expirés 12 »):
 * pressed when its filter is applied, a click applies it or clears it.
 */
export function QuickFilterChips({
  chips,
  onToggle,
}: {
  chips: readonly QuickFilterChip[];
  /** Applies the chip's filter, or clears it when the chip is active. */
  onToggle: (id: string, active: boolean) => void;
}) {
  return (
    <div role="group" aria-label="Filtres rapides" className="flex flex-wrap items-center gap-2 border-b border-border px-card py-2">
      {chips.map((chip) => (
        <Button
          key={chip.id}
          variant={chip.active ? "primary" : "outline"}
          size="xs"
          aria-pressed={chip.active}
          onClick={() => onToggle(chip.id, chip.active)}
          className="rounded-full px-3 font-medium shadow-none"
        >
          {chip.label}{" "}
          <span className={cn("font-mono tabular-nums", chip.active ? "opacity-90" : "text-muted-foreground")}>
            {chip.count === undefined ? "…" : chip.count.toLocaleString("fr-FR")}
          </span>
        </Button>
      ))}
    </div>
  );
}
