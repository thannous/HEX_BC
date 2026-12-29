"use client";

import type { ReactNode } from "react";

import { DIRECTORY_SEARCH_MAX_LENGTH } from "@/lib/http/search-limits";

import { emptyFilterValue, FilterControls, hasFilterValue } from "./FilterControls";
import { FilterRow } from "./FilterRow";
import { FilterSearch } from "./FilterSearch";
import { ResultCount } from "./ResultCount";
import { SortControl } from "./SortControl";
import type {
  FilterConfig,
  FilterState,
  FilterValue,
  SortDirection,
  SortOption,
  SortState,
} from "./types";

type ServerTableFilterBarProps = {
  searchValue: string;
  searchPlaceholder: string;
  filterState: FilterState;
  filters?: FilterConfig[];
  sortOptions?: SortOption[];
  sortState: SortState;
  filteredCount: number;
  totalCount: number;
  resultCountLabel: string;
  totalInHeader?: boolean;
  isPending?: boolean;
  /** The table's « Affichage » beside the sort, on a page too narrow to hold it at the end of the counters' row. */
  viewMenu?: ReactNode;
  onSearchChange: (value: string) => void;
  onFilterChange: (key: string, value: FilterValue) => void;
  onSortChange: (key: string, direction?: SortDirection) => void;
  onClearAll: () => void;
};

export function ServerTableFilterBar({
  searchValue,
  searchPlaceholder,
  filterState,
  filters = [],
  sortOptions = [],
  sortState,
  filteredCount,
  totalCount,
  resultCountLabel,
  totalInHeader,
  isPending = false,
  viewMenu,
  onSearchChange,
  onFilterChange,
  onSortChange,
  onClearAll,
}: Readonly<ServerTableFilterBarProps>) {
  const activeFilterCount = filters.reduce(
    (count, filter) => count + (hasFilterValue(filterState[filter.key]) ? 1 : 0),
    0
  );

  return (
    <FilterRow>
      <FilterSearch
        value={searchValue}
        maxLength={DIRECTORY_SEARCH_MAX_LENGTH}
        onChange={onSearchChange}
        placeholder={searchPlaceholder}
        isPending={isPending}
      />

      <FilterControls
        filters={filters}
        filterState={filterState}
        onChange={onFilterChange}
        onClear={(filter) => onFilterChange(filter.key, emptyFilterValue(filter))}
      />

      {sortOptions.length > 0 ? (
        <SortControl
          options={sortOptions}
          value={sortState}
          onSortChange={onSortChange}
          onDirectionToggle={() => {
            if (!sortState) return;
            onSortChange(sortState.key, sortState.direction === "asc" ? "desc" : "asc");
          }}
        />
      ) : null}

      {viewMenu}

      <ResultCount
        filteredCount={filteredCount}
        totalCount={totalCount}
        label={resultCountLabel}
        totalInHeader={totalInHeader}
        activeFilterCount={activeFilterCount}
        searchValue={searchValue}
        onClearAll={onClearAll}
      />
    </FilterRow>
  );
}
