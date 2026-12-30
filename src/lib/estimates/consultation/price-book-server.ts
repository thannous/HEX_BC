import "server-only";

import { getStalePriceDaysForTenant } from "@/lib/feature-flags";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { referenceProductId, validatedVolume } from "../reference-quantity";
import type { AuthenticatedContext } from "../server-context";
import { comparisonFields, hydrateSuggestedCatalogueCandidates } from "../supplier-comparison-server";
import { readSupplierOfferConditions } from "../supplier-offer-conditions";
import type { Item } from "./needs";
import type { PriceBook, Reference, Tariff } from "./prices";

export async function priceBook({ supabase, tenantId }: AuthenticatedContext, items: Item[], currency: string): Promise<PriceBook> {
  const ids = [...new Set(items.flatMap(item => item.selected_supplier_price_id ?? []))];
  const products = [...new Set(items.flatMap(item => item.product_id ?? []))];
  const priced = new Set(items.flatMap(item => referenceProductId(item, 3) ?? []));
  const [tariffs, articles, staleDays] = await Promise.all([
    selectInChunks(ids, chunk => supabase.from("supplier_pricebook").select(comparisonFields)
      .eq("tenant_id", tenantId).in("id", chunk)),
    selectInChunks(products, chunk => supabase.from("products")
      .select("id,reference,unit,unit_price_cents,reference_price_validation_id,catalogue_status,reference_quantity")
      .eq("tenant_id", tenantId).eq("is_active", true).eq("catalogue_status", "validated").in("id", chunk)),
    getStalePriceDaysForTenant(tenantId, { supabase }),
  ]);
  if (articles.error || tariffs.error) throw new Error("Lecture des tarifs impossible.");
  const validationIds = articles.data.filter(a=>priced.has(a.id)).flatMap(a => a.reference_price_validation_id ?? []);
  const validations = await selectInChunks(validationIds, chunk => supabase.from("product_reference_price_validations")
    .select("id,product_id,validated_at,currency").eq("tenant_id", tenantId).in("id", chunk));
  if (validations.error) throw new Error("Lecture des références impossible.");
  const byId = new Map(validations.data.map(v => [v.id, v]));
  const references = new Map<string, Reference>();
  for (const article of articles.data) {
    const validation = article.reference_price_validation_id && byId.get(article.reference_price_validation_id);
    if (validation && validation.product_id === article.id) references.set(article.id, {
      unit: article.unit, cents: article.unit_price_cents, quantity: validatedVolume(article).reference_quantity ?? null,
      date: validation.validated_at.slice(0, 10), currency: validation.currency,
    });
  }
  const revisions = new Map(tariffs.data.map(t => [t.id, t.updated_at]));
  const [conditions, active, hydrated] = await Promise.all([
    readSupplierOfferConditions(supabase, tenantId, [...revisions.keys()], revisions),
    selectInChunks([...new Set(tariffs.data.map(t => t.product_id))], chunk => supabase.from("products").select("id")
      .eq("tenant_id", tenantId).eq("is_active", true).eq("catalogue_status", "validated").in("id", chunk)),
    hydrateSuggestedCatalogueCandidates({ supabase, tenantId, supplierPrices: tariffs.data, stalePriceDays: staleDays,
      query: "", filterByRelevance: false }),
  ]);
  if (active.error) throw new Error("État des articles indisponible.");
  const validated = new Set(active.data.map(p => p.id));
  const selected = new Map<string, Tariff>();
  for (const candidate of hydrated.candidates) {
    const condition = conditions.get(candidate.supplier_price_id);
    if (condition) selected.set(candidate.supplier_price_id, {
      ...condition, product: candidate.product_id, currency: candidate.currency ?? "EUR",
      is_active: condition.is_active && validated.has(candidate.product_id) && hydrated.activeSuppliers.has(candidate.supplier_id),
      adjusted: candidate.adjusted_purchase_unit_price_cents, supplier: candidate.supplier_name,
      date: candidate.updated_at?.slice(0, 10) ?? null,
    });
  }
  return { codes: new Map(articles.data.map(a => [a.id, a.reference])), tariffs: selected, references, currency, staleDays, today: new Date().toISOString().slice(0, 10) };
}
