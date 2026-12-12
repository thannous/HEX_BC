import type { SupabaseClient } from "@supabase/supabase-js";
import { conflict, mapSupabaseError } from "@/lib/http/api-response";
import { resolveEmbeddedOne } from "@/lib/supabase/embedded";
import { selectInChunks } from "@/lib/supabase/in-chunks";

export type SelectedSupplierDetails = {
  price_id: string;
  name: string | null;
  reference: string | null;
  /** Kits lot C: the tariff's validity, so the editor can say it expired after it was chosen. */
  valid_from?: string | null;
  valid_to?: string | null;
};

/** Resolve identity for the selected offers only; never replace a line's cost. */
export async function readSelectedSupplierDetails(
  supabase: SupabaseClient,
  tenantId: string,
  priceIds: string[],
): Promise<Map<string, SelectedSupplierDetails>> {
  if (priceIds.length === 0) return new Map();
  const { data, error } = await selectInChunks(Array.from(new Set(priceIds)), (chunk) =>
    supabase.from("supplier_pricebook")
      .select("id, valid_from, valid_to, supplier_catalog_items(supplier_sku, suppliers(name))")
      .eq("tenant_id", tenantId)
      .in("id", chunk));
  if (error) throw mapSupabaseError(error, "Impossible de charger les offres retenues.");
  const rows = (data ?? []) as unknown as Array<{
    id: string;
    valid_from: string | null;
    valid_to: string | null;
    supplier_catalog_items: { supplier_sku: string | null; suppliers: { name: string } | null } | null;
  }>;
  return new Map(rows.map((row) => [row.id, {
    price_id: row.id,
    name: row.supplier_catalog_items?.suppliers?.name ?? null,
    reference: row.supplier_catalog_items?.supplier_sku ?? null,
    valid_from: row.valid_from,
    valid_to: row.valid_to,
  }]));
}

export type SupplierOfferConditions = {
  transport_mode?: "included" | "excluded" | null;
  unit?: string | null;
  min_quantity?: number | null;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
  is_withdrawn?: boolean;
  /** Raw offer price and A7 marking, read with the conditions (sub-lot 2.2). */
  unit_price_cents?: number | null;
  zero_price_kind?: string | null;
  /** Purchase unit conversion (sub-lot 2.9, P-18). */
  estimate_unit_code?: string | null;
  estimate_units_per_purchase_unit?: number | string | null;
  purchase_rounding?: string | null;
};

/** Read only the offers already being compared, with an explicit tenant fence. */
export async function readSupplierOfferConditions(
  supabase: SupabaseClient,
  tenantId: string,
  priceIds: string[],
  expectedRevisions?: ReadonlyMap<string, string | null>,
): Promise<Map<string, SupplierOfferConditions>> {
  if (priceIds.length === 0) return new Map<string, SupplierOfferConditions>();
  const { data, error } = await selectInChunks(Array.from(new Set(priceIds)), (chunk) =>
    supabase.from("supplier_pricebook")
      .select("id, updated_at, unit, min_quantity, valid_from, valid_to, is_active, unit_price_cents, zero_price_kind, estimate_unit_code, estimate_units_per_purchase_unit, purchase_rounding, supplier_catalog_items!supplier_pricebook_supplier_catalog_item_id_fkey(is_active)")
      .eq("tenant_id", tenantId)
      .in("id", chunk));
  if (error) throw mapSupabaseError(error, "Impossible de vérifier les conditions fournisseurs.");
  if (expectedRevisions && (data.length !== expectedRevisions.size ||
    data.some(row => expectedRevisions.get(row.id) !== row.updated_at))) {
    throw conflict("Une offre a changé. Relancez la comparaison.");
  }
  return new Map<string, SupplierOfferConditions>(data.map((row) => [row.id, {
    unit: row.unit,
    min_quantity: Number(row.min_quantity),
    valid_from: row.valid_from,
    valid_to: row.valid_to,
    is_active: row.is_active,
    ...(resolveEmbeddedOne(row.supplier_catalog_items)?.is_active === false && { is_active: false, is_withdrawn: true }),
    unit_price_cents: row.unit_price_cents,
    zero_price_kind: row.zero_price_kind,
    estimate_unit_code: row.estimate_unit_code,
    estimate_units_per_purchase_unit: row.estimate_units_per_purchase_unit,
    purchase_rounding: row.purchase_rounding,
  }]));
}
