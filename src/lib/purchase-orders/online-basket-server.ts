import type { OnlineBasketArticle } from "@/lib/purchase-orders/online-basket";
import type { createSupabaseServerClient } from "@/lib/supabase/server";
import { readAllRowsInChunks } from "@/lib/supabase/read-all";

export async function readOnlineBasketArticles(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  order: { tenant_id: string; supplier_id: string },
  articles: readonly (Pick<OnlineBasketArticle, "designation" | "reference" | "quantity" | "unit"> & { product_id: string | null })[],
): Promise<OnlineBasketArticle[] | null> {
  const productIds = articles.flatMap(({ product_id }) => product_id ? [product_id] : []);
  const [references, packagings] = await Promise.all([
    readAllRowsInChunks(productIds, (chunk) => supabase.from("supplier_catalog_items")
      .select("id, product_id, product_url", { count: "exact" }).eq("tenant_id", order.tenant_id)
      .eq("supplier_id", order.supplier_id).eq("is_active", true).eq("reference_needs_review", false).in("product_id", chunk)),
    readAllRowsInChunks(productIds, (chunk) => supabase.from("product_packagings")
      .select("id, product_id, label, quantity, unit", { count: "exact" }).eq("tenant_id", order.tenant_id)
      .eq("is_usual", true).in("product_id", chunk)),
  ]);
  if (references.error || packagings.error) return null;

  const urls = new Map((references.data ?? []).map((reference) => [reference.product_id, reference.product_url]));
  const usualPacks = new Map((packagings.data ?? []).map((packaging) => [packaging.product_id, {
    label: packaging.label, quantity: Number(packaging.quantity), unit: packaging.unit,
  }]));
  return articles.map(({ product_id, designation, reference, quantity, unit }) => ({
    designation, reference, quantity, unit,
    productUrl: product_id ? urls.get(product_id) ?? null : null,
    packaging: product_id ? usualPacks.get(product_id) ?? null : null,
  }));
}
