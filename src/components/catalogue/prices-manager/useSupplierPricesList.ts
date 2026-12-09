"use client";

import { useCallback } from "react";
import useSWR from "swr";

import { fetchApi } from "@/components/catalogue/api";
import type { SupplierPricesCounters, SupplierPricesPage } from "@/components/catalogue/prices-manager/types";

const EMPTY_COUNTERS: SupplierPricesCounters = {
  total: 0,
  fresh: 0,
  aging: 0,
  stale: 0,
  uniqueSuppliers: 0,
  current: 0,
  watch: 0,
  expired: 0,
  upcoming: 0,
  missingSupplierReference: 0,
};
const EMPTY_FACETS: SupplierPricesPage["facets"] = { suppliers: [], units: [] };

export function useSupplierPricesList({
  queryString,
}: {
  queryString: string;
}) {
  const fetchPrices = useCallback(
    (url: string) => fetchApi<SupplierPricesPage>(url),
    []
  );

  const {
    data,
    error: loadError,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<SupplierPricesPage>(
    `/api/prices?${queryString}`,
    fetchPrices,
    {
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
      keepPreviousData: true,
    }
  );

  const refresh = useCallback(async () => {
    await mutate();
  }, [mutate]);

  return {
    data,
    items: data?.items ?? [],
    pagination: data?.pagination ?? null,
    stats: data?.counters ?? EMPTY_COUNTERS,
    facets: data?.facets ?? EMPTY_FACETS,
    loadError,
    isLoading,
    isValidating,
    refresh,
  };
}
