import type { SupabaseClient } from "@supabase/supabase-js";

import type { DeliverySiteCreateResult } from "@/components/DeliverySiteCreateModal";
import type { SupplierCreateResult } from "@/components/SupplierCreateModal";
import type { Database } from "@/types/database";

type BrowserClient = SupabaseClient<Database>;

/**
 * The suppliers and delivery sites an order may name: those of the order's company (the active one for a new order,
 * the order's own for an edit). Row policies show a member of several companies the rows of all of them; without this
 * filter the pickers offered another company's suppliers, with their contact details, and its sites (#620). The save
 * refuses them anyway (private.validate_purchase_order_header). Kept in step with the critical campaign's read guard
 * (e2e/army/critical/owned-purchase-reads.ts).
 */
export async function readOrderSuppliers(supabase: BrowserClient, tenantId: string) {
  const { data, error } = await supabase
    .from("suppliers")
    .select("id, name, address, postal_code, city, contact_name, phone, email")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .order("name", { ascending: true });

  if (error) throw error;
  return (data ?? []) as SupplierCreateResult[];
}

export async function readOrderSites(supabase: BrowserClient, tenantId: string) {
  const { data, error } = await supabase
    .from("delivery_sites")
    .select("id, name, project_code, address, postal_code, city, contact_name, contact_phone")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .order("name", { ascending: true });

  if (error) throw error;
  return (data ?? []) as DeliverySiteCreateResult[];
}

/** One cache entry per company: a page never shows the list it read for another one. Null while the company is unknown. */
export function orderSuppliersKey(tenantId: string | null | undefined) {
  return tenantId ? (["po-suppliers-full", tenantId] as const) : null;
}

export function orderSitesKey(tenantId: string | null | undefined) {
  return tenantId ? (["po-sites-full", tenantId] as const) : null;
}
