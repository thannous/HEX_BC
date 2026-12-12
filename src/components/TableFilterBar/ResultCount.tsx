"use client";

import { XIcon } from "lucide-react";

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
  label = "resultats",
  totalInHeader = false,
  activeFilterCount,
  searchValue,
  onClearAll,
}: ResultCountProps) {
  const hasFilters = activeFilterCount > 0 || searchValue.length > 0;
  const isFiltered = filteredCount !== totalCount;

  return (
    <div className={totalInHeader && !isFiltered && !hasFilters ? "sr-only" : "table-filter-bar__status"}
      role="status" aria-live="polite" aria-atomic="true">
      <div className="table-filter-bar__count">
        {isFiltered ? (
          <>
            Affichage de <strong>{filteredCount}</strong> sur{" "}
            <strong>{totalCount}</strong> {countLabel(label, totalCount)}
          </>
        ) : (
          <>
            <strong>{totalCount}</strong> {countLabel(label, totalCount)}
          </>
        )}
      </div>

      {hasFilters && (
        <button
          type="button"
          className="table-filter-bar__clear"
          onClick={onClearAll}
          aria-label="Effacer tous les filtres"
        >
          <XIcon aria-hidden="true" size={14} />
          Effacer les filtres
          {activeFilterCount > 0 && (
            <span className="table-filter-bar__clear-count">({activeFilterCount})</span>
          )}
        </button>
      )}
    </div>
  );
}
