export type SortDirection = "asc" | "desc";

export type SortOption = {
  key: string;
  label: string;
  defaultDirection?: SortDirection;
};

export type SortState = {
  key: string;
  direction: SortDirection;
} | null;

export type FilterOption = {
  value: string;
  label: string;
};

/** Where a filter stands in the row: on its own, or folded in « Filtres » with the ones used now and then. */
type FilterPlace = {
  /** Folded in « Filtres »; once applied it also shows as its own control in the row, unless `shownElsewhere`. */
  secondary?: boolean;
  /** Its current choice already reads on the screen without opening anything: a pressed counter above the table. */
  shownElsewhere?: boolean;
};

export type SelectFilterConfig = FilterPlace & {
  type: "select";
  key: string;
  label: string;
  placeholder: string;
  options: FilterOption[];
  onOpen?: () => void;
  emptyMessage?: string;
};

export type MultiSelectFilterConfig = FilterPlace & {
  type: "multi-select";
  key: string;
  label: string;
  placeholder: string;
  options: FilterOption[];
};

export type DateRangeFilterConfig = {
  type: "date-range";
  key: string;
  label: string;
  placeholderFrom?: string;
  placeholderTo?: string;
};

export type FilterConfig =
  | SelectFilterConfig
  | MultiSelectFilterConfig
  | DateRangeFilterConfig;

export type DateRangeValue = {
  from: string;
  to: string;
};

export type FilterValue = string | string[] | DateRangeValue;

export type FilterState = Record<string, FilterValue>;

export type SearchConfig = {
  placeholder: string;
  fields: string[];
};

export type TableFilterBarProps<T extends Record<string, unknown>> = {
  data: T[];
  onDataChange: (filteredData: T[]) => void;

  search?: SearchConfig;
  filters?: FilterConfig[];
  sortOptions?: SortOption[];

  showResultCount?: boolean;
  resultCountLabel?: string;

  defaultSort?: SortState;
};

export type UseTableFilterReturn<T> = {
  filteredData: T[];
  totalCount: number;
  filteredCount: number;

  searchValue: string;
  setSearchValue: (value: string) => void;
  isSearchPending: boolean;

  filterState: FilterState;
  setFilter: (key: string, value: FilterValue) => void;
  clearFilter: (key: string) => void;
  clearAllFilters: () => void;
  activeFilterCount: number;

  sortState: SortState;
  setSort: (key: string, direction?: SortDirection) => void;
  toggleSortDirection: () => void;
};
