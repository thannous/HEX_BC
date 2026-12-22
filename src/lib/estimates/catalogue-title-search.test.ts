import { describe, expect, it } from "vitest";

import {
  CATALOGUE_SUGGESTION_LIMIT, computeCatalogueSearchRelevance, isSupplierBackedCatalogueSuggestion, mergeCatalogueProductSuggestions,
  type CatalogueProductSuggestionRecord, type CataloguePriceSuggestion,
} from "@/lib/estimates/catalogue-suggestions";
import {
  CATALOGUE_SEARCH_LIMITS, createCatalogueTitleSearch, type SearchedCatalogue, type SearchedOffer, type SearchedProduct,
  type SearchedSupplier,
} from "@/lib/estimates/catalogue-title-search";
import { isSupplierOfferPriceEligible } from "@/lib/estimates/supplier-offer-price";

/**
 * Failure modes: an export no longer retains the article the screen retains, because the search over the catalogue
 * already read (1) misses a text, or finds one it should not (another field, a longer title, two texts end to end);
 * (2) keeps other rows than the database at one of its limits; (3) ranks its candidates otherwise; (4) forgets what the
 * reads leave out: an inactive supplier, an archived article, an unmarked offer at 0 €.
 * The reference below replays suggestEstimateCataloguePrices read by read, one row after the other.
 */
function searchedByTheScreen({ products, suppliers, offers }: SearchedCatalogue, query: string): string | null {
  const token = query.toLowerCase();
  const contains = (text: string | null | undefined) => (text ?? "").toLowerCase().includes(token);
  const starts = (text: string | null | undefined) => (text ?? "").toLowerCase().startsWith(token);
  const active = products.filter((product) => product.is_active);
  const matched = [...new Set([
    ...active.filter((product) => starts(product.designation) || starts(product.reference)).slice(0, CATALOGUE_SEARCH_LIMITS.prefixProducts),
    ...active.filter((product) => [product.designation, product.reference, product.product_type, product.material, product.grade,
      product.dimensions, product.standard].some(contains)).slice(0, CATALOGUE_SEARCH_LIMITS.products),
    ...active.filter((product) => contains(product.family)).slice(0, CATALOGUE_SEARCH_LIMITS.familyProducts),
  ])];
  const productIds = new Set(matched.map((product) => product.id));
  const supplierIds = new Set(suppliers.filter((supplier) => contains(supplier.name)).slice(0, CATALOGUE_SEARCH_LIMITS.suppliers).map((supplier) => supplier.id));
  const found = offers.filter((offer) => productIds.has(offer.product_id) || supplierIds.has(offer.supplier_id) || contains(offer.supplier_sku))
    .slice(0, CATALOGUE_SEARCH_LIMITS.offers);
  const suggestions = new Map<string, CataloguePriceSuggestion>();
  for (const offer of found.filter(isSupplierOfferPriceEligible)) {
    const product = products.find((candidate) => candidate.id === offer.product_id)!;
    const supplier = suppliers.find((candidate) => candidate.id === offer.supplier_id)!;
    const relevance_score = computeCatalogueSearchRelevance({
      query, designation: product.designation, supplierName: supplier.name, supplierSku: offer.item_sku,
      productReference: product.reference, supplyTypeName: product.family, productType: product.product_type,
      material: product.material, grade: product.grade, dimensions: product.dimensions, standard: product.standard,
    });
    const known = suggestions.get(product.id), updated_at = offer.updated_at;
    const isBetter = !known || relevance_score > known.relevance_score
      || (relevance_score === known.relevance_score && Date.parse(updated_at!) > Date.parse(known.updated_at!));
    if (supplier.is_active && relevance_score > 0 && isBetter) {
      suggestions.set(product.id, { price_source: "supplier", supplier_price_id: "offer", supplier_id: supplier.id, supplier_name: supplier.name,
        product_id: product.id, product_designation: product.designation, updated_at, relevance_score } as CataloguePriceSuggestion);
    }
  }
  return mergeCatalogueProductSuggestions({ query, stalePriceDays: 90, products: matched as unknown as CatalogueProductSuggestionRecord[],
    supplierSuggestions: [...suggestions.values()] }).find(isSupplierBackedCatalogueSuggestion)?.product_id ?? null;
}

const day = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 86_400_000).toISOString();

function article(id: string, designation: string, values: Partial<SearchedProduct> = {}): SearchedProduct {
  return { id, designation, reference: null, family: null, product_type: null, material: null, grade: null, dimensions: null,
    standard: null, unit_price_cents: 1000, updated_at: day(0), is_active: true, ...values };
}

function offer(product_id: string, values: Partial<SearchedOffer> = {}): SearchedOffer {
  return { product_id, supplier_id: "s1", supplier_sku: null, unit_price_cents: 900, zero_price_kind: null, updated_at: day(1),
    item_sku: values.supplier_sku ?? null, ...values };
}

const suppliers: SearchedSupplier[] = [
  { id: "s1", name: "Négoce Fictif", is_active: true }, { id: "s2", name: "Ancien Comptoir", is_active: false },
];

/** A catalogue as the database returns it: articles by designation, offers from the most recent. */
function fictionalCatalogue(random: () => number, size: number): SearchedCatalogue {
  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)];
  const words = ["Tube", "Vanne", "Coude", "inox", "cuivre", "DN 20", "DN 200", "d'arrêt", "(laiton)", "É", "à sertir", "50%"] as const;
  const wording = () => Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(words)).join(" ");
  const some = <T,>(value: T) => random() < 0.4 ? value : null;
  const everySupplier = Array.from({ length: 60 }, (_, index) => ({
    id: `s${index}`, name: pick(["Négoce", "Comptoir", "Tube et Cie"]) + ` ${index}`, is_active: random() < 0.8,
  }));
  const products = Array.from({ length: size }, (_, index) => article(`p${index}`, `${wording()} ${pick(["", index])}`.trim(), {
    reference: some(`REF-${index % 50}`), family: some(pick(["Raccords", "Tubes", "Vannes"])), product_type: some(pick(words)),
    material: some(pick(words)), grade: some("304L"), dimensions: some(pick(["DN 20", "DN 25"])), standard: some("NF EN 1057"),
    unit_price_cents: pick([0, 1200]), updated_at: day(index % 30), is_active: random() < 0.9,
  })).sort((left, right) => left.designation < right.designation ? -1 : left.designation > right.designation ? 1 : 0);
  const offers = Array.from({ length: size * 2 }, (_, index) => {
    const supplier_sku = some(`SKU${index % 90}`);
    return offer(pick(products).id, { supplier_id: pick(everySupplier).id, supplier_sku, unit_price_cents: pick([0, 700, 900]),
      zero_price_kind: random() < 0.1 ? "free" : null, updated_at: day(index),
      item_sku: random() < 0.9 ? supplier_sku : `ART${index}` });
  }).reverse();
  return { products, suppliers: everySupplier, offers };
}

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

describe("the article a line's title names, over a catalogue already read", () => {
  it.each([[1, 12], [2, 60], [3, 300], [4, 600]])("is the one the screen suggests first (catalogue %i, %i articles)", (seed, size) => {
    const random = mulberry32(seed), catalogue = fictionalCatalogue(random, size), search = createCatalogueTitleSearch(catalogue);
    const texts = [...catalogue.products.flatMap((product) => [product.designation, product.reference, product.family, product.standard]),
      ...catalogue.suppliers.map((supplier) => supplier.name), ...catalogue.offers.map((row) => row.supplier_sku)].filter((text) => text != null);
    const queries = ["tube", "vanne", "dn 20", "né", "é", "sku1", "ref-4", "304l", "inox cuivre", "absent", "e t", "0 v", "", "'", "%%%"];
    for (let index = 0; index < 250; index++) {
      const text = texts[Math.floor(random() * texts.length)].toLowerCase(), start = random() < 0.5 ? 0 : Math.floor(random() * text.length);
      queries.push(text.slice(start, random() < 0.5 ? undefined : start + 2 + Math.floor(random() * 6)).trim() + (random() < 0.1 ? " x" : ""));
    }
    const answers = queries.map((query) => [query, search(query)]);
    expect(answers).toEqual(queries.map((query) => [query, query.length < 2 ? null : searchedByTheScreen(catalogue, query)]));
    // Both answers must occur, or the comparison proves nothing.
    expect(answers.some(([, id]) => id !== null) && answers.some(([, id]) => id === null)).toBe(true);
  });

  it("is found by each text of the article, of its supplier and of its offer", () => {
    const search = createCatalogueTitleSearch({ suppliers, offers: [offer("p1", { supplier_sku: "SKU-77" })], products: [article("p1", "Coude à sertir", {
      reference: "REF-1", family: "Raccords", product_type: "Courbe", material: "Inox", grade: "304L", dimensions: "DN 50", standard: "NF 10253",
    })] });
    for (const query of ["coude", "sertir", "ref-1", "raccord", "courbe", "inox", "304l", "dn 50", "10253", "négoce", "sku-77"]) expect([query, search(query)]).toEqual([query, "p1"]);
    expect(search("coude à sertir dn 50")).toBeNull();
    expect(search("ref-1 raccords")).toBeNull();
  });

  it.each(["Robinet d'arrêt", "Vanne (laiton), DN 20", "Glycol 50%", "K_Tuy"])("is found by its whole wording « %s » (#1657)", (designation) => {
    expect(createCatalogueTitleSearch({ suppliers, offers: [offer("p1")], products: [article("p1", designation)] })(designation.toLowerCase())).toBe("p1");
  });

  it("leaves out an inactive supplier, an unmarked offer at 0 € and an article without an offer", () => {
    const products = [article("p1", "Vanne A"), article("p2", "Vanne B"), article("p3", "Vanne C"), article("p4", "Vanne D")];
    const refused = [offer("p1", { supplier_id: "s2" }), offer("p2", { unit_price_cents: 0 })];
    expect(createCatalogueTitleSearch({ suppliers, products, offers: refused })("vanne")).toBeNull();
    const offers = [...refused, offer("p4", { unit_price_cents: 0, zero_price_kind: "included" })];
    expect(createCatalogueTitleSearch({ suppliers, products, offers })("vanne")).toBe("p4");
  });

  it("reaches an archived article by the reference of its offer only", () => {
    const search = createCatalogueTitleSearch({ suppliers, products: [article("p1", "Vanne A", { is_active: false })],
      offers: [offer("p1", { supplier_sku: "SKU-1" })] });
    expect(search("vanne")).toBeNull();
    expect(search("sku-1")).toBe("p1");
  });

  // Each case puts `before` rows ahead of the only one with a usable offer: one more than the limit leaves room for hides it.
  const several = <T,>(count: number, build: (index: number) => T) => Array.from({ length: count }, (_, index) => build(index));
  it.each<[string, number, string, (before: number) => SearchedCatalogue]>([
    ["articles whose wording contains the title", CATALOGUE_SEARCH_LIMITS.products, "vanne", (before) => ({ suppliers, offers: [offer("last")],
      products: [...several(before, (index) => article(`p${index}`, "Une vanne")), article("last", "Une vanne")] })],
    ["articles whose wording starts with the title", CATALOGUE_SEARCH_LIMITS.prefixProducts, "vanne", (before) => ({ suppliers, offers: [offer("last")],
      products: [...several(CATALOGUE_SEARCH_LIMITS.products, (index) => article(`c${index}`, "Une vanne")),
        ...several(before, (index) => article(`p${index}`, "Vanne")), article("last", "Vanne")] })],
    ["articles of the family", CATALOGUE_SEARCH_LIMITS.familyProducts, "raccord", (before) => ({ suppliers, offers: [offer("last")],
      products: [...several(before, (index) => article(`p${index}`, "Coude", { family: "Raccords" })), article("last", "Té", { family: "Raccords" })] })],
    ["suppliers", CATALOGUE_SEARCH_LIMITS.suppliers, "négoce", (before) => ({ offers: [offer("last", { supplier_id: "last" })], products: [article("last", "Té")],
      suppliers: [...several(before, (index) => ({ id: `n${index}`, name: "Négoce", is_active: true })), { id: "last", name: "Négoce", is_active: true }] })],
    ["offers", CATALOGUE_SEARCH_LIMITS.offers, "sku", (before) => ({ suppliers, products: [article("last", "Té")],
      offers: [...several(before, () => offer("last", { supplier_sku: "SKU", unit_price_cents: 0 })), offer("last", { supplier_sku: "SKU" })] })],
    ["suggestions", CATALOGUE_SUGGESTION_LIMIT, "vanne", (before) => ({ suppliers, offers: [offer("last")],
      products: [article("last", "Une vanne"), ...several(before, (index) => article(`p${index}`, "Vanne"))] })],
  ])("keeps the first %s as the database does (%i)", (_name, limit, query, catalogue) => {
    for (const [before, expected] of [[limit - 1, "last"], [limit, null]] as const) {
      expect(createCatalogueTitleSearch(catalogue(before))(query)).toBe(expected);
      expect(searchedByTheScreen(catalogue(before), query)).toBe(expected);
    }
  });

  it("answers nothing over an empty catalogue", () => {
    expect(createCatalogueTitleSearch({ suppliers: [], products: [], offers: [] })("vanne")).toBeNull();
  });
});
