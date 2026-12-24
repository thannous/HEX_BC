"use client";

import { FilterControls } from "./FilterControls";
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
  filters,
  sortOptions,
  showResultCount = true,
  resultCountLabel = "résultats",
  defaultSort,
}: TableFilterBarProps<T>) {
  const {
    filteredCount,
    totalCount,
    searchValue,
    setSearchValue,
    isSearchPending,
    filterState,
    setFilter,
    clearFilter,
    clearAllFilters,
    activeFilterCount,
    sortState,
    setSort,
    toggleSortDirection,
  } = useTableFilter({
    data,
    searchConfig: search,
    filters,
    sortOptions,
    defaultSort,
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

      <FilterControls
        filters={filters ?? []}
        filterState={filterState}
        onChange={setFilter}
        onClear={(filter) => clearFilter(filter.key)}
      />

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
          activeFilterCount={activeFilterCount}
          searchValue={searchValue}
          onClearAll={clearAllFilters}
        />
      )}
    </FilterRow>
  );
}
