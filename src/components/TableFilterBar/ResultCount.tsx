"use client";

import { FilterRowEnd } from "./FilterRow";

type ResultCountProps = {
  filteredCount: number;
  totalCount: number;
  label?: string;
  /** The page already shows the unfiltered total next to its title. */
  totalInHeader?: boolean;
  activeFilterCount: number;
  searchValue: string;
  onClearAll: () => void;
};

/** French agreement: 0 and 1 take the singular (« 1 tarif », « 0 produit »); the labels are regular plurals in « s ». */
function countLabel(label: string, count: number) {
  return count <= 1 && label.endsWith("s") ? label.slice(0, -1) : label;
}

export function ResultCount({
  filteredCount,
  totalCount,
  label = "résultats",
  totalInHeader = false,
  activeFilterCount,
  searchValue,
  onClearAll,
}: ResultCountProps) {
  const hasFilters = activeFilterCount > 0 || searchValue.length > 0;
  const isFiltered = filteredCount !== totalCount;

  const count = isFiltered ? (
    <>
      <strong>{filteredCount}</strong> sur <strong>{totalCount}</strong> {countLabel(label, totalCount)}
    </>
  ) : (
    <>
      <strong>{totalCount}</strong> {countLabel(label, totalCount)}
    </>
  );

  return (
    <FilterRowEnd
      count={count}
      announcedOnly={totalInHeader && !isFiltered && !hasFilters}
      onClear={hasFilters ? onClearAll : undefined}
      clearCount={activeFilterCount}
    />
  );
}
