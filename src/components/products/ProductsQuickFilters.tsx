"use client";

import type { ReactNode } from "react";

import { isQuickFilterValueActive, QuickFilterChips } from "@/components/data-table/QuickFilterChips";
import type { ProductCatalogueCounters } from "@/components/products/product-view";

/** A filter of the list (its URL parameter) and the single value a counter sets it to. */
export type ProductQuickFilter = { key: "reference_price" | "catalogue_status" | "status"; value: string };

type QuickFilterDefinition = ProductQuickFilter & {
  label: string;
  count: (counters: ProductCatalogueCounters) => number | undefined;
};

/**
 * The counters above the list, each the size of the list one filter shows: « Sans prix de référence » (État du prix),
 * « Brouillons » (Validation) and « Archivés » (Statut). Numbers of the whole base of the active company, from the
 * catalogue summary. Supplier tariffs (without tariff, to revalidate) are counted on the tarifs page.
 */
const QUICK_FILTERS: QuickFilterDefinition[] = [
  { key: "reference_price", value: "missing", label: "Sans prix de référence", count: (counters) => counters.withoutReferencePrice },
  { key: "catalogue_status", value: "draft", label: "Brouillons", count: (counters) => counters.draft },
  { key: "status", value: "archived", label: "Archivés", count: (counters) => counters.archived },
];

/** A counter is active when its filter holds its value alone. */
function isQuickFilterActive(filter: ProductQuickFilter, values: readonly string[]) {
  return isQuickFilterValueActive(filter.value, values);
}

/** The filter's current value is the one a counter shows pressed: the row of filters need not say it again. */
export function isQuickFilterShown(key: ProductQuickFilter["key"], values: readonly string[]) {
  return QUICK_FILTERS.some((filter) => filter.key === key && isQuickFilterActive(filter, values));
}

export function ProductsQuickFilters({
  counters,
  filterValues,
  onToggle,
  trailing,
}: {
  /** Absent until the first page is read. */
  counters: ProductCatalogueCounters | undefined;
  filterValues: Record<ProductQuickFilter["key"], readonly string[]>;
  /** Sets the filter to the counter's value, or clears it when the counter is active. */
  onToggle: (filter: ProductQuickFilter, active: boolean) => void;
  /** The table's controls, at the end of the row. */
  trailing?: ReactNode;
}) {
  return (
    <QuickFilterChips
      chips={QUICK_FILTERS.map((filter) => ({
        id: `${filter.key}:${filter.value}`,
        label: filter.label,
        count: counters ? filter.count(counters) : undefined,
        active: isQuickFilterActive(filter, filterValues[filter.key]),
      // Nothing to show behind a zero; an active filter keeps its way out.
      })).filter(({ count, active }) => count !== 0 || active)}
      onToggle={(id, active) => {
        const filter = QUICK_FILTERS.find((candidate) => `${candidate.key}:${candidate.value}` === id);
        if (filter) onToggle(filter, active);
      }}
      trailing={trailing}
    />
  );
}
