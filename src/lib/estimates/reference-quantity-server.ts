import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { validatedVolume, type SelectedReferencePrice } from "./reference-quantity";

/** Keep an optional warning from preventing a draft from opening. No suppliers or purchase details are read. */
export async function readSelectedReferencePrices(supabase: SupabaseClient<Database>, tenantId: string, ids: string[],
  options?: { throwOnError: boolean }) {
  const selected = new Map<string, SelectedReferencePrice>();
  const { data, error } = await selectInChunks([...new Set(ids)], chunk =>
    supabase.from("products")
      .select("id, unit, unit_price_cents, reference_quantity, reference_price_validation_id, catalogue_status")
      .eq("tenant_id", tenantId).eq("is_active", true).eq("catalogue_status", "validated").in("id", chunk));
  if (error) {
    if (options?.throwOnError) throw error;
    return selected;
  }
  for (const article of data) {
    const { reference_quantity } = validatedVolume(article);
    if (reference_quantity) selected.set(article.id, {
      product_id: article.id, unit: article.unit, unit_price_cents: article.unit_price_cents, reference_quantity,
    });
  }
  return selected;
}
