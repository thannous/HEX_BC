"use client";

import { useCallback } from "react";
import useSWR from "swr";

import type { SupplierData } from "@/components/PurchaseOrderDocument";
import type { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { orderSitesKey, orderSuppliersKey, readOrderSites, readOrderSuppliers } from "./order-pickers";

type SupplierOption = SupplierData & { id: string };

export function useOrderPickers(
  supabase: ReturnType<typeof createSupabaseBrowserClient>,
  tenantId: string | null | undefined,
) {
  const fetchSuppliers = useCallback(
    ([, company]: readonly [string, string]) => readOrderSuppliers(supabase, company),
    [supabase],
  );

  const fetchSites = useCallback(
    ([, company]: readonly [string, string]) => readOrderSites(supabase, company),
    [supabase],
  );

  const options = { revalidateOnFocus: true, revalidateOnReconnect: true };
  const suppliers = useSWR<SupplierOption[]>(orderSuppliersKey(tenantId), fetchSuppliers, options);
  const sites = useSWR(orderSitesKey(tenantId), fetchSites, options);

  return {
    suppliers: suppliers.data ?? [],
    sites: sites.data ?? [],
    mutateSuppliers: suppliers.mutate,
    mutateSites: sites.mutate,
    error: suppliers.error ?? sites.error,
    isLoading: suppliers.isLoading || sites.isLoading,
  };
}
