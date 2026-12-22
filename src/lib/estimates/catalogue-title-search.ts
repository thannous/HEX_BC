import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  CATALOGUE_SUGGESTION_LIMIT, compareCatalogueSuggestions, computeCatalogueSearchRelevance, escapeIlikeToken,
  type CatalogueProductSuggestionRecord, type CatalogueSuggestionRank,
} from "@/lib/estimates/catalogue-suggestions";
import { isSupplierOfferPriceEligible } from "@/lib/estimates/supplier-offer-price";
import { mapSupabaseError } from "@/lib/http/api-response";
import type { Database } from "@/types/database";

export type SearchedProduct = Pick<CatalogueProductSuggestionRecord, "id" | "designation" | "reference" | "product_type" | "material"
  | "grade" | "dimensions" | "standard" | "unit_price_cents" | "updated_at"> & { family: string | null; is_active: boolean };
export type SearchedSupplier = { id: string; name: string; is_active: boolean };
/** An offer is searched by its own reference (supplier_sku) and ranked by the one of its supplier item (item_sku). */
export type SearchedOffer = {
  product_id: string; supplier_id: string; supplier_sku: string | null; item_sku: string | null; unit_price_cents: number;
  zero_price_kind: string | null; updated_at: string;
};
export type SearchedCatalogue = { products: SearchedProduct[]; suppliers: SearchedSupplier[]; offers: SearchedOffer[] };

/** How many rows each read of suggestEstimateCataloguePrices keeps: the search below keeps the same ones. */
export const CATALOGUE_SEARCH_LIMITS = { prefixProducts: 40, products: 80, familyProducts: 80, suppliers: 40, offers: 400 } as const;

// What a text of the catalogue belongs to, packed above the index of its article, supplier or offer.
const KIND_SHIFT = 28;
const INDEX_MASK = 2 ** KIND_SHIFT - 1;
const [DESIGNATION, REFERENCE, DETAIL, FAMILY, SUPPLIER, OFFER] = [0, 1, 2, 3, 4, 5];

/** `lists[key]` laid end to end: the entries of `key` are values[starts[key]] to values[starts[key + 1] - 1]. */
function flatten(lists: readonly (readonly number[] | undefined)[]) {
  const starts = new Int32Array(lists.length + 1);
  for (let key = 0; key < lists.length; key++) starts[key + 1] = starts[key] + (lists[key]?.length ?? 0);
  const values = new Int32Array(starts[lists.length]);
  lists.forEach((list, key) => { if (list) values.set(list, starts[key]); });
  return { starts, values };
}

/** The first `limit` distinct rows, in the order the database returned them. */
function firstRows(rows: number[], limit: number) {
  rows.sort((left, right) => left - right);
  let kept = 0;
  for (let index = 0; index < rows.length && kept < limit; index++) {
    if (index === 0 || rows[index] !== rows[index - 1]) rows[kept++] = rows[index];
  }
  rows.length = kept;
  return rows;
}

/**
 * Finds the article a line's title names, over a catalogue already read: the first supplier-backed article that
 * suggestEstimateCataloguePrices suggests for this query, from the same candidates, limits and ranking.
 *
 * Every text the search looks into lies in one string, the longest first. A title can only be inside a text at least as
 * long as itself, so each search reads the start of the string and nothing else.
 * `products` come in the order of their designation, `offers` from the most recent.
 */
export function createCatalogueTitleSearch({ products, suppliers, offers }: SearchedCatalogue): (query: string) => string | null {
  const productIndex = new Map(products.map((product, index) => [product.id, index]));
  const supplierIndex = new Map(suppliers.map((supplier, index) => [supplier.id, index]));
  const offerProduct = Int32Array.from(offers, (offer) => productIndex.get(offer.product_id) ?? -1);
  const offerSupplier = Int32Array.from(offers, (offer) => supplierIndex.get(offer.supplier_id) ?? -1);
  const productOffers: number[][] = Array.from(products, () => []);
  const supplierOffers: number[][] = Array.from(suppliers, () => []);
  for (let offer = 0; offer < offers.length; offer++) {
    productOffers[offerProduct[offer]]?.push(offer);
    supplierOffers[offerSupplier[offer]]?.push(offer);
  }
  const byProduct = flatten(productOffers), bySupplier = flatten(supplierOffers);

  const owners = new Map<string, number[]>();
  const add = (text: string | null | undefined, kind: number, index: number) => {
    if (!text) return;
    const key = text.toLowerCase(), entry = (kind << KIND_SHIFT) | index, list = owners.get(key);
    if (list) list.push(entry); else owners.set(key, [entry]);
  };
  products.forEach((product, index) => {
    // An archived article is only reached through its offers, found by their supplier or their reference.
    if (!product.is_active) return;
    add(product.designation, DESIGNATION, index);
    add(product.reference, REFERENCE, index);
    for (const detail of [product.product_type, product.material, product.grade, product.dimensions, product.standard]) add(detail, DETAIL, index);
    add(product.family, FAMILY, index);
  });
  suppliers.forEach((supplier, index) => add(supplier.name, SUPPLIER, index));
  offers.forEach((offer, index) => add(offer.supplier_sku, OFFER, index));

  const texts = [...owners.keys()].sort((left, right) => right.length - left.length);
  const entries = flatten(texts.map((text) => owners.get(text)));
  const starts = new Int32Array(texts.length + 1);
  texts.forEach((text, index) => { starts[index + 1] = starts[index] + text.length + 1; });
  const allTexts = texts.join("\n");
  /** For each length, the end of the texts at least that long. */
  const endByLength = new Int32Array((texts[0]?.length ?? 0) + 2);
  for (let index = 0; index < texts.length; index++) endByLength[texts[index].length] = starts[index + 1];
  for (let length = endByLength.length - 2; length >= 0; length--) endByLength[length] = Math.max(endByLength[length], endByLength[length + 1]);

  const textAt = (position: number) => {
    let low = 0, high = texts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= position) low = middle; else high = middle - 1;
    }
    return low;
  };
  const relevance = (query: string, product: SearchedProduct, supplierName: string, supplierSku: string | null) => computeCatalogueSearchRelevance({
    query, designation: product.designation, supplierName, supplierSku, productReference: product.reference,
    supplyTypeName: product.family, productType: product.product_type, material: product.material,
    grade: product.grade, dimensions: product.dimensions, standard: product.standard,
  });

  return (query) => {
    const searched = escapeIlikeToken(query).toLowerCase();
    if (searched.length < 2 || searched.length >= endByLength.length) return null;
    const reachable = allTexts.slice(0, endByLength[searched.length]);
    const prefix: number[] = [], containing: number[] = [], family: number[] = [], named: number[] = [], found: number[] = [];
    for (let position = reachable.indexOf(searched); position >= 0;) {
      const text = textAt(position);
      for (let cursor = entries.starts[text]; cursor < entries.starts[text + 1]; cursor++) {
        const kind = entries.values[cursor] >> KIND_SHIFT, index = entries.values[cursor] & INDEX_MASK;
        if (kind === OFFER) found.push(index);
        else if (kind === SUPPLIER) named.push(index);
        else if (kind === FAMILY) family.push(index);
        else {
          containing.push(index);
          if (kind !== DETAIL && position === starts[text]) prefix.push(index);
        }
      }
      position = reachable.indexOf(searched, starts[text + 1]);
    }

    const matched = new Set([
      ...firstRows(prefix, CATALOGUE_SEARCH_LIMITS.prefixProducts), ...firstRows(containing, CATALOGUE_SEARCH_LIMITS.products),
      ...firstRows(family, CATALOGUE_SEARCH_LIMITS.familyProducts),
    ]);
    for (const product of matched) for (let cursor = byProduct.starts[product]; cursor < byProduct.starts[product + 1]; cursor++) found.push(byProduct.values[cursor]);
    for (const supplier of firstRows(named, CATALOGUE_SEARCH_LIMITS.suppliers)) {
      for (let cursor = bySupplier.starts[supplier]; cursor < bySupplier.starts[supplier + 1]; cursor++) found.push(bySupplier.values[cursor]);
    }
    if (!found.length) return null;

    // The best offer of each article stands for it, among the articles found without any offer.
    const ranks = new Map<number, CatalogueSuggestionRank>();
    for (const index of firstRows(found, CATALOGUE_SEARCH_LIMITS.offers)) {
      const offer = offers[index], product = products[offerProduct[index]], supplier = suppliers[offerSupplier[index]];
      if (!product || !supplier?.is_active || !isSupplierOfferPriceEligible(offer)) continue;
      const rank: CatalogueSuggestionRank = { price_source: "supplier", updated_at: offer.updated_at,
        product_designation: product.designation, relevance_score: relevance(query, product, supplier.name, offer.item_sku) };
      const best = ranks.get(offerProduct[index]);
      if (rank.relevance_score > 0 && (!best || compareCatalogueSuggestions(rank, best) < 0)) ranks.set(offerProduct[index], rank);
    }
    if (!ranks.size) return null;
    for (const index of matched) {
      if (ranks.has(index)) continue;
      const product = products[index], score = relevance(query, product, "", null);
      if (score > 0) ranks.set(index, { price_source: product.unit_price_cents > 0 ? "reference" : "none", updated_at: product.updated_at,
        product_designation: product.designation, relevance_score: score });
    }
    const suggested = [...ranks].sort(([, left], [, right]) => compareCatalogueSuggestions(left, right)).slice(0, CATALOGUE_SUGGESTION_LIMIT)
      .find(([, rank]) => rank.price_source === "supplier");
    return suggested ? products[suggested[0]].id : null;
  };
}

/** The company's validated catalogue, read once for every title of an export. */
export async function loadCatalogueTitleSearch(supabase: SupabaseClient<Database>, tenantId: string) {
  const { data, error } = await supabase.rpc("read_catalogue_titles", { p_tenant_id: tenantId });
  if (error) throw mapSupabaseError(error, "Impossible de charger le catalogue pour comparer les fournisseurs.");
  return createCatalogueTitleSearch(data as unknown as SearchedCatalogue);
}
