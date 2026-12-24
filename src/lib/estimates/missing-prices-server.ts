import type { SupabaseClient } from "@supabase/supabase-js";

import { computeEstimateQualityFlagsForItem } from "@/lib/estimate-quality";
import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { Database } from "@/types/database";

type Row = Parameters<typeof computeEstimateQualityFlagsForItem>[0] & { version_id: string };

/** Every column the line's quality flags read. */
const COLUMNS = "id, version_id, item_type, pricing_status, line_nature, product_id, quantity, unit_price_ht_cents, supply_type_id, selected_supplier_price_id, h_mo, h_mo_atelier, h_mo_chantier, h_mo_per_unit, h_mo_atelier_per_unit, h_mo_chantier_per_unit, k_mo_atelier, k_mo_chantier, labor_role_id, labor_role_atelier_id, labor_role_chantier_id";

/**
 * How many lines of each version have no purchase price, by the very flag of the version's checks (`missing_price`).
 * One read for a whole list of versions, of the lines without a price only: the flag alone then says which of them
 * should have one. Null when the read fails: a margin is then unknown, never shown as complete.
 */
export async function countMissingPrices(supabase: SupabaseClient<Database>, tenantId: string, versionIds: readonly string[]) {
  try {
    const { data, error } = await readAllRowsInChunks<Row, unknown>(versionIds, (ids) => supabase
      .from("estimate_items")
      .select(COLUMNS, { count: "exact" })
      .eq("tenant_id", tenantId)
      .in("version_id", ids)
      .eq("item_type", "line")
      .or("unit_price_ht_cents.is.null,unit_price_ht_cents.lte.0"));
    if (error) return null;
    const counts = new Map(versionIds.map((id) => [id, 0]));
    for (const row of data ?? []) {
      if (computeEstimateQualityFlagsForItem(row).includes("missing_price")) counts.set(row.version_id, (counts.get(row.version_id) ?? 0) + 1);
    }
    return counts;
  } catch {
    return null;
  }
}
