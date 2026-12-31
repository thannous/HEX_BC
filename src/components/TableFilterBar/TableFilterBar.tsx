"use client";

import { FilterRow } from "./FilterRow";
import { FilterSearch } from "./FilterSearch";
import { ResultCount } from "./ResultCount";
import { SortControl } from "./SortControl";
import type { TableFilterBarProps } from "./types";
import { useTableFilter } from "./useTableFilter";

export function TableFilterBar<T extends Record<string, unknown>>({
  data,
  onDataChange,
  search,
  sortOptions,
  showResultCount = true,
  resultCountLabel = "résultats",
}: TableFilterBarProps<T>) {
  const {
    filteredCount,
    totalCount,
    searchValue,
    setSearchValue,
    isSearchPending,
    clearAllFilters,
    sortState,
    setSort,
    toggleSortDirection,
  } = useTableFilter({
    data,
    searchConfig: search,
    sortOptions,
    onDataChange,
  });

  const hasSort = sortOptions && sortOptions.length > 0;

  return (
    <FilterRow>
      {search && (
        <FilterSearch
          value={searchValue}
          onChange={setSearchValue}
          placeholder={search.placeholder}
          isPending={isSearchPending}
        />
      )}

      {hasSort && (
        <SortControl
          options={sortOptions}
          value={sortState}
          onSortChange={setSort}
          onDirectionToggle={toggleSortDirection}
        />
      )}

      {showResultCount && (
        <ResultCount
          filteredCount={filteredCount}
          totalCount={totalCount}
          label={resultCountLabel}
          activeFilterCount={0}
          searchValue={searchValue}
          onClearAll={clearAllFilters}
        />
      )}
    </FilterRow>
  );
}
