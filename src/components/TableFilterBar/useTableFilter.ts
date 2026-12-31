import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type {
  SearchConfig,
  SortDirection,
  SortOption,
  SortState,
  UseTableFilterReturn,
} from "./types";
import { foldText } from "@/lib/text/fold";

// Get nested value from object using dot notation (e.g., "suppliers.name")
function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  const keys = path.split(".");
  let current: unknown = obj;

  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;

    // Handle arrays (take first element)
    if (Array.isArray(current)) {
      current = current[0];
      if (current === null || current === undefined) return undefined;
    }

    current = (current as Record<string, unknown>)[key];
  }

  return current;
}

type UseTableFilterOptions<T> = {
  data: T[];
  searchConfig?: SearchConfig;
  sortOptions?: SortOption[];
  defaultSort?: SortState;
  onDataChange?: (filteredData: T[]) => void;
  initialSearchValue?: string;
};

function areArraysShallowEqual<T>(left: T[], right: T[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (!Object.is(left[i], right[i])) return false;
  }
  return true;
}

export function useTableFilter<T extends Record<string, unknown>>(
  options: UseTableFilterOptions<T>
): UseTableFilterReturn<T> {
  const { data, searchConfig, sortOptions, defaultSort, onDataChange, initialSearchValue } = options;

  // Search state with deferred value for performance
  const [searchInput, setSearchInput] = useState(initialSearchValue ?? "");
  const deferredSearch = useDeferredValue(searchInput);
  const isSearchPending = searchInput !== deferredSearch;

  const [sortState, setSortState] = useState<SortState>(() => {
    if (defaultSort) return defaultSort;
    if (sortOptions && sortOptions.length > 0) {
      const first = sortOptions[0];
      return { key: first.key, direction: first.defaultDirection ?? "asc" };
    }
    return null;
  });

  const searchFieldsKey = searchConfig?.fields?.join("|") ?? "";

  const filteredData = useMemo(() => {
    let result = [...data];
    const searchFields = searchFieldsKey ? searchFieldsKey.split("|") : [];

    if (deferredSearch && searchFields.length > 0) {
      const searchNormalized = foldText(deferredSearch);
      result = result.filter((item) =>
        searchFields.some((field) => {
          const value = getNestedValue(item, field);
          if (value === null || value === undefined) return false;
          return foldText(String(value)).includes(searchNormalized);
        })
      );
    }

    if (sortState) {
      const { key, direction } = sortState;
      result.sort((a, b) => {
        const aVal = getNestedValue(a, key);
        const bVal = getNestedValue(b, key);

        if (aVal == null && bVal == null) return 0;
        if (aVal == null) return direction === "asc" ? 1 : -1;
        if (bVal == null) return direction === "asc" ? -1 : 1;

        let comparison: number;
        if (typeof aVal === "string" && typeof bVal === "string") {
          comparison = aVal.localeCompare(bVal, "fr");
        } else if (typeof aVal === "number" && typeof bVal === "number") {
          comparison = aVal - bVal;
        } else {
          comparison = String(aVal).localeCompare(String(bVal), "fr");
        }

        return direction === "asc" ? comparison : -comparison;
      });
    }

    return result;
  }, [data, deferredSearch, searchFieldsKey, sortState]);

  const onDataChangeRef = useRef(onDataChange);
  const lastNotifiedDataRef = useRef<T[] | null>(null);

  useEffect(() => {
    onDataChangeRef.current = onDataChange;
  }, [onDataChange]);

  useEffect(() => {
    const handler = onDataChangeRef.current;
    if (!handler) return;

    const lastNotified = lastNotifiedDataRef.current;
    if (lastNotified && areArraysShallowEqual(lastNotified, filteredData)) {
      return;
    }

    lastNotifiedDataRef.current = filteredData;
    handler(filteredData);
  }, [filteredData]);

  const clearAllFilters = () => setSearchInput("");

  const setSort = (key: string, direction?: SortDirection) => {
    const sortOption = sortOptions?.find((s) => s.key === key);
    const dir = direction ?? sortOption?.defaultDirection ?? "asc";
    setSortState({ key, direction: dir });
  };

  const toggleSortDirection = () => {
    if (!sortState) return;
    setSortState({
      ...sortState,
      direction: sortState.direction === "asc" ? "desc" : "asc",
    });
  };

  return {
    filteredData,
    totalCount: data.length,
    filteredCount: filteredData.length,

    searchValue: searchInput,
    setSearchValue: setSearchInput,
    isSearchPending,

    clearAllFilters,

    sortState,
    setSort,
    toggleSortDirection,
  };
}
