"use client";

import type { ProductCatalogueCounters } from "@/components/products/product-view";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A filter of the list (its URL parameter) and the single value a counter sets it to. */
export type ProductQuickFilter = { key: "reference_price" | "price_status" | "catalogue_status" | "status"; value: string };

type QuickFilterDefinition = ProductQuickFilter & {
  label: string;
  count: (counters: ProductCatalogueCounters) => number | undefined;
};

/**
 * The counters above the list, each the size of the list one filter shows: « Sans prix de référence » (the article's
 * reference price), « Sans tarif fournisseur » and « Tarif à revalider » (État des prix), « Brouillons » (Validation)
 * and « Archivés » (Statut). Numbers of the whole base of the active company, from the catalogue summary.
 */
const QUICK_FILTERS: QuickFilterDefinition[] = [
  { key: "reference_price", value: "missing", label: "Sans prix de référence", count: (counters) => counters.withoutReferencePrice },
  { key: "price_status", value: "none", label: "Sans tarif fournisseur", count: (counters) => counters.withoutSupplierPrice },
  { key: "price_status", value: "stale", label: "Tarif à revalider", count: (counters) => counters.stale },
  { key: "catalogue_status", value: "draft", label: "Brouillons", count: (counters) => counters.draft },
  { key: "status", value: "archived", label: "Archivés", count: (counters) => counters.archived },
];

/** A counter is active when its filter holds its value alone. */
export function isQuickFilterActive(filter: ProductQuickFilter, values: readonly string[]) {
  return values.length === 1 && values[0] === filter.value;
}

export function ProductsQuickFilters({
  counters,
  filterValues,
  onToggle,
}: {
  /** Absent until the first page is read. */
  counters: ProductCatalogueCounters | undefined;
  filterValues: Record<ProductQuickFilter["key"], readonly string[]>;
  /** Sets the filter to the counter's value, or clears it when the counter is active. */
  onToggle: (filter: ProductQuickFilter, active: boolean) => void;
}) {
  return (
    <div role="group" aria-label="Filtres rapides" className="flex flex-wrap items-center gap-2 border-b border-border px-card py-2">
      {QUICK_FILTERS.map((filter) => {
        const active = isQuickFilterActive(filter, filterValues[filter.key]);
        const count = counters ? filter.count(counters) : undefined;
        return (
          <Button
            key={`${filter.key}:${filter.value}`}
            variant={active ? "primary" : "outline"}
            size="xs"
            aria-pressed={active}
            onClick={() => onToggle(filter, active)}
            className="rounded-full px-3 font-medium shadow-none"
          >
            {filter.label}{" "}
            <span className={cn("font-mono tabular-nums", active ? "opacity-90" : "text-muted-foreground")}>
              {count === undefined ? "…" : count.toLocaleString("fr-FR")}
            </span>
          </Button>
        );
      })}
    </div>
  );
}
