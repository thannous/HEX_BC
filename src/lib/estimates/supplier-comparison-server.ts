import "server-only";

import { selectInChunks } from "@/lib/supabase/in-chunks";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";

import { type SupabaseClient } from "@supabase/supabase-js";

import { isPriceStale } from "@/lib/catalogue/stale-prices";
import { readArticleFoTypes } from "@/lib/estimates/article-family-server";
import { readSiteCostSource } from "@/lib/estimates/fo-price-origin";

import { getFeatureFlagValueForTenant, getStalePriceDaysForTenant } from "@/lib/feature-flags";

import {
  computeCatalogueSearchRelevance,
  isSupplierBackedCatalogueSuggestion,
  mergeCatalogueProductSuggestions,
  type CatalogueProductSuggestionRecord,
} from "@/lib/estimates/catalogue-suggestions";
import { CATALOGUE_SEARCH_LIMITS, loadCatalogueTitleSearch } from "@/lib/estimates/catalogue-title-search";

import { readSupplierOfferConditions } from "@/lib/estimates/supplier-offer-conditions";

import { estimateLineUnit } from "@/lib/estimates/supplier-offer-units";
import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";

import { isSupplierOfferPriceEligible } from "@/lib/estimates/supplier-offer-price";
import { ilikeLiteral, orIlike } from "@/lib/supabase/ilike";

import {
  offerEstimateUnit,
  offerEstimateUnitPriceCents,
} from "@/lib/estimates/supplier-offer-purchase-unit";

import type { Database } from "@/types/database";

import { badRequest, conflict, mapSupabaseError, notFound } from "@/lib/http/api-response";

import { getAuthenticatedContext, getVersionAccessOrThrow } from "./server-context";

import {
  summarizeEstimateSupplierComparisonCoverage,
  type EstimateSupplierComparison,
  buildEstimateSupplierPreselectionReview,
  buildEstimateSupplierComparisonAlternatives,
  findSelectedSupplierComparisonAlternative,
  computeEstimateSupplierComparisonRiskFlags,
  computeEstimateSupplierComparisonCoverageStatus,
  type SuggestedCataloguePrice,
  type ComparisonProduct,
  type SupplierPricebookRow,
  buildSuggestedCatalogueAlternatives,
  type HydratedSuggestedCatalogueCandidate,
  toTimestamp,
} from "./supplier-comparison";

type Supabase = SupabaseClient<Database>;

const MAX_SUPPLIER_COMPARISON_ITEMS = 200;

/**
 * The offer as the suggestions read it: the supplier's reference and address come from the article's supplier item,
 * and an offer whose item is inactive (TI-691: the supplier was withdrawn from the article) is not an active offer,
 * even though its price row stays active: it is never suggested, ranked or preselected. A row read without its
 * item (no embed) keeps its own flag.
 */
function normalizeSupplierPricebookRow(row: SupplierPricebookRow): SupplierPricebookRow {
  const joinedItem = Array.isArray(row.supplier_catalog_items)
    ? row.supplier_catalog_items[0] ?? null
    : row.supplier_catalog_items ?? null;

  return {
    ...row,
    is_active: row.is_active && joinedItem?.is_active !== false,
    supplier_sku:
      joinedItem && Object.prototype.hasOwnProperty.call(joinedItem, "supplier_sku")
        ? joinedItem.supplier_sku
        : row.supplier_sku,
    product_url:
      joinedItem && Object.prototype.hasOwnProperty.call(joinedItem, "product_url")
        ? joinedItem.product_url
        : row.product_url ?? null,
  };
}

async function resolvePreferredSupplierIdForCandidates(input: {
  supabase: Supabase;
  tenantId: string;
  supplierPrices: SupplierPricebookRow[];
}) {
  const preferredSupplierValue = await getFeatureFlagValueForTenant(
    input.tenantId,
    "PREFERRED_SUPPLIER_ID",
    { supabase: input.supabase }
  );

  if (preferredSupplierValue && /^[0-9a-fA-F-]{36}$/.test(preferredSupplierValue)) {
    return preferredSupplierValue;
  }

  return mostFrequentSupplier(input.supplierPrices);
}

function mostFrequentSupplier(prices: { supplier_id: string }[]) {
  const supplierFrequency = new Map<string, number>();
  prices.forEach((row) => {
    supplierFrequency.set(
      row.supplier_id,
      (supplierFrequency.get(row.supplier_id) ?? 0) + 1
    );
  });

  return (
    [...supplierFrequency.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ??
    null
  );
}

export async function hydrateSuggestedCatalogueCandidates(input: {
  supabase: Supabase;
  tenantId: string;
  supplierPrices: SupplierPricebookRow[];
  stalePriceDays: number;
  query: string;
  filterByRelevance: boolean;
}): Promise<{ candidates: HydratedSuggestedCatalogueCandidate[]; activeSuppliers: Set<string> }> {
  const activeSuppliers = new Set<string>();
  if (input.supplierPrices.length === 0) {
    return { candidates: [], activeSuppliers };
  }

  const productById = new Map<string, CatalogueProductSuggestionRecord>();
  const supplierById = new Map<string, { id: string; name: string }>();

  const productIds = Array.from(new Set(input.supplierPrices.map((row) => row.product_id)));
  if (productIds.length > 0) {
    const { data: productsData, error: productsError } = await selectInChunks(productIds, (ids) => input.supabase
      .from("products")
      .select(
        "id, designation, reference, supply_types(id, name), product_type, material, grade, dimensions, standard, unit, unit_price_cents, updated_at, reference_transport_mode, catalogue_status"
      )
      .eq("tenant_id", input.tenantId)
      // The family is read in the company of the article, as the catalogue page joins it.
      .eq("supply_types.tenant_id", input.tenantId)
      .in("id", ids));

    if (productsError) {
      throw mapSupabaseError(
        productsError,
        "Impossible de charger les produits des suggestions."
      );
    }

    ((productsData ?? []) as unknown as CatalogueProductSuggestionRecord[]).forEach((product) => {
      productById.set(product.id, product);
    });
  }

  const supplierIds = Array.from(new Set(input.supplierPrices.map((row) => row.supplier_id)));
  if (supplierIds.length > 0) {
    const { data: suppliersData, error: suppliersError } = await selectInChunks(supplierIds, (ids) => input.supabase
      .from("suppliers")
      .select("id, name, is_active")
      .eq("tenant_id", input.tenantId)
      .in("id", ids));

    if (suppliersError) {
      throw mapSupabaseError(
        suppliersError,
        "Impossible de charger les fournisseurs des suggestions."
      );
    }

    suppliersData.forEach((supplier) => {
      supplierById.set(supplier.id, supplier);
      if (supplier.is_active) activeSuppliers.add(supplier.id);
    });
  }

  const supplierPriceIds = input.supplierPrices.map((row) => row.id);
  const materialIndexBySupplierPriceId = new Map<
    string,
    {
      index_code: string;
      index_value: number;
      updated_at: string;
      index_date: string;
    }
  >();

  if (supplierPriceIds.length > 0) {
    const { data: linksData, error: linksError } = await readAllRowsInChunks(supplierPriceIds, (pageIds) => input.supabase
      .from("dpgf_catalogue_links")
      .select("supplier_price_id, material_index_id, id", { count: "exact" })
      .eq("tenant_id", input.tenantId)
      .in("supplier_price_id", pageIds));

    if (linksError) {
      throw mapSupabaseError(
        linksError,
        "Impossible de charger les liaisons catalogue des suggestions."
      );
    }

    const links = (linksData ?? []) as Array<{
      supplier_price_id: string | null;
      material_index_id: string | null;
    }>;
    const materialIndexIds = Array.from(
      new Set(
        links
          .map((link) => link.material_index_id)
          .filter((value): value is string => typeof value === "string")
      )
    );

    if (materialIndexIds.length > 0) {
      const { data: indicesData, error: indicesError } = await readAllRowsInChunks(materialIndexIds, (pageIds) => input.supabase
        .from("material_indices")
        .select("id, index_code, index_value, updated_at, index_date", { count: "exact" })
        .eq("tenant_id", input.tenantId)
        .in("id", pageIds));

      if (indicesError) {
        throw mapSupabaseError(
          indicesError,
          "Impossible de charger les indices matériaux des suggestions."
        );
      }

      const indexById = new Map(
        ((indicesData ?? []) as Array<{
          id: string;
          index_code: string;
          index_value: number;
          updated_at: string;
          index_date: string;
        }>).map((index) => [index.id, index])
      );

      links.forEach((link) => {
        if (!link.supplier_price_id || !link.material_index_id) return;
        const index = indexById.get(link.material_index_id);
        if (!index) return;
        materialIndexBySupplierPriceId.set(link.supplier_price_id, index);
      });
    }
  }

  const now = new Date();

  const candidates = input.supplierPrices
    .map((row) => {
      const product = productById.get(row.product_id);
      const supplier = supplierById.get(row.supplier_id);
      const materialIndex = materialIndexBySupplierPriceId.get(row.id);
      const hasMaterialIndexAdjustment =
        typeof materialIndex?.index_value === "number" && materialIndex.index_value > 0;
      // 2.9: a converted offer prices the estimate per estimate unit (bar of 3 m at 262,45 € → 87,48 €/ml).
      const adjustedPurchaseUnitPriceCents = hasMaterialIndexAdjustment
        ? Math.round((row.unit_price_cents * materialIndex.index_value) / 100)
        : row.unit_price_cents;
      const adjustedUnitPriceCents = offerEstimateUnitPriceCents(row, adjustedPurchaseUnitPriceCents);
      const updatedAt = row.updated_at ?? row.created_at ?? null;
      const relevanceScore = computeCatalogueSearchRelevance({
        query: input.query,
        designation: product?.designation ?? "",
        supplierName: supplier?.name ?? "",
        supplierSku: row.supplier_sku ?? null,
        productReference: product?.reference ?? null,
        supplyTypeName: product?.supply_types?.name ?? null,
        productType: product?.product_type ?? null,
        material: product?.material ?? null,
        grade: product?.grade ?? null,
        dimensions: product?.dimensions ?? null,
        standard: product?.standard ?? null,
      });

      return {
        price_source: "supplier",
        supplier_price_id: row.id,
        product_id: row.product_id,
        product_designation: product?.designation ?? "Produit",
        product_reference: product?.reference ?? null,
        product_supply_type_id: product?.supply_types?.id ?? null,
        product_supply_type_name: product?.supply_types?.name ?? null,
        product_type: product?.product_type ?? null,
        product_material: product?.material ?? null,
        product_grade: product?.grade ?? null,
        product_dimensions: product?.dimensions ?? null,
        product_standard: product?.standard ?? null,
        product_catalogue_status: product?.catalogue_status ?? "validated",
        supplier_id: row.supplier_id,
        supplier_name: supplier?.name ?? "Fournisseur",
        supplier_reference: row.supplier_sku ?? null,
        unit: offerEstimateUnit(row),
        unit_price_cents: row.unit_price_cents,
        adjusted_unit_price_cents: adjustedUnitPriceCents,
        currency: row.currency ?? null,
        updated_at: updatedAt,
        is_stale: isPriceStale(
          { updatedAt, createdAt: row.created_at ?? null },
          input.stalePriceDays,
          now
        ),
        stale_days: input.stalePriceDays,
        relevance_score: relevanceScore,
        has_material_index_adjustment: hasMaterialIndexAdjustment,
        material_index_code: materialIndex?.index_code ?? null,
        material_index_value: materialIndex?.index_value ?? null,
        catalogue_url: row.product_url ?? extractCatalogueUrl(row.notes),
        zero_price_kind: row.zero_price_kind ?? null,
        transport_mode: row.transport_mode ?? null,
        purchase_unit: row.unit ?? null,
        adjusted_purchase_unit_price_cents: adjustedPurchaseUnitPriceCents,
        estimate_unit_code: row.estimate_unit_code ?? null,
        estimate_units_per_purchase_unit: row.estimate_units_per_purchase_unit ?? null,
        purchase_rounding: row.purchase_rounding ?? null,
      } satisfies HydratedSuggestedCatalogueCandidate;
    })
    .filter((candidate) =>
      !input.filterByRelevance || (activeSuppliers.has(candidate.supplier_id) && candidate.relevance_score > 0)
    )
    .sort((left, right) => {
      if (right.relevance_score !== left.relevance_score) {
        return right.relevance_score - left.relevance_score;
      }
      return toTimestamp(right.updated_at) - toTimestamp(left.updated_at);
    });
  return { candidates, activeSuppliers };
}

export const comparisonFields =
  "id, supplier_id, product_id, supplier_sku, unit, unit_price_cents, zero_price_kind, transport_mode, estimate_unit_code, estimate_units_per_purchase_unit, purchase_rounding, currency, updated_at, created_at, notes, is_active";

type ComparisonLine = {
  title: string;
  product_id?: string | null;
  selected_supplier_price_id: string | null;
};
/** The article a line's title names: its first supplier-backed suggestion, or none. */
type FindTitledProduct = (query: string) => string | null | Promise<string | null>;

const COMPARED_COLUMNS =
  "id, item_type, title, quantity, description, unit_code, unit_price_ht_cents, product_id, selected_supplier_price_id, fo_price_origin";
type ComparedItem = {
  id: string;
  item_type: Database["public"]["Enums"]["estimate_item_type"];
  title: string;
  quantity: number;
  unit_price_ht_cents: number | null;
  description: string | null;
  unit_code?: string | null;
  product_id: string | null;
  selected_supplier_price_id: string | null;
  fo_price_origin?: unknown;
};

/**
 * Search identifies an article, never the set of competing offers. A SKU search
 * may find a single supplier, or the suggestion window may omit older prices.
 * Read every active offer of each resolved article before ranking per line.
 */
async function readComparisonProducts(
  supabase: Supabase, tenantId: string, items: ComparisonLine[], stalePriceDays: number, findTitledProduct: FindTitledProduct,
) {
  const selectedIds = [...new Set(items.flatMap(item => item.selected_supplier_price_id ? [item.selected_supplier_price_id] : []))];
  const selected = await selectInChunks(selectedIds, ids => supabase.from("supplier_pricebook")
    .select(`${comparisonFields}, supplier_catalog_items!supplier_pricebook_supplier_catalog_item_id_fkey(supplier_sku, product_url, is_active)`)
    .eq("tenant_id", tenantId).in("id", ids));
  if (selected.error) throw mapSupabaseError(selected.error, "Impossible de charger la sélection fournisseur actuelle.");
  const byId = new Map((selected.data as unknown as SupplierPricebookRow[]).map(row => [row.id, normalizeSupplierPricebookRow(row)]));
  if (selectedIds.length !== byId.size) throw conflict("Une offre retenue est introuvable. Vérifiez la sélection.");

  const searches = new Map<string, ReturnType<FindTitledProduct>>();
  const productIds = await Promise.all(items.map(item => {
    if (item.selected_supplier_price_id) return byId.get(item.selected_supplier_price_id)!.product_id;
    if (item.product_id) return item.product_id;
    const query = normalizeSupplierComparisonQuery(item.title);
    if (query.length < 2) return null;
    if (!searches.has(query)) searches.set(query, findTitledProduct(query));
    return searches.get(query)!;
  }));
  const peers = await readAllRowsInChunks(productIds.filter(id => id !== null), ids => supabase
    .from("supplier_pricebook")
    .select(`${comparisonFields}, supplier_catalog_items!supplier_pricebook_supplier_catalog_item_id_fkey!inner(supplier_sku, product_url, is_active), products!supplier_pricebook_product_id_fkey!inner(catalogue_status, is_active)`, { count: "exact" })
    .eq("tenant_id", tenantId).in("product_id", ids).eq("is_active", true)
    .eq("supplier_catalog_items.is_active", true)
    .eq("products.catalogue_status", "validated").eq("products.is_active", true));
  if (peers.error) throw mapSupabaseError(peers.error, "Impossible de charger les offres de l’article.");
  const active = new Set<string>();
  for (const raw of peers.data as unknown as SupplierPricebookRow[]) {
    const row = normalizeSupplierPricebookRow(raw);
    const previous = byId.get(row.id);
    if (previous && (previous.updated_at !== row.updated_at || previous.product_id !== row.product_id)) {
      throw conflict("Une offre a changé. Relancez la comparaison.");
    }
    // A selected, unmarked zero is still a live offer. Keep its actual status for the refusal on that line.
    if (!previous && !isSupplierOfferPriceEligible(row)) continue;
    active.add(row.id);
    byId.set(row.id, row);
  }

  const { candidates, activeSuppliers } = await hydrateSuggestedCatalogueCandidates({
    supabase, tenantId, supplierPrices: [...byId.values()], stalePriceDays, query: "", filterByRelevance: false,
  });
  const grouped = new Map<string, HydratedSuggestedCatalogueCandidate[]>();
  const retainedOnly = new Map<string, HydratedSuggestedCatalogueCandidate>();
  const isActive = (candidate: HydratedSuggestedCatalogueCandidate) =>
    active.has(candidate.supplier_price_id) && activeSuppliers.has(candidate.supplier_id);
  for (const candidate of candidates) {
    if (!isActive(candidate) || !isSupplierOfferPriceEligible(candidate)) {
      retainedOnly.set(candidate.supplier_price_id, candidate);
      continue;
    }
    const group = grouped.get(candidate.product_id) ?? [];
    group.push(candidate);
    grouped.set(candidate.product_id, group);
  }
  const preferred = grouped.size
    ? await getFeatureFlagValueForTenant(tenantId, "PREFERRED_SUPPLIER_ID", { supabase }) : null;
  const preferredByProduct = new Map([...grouped].map(([id, group]) => [id, preferred && /^[0-9a-fA-F-]{36}$/.test(preferred)
    ? preferred : mostFrequentSupplier(group)]));
  const articleOf = (candidate: HydratedSuggestedCatalogueCandidate) =>
    ({ supply_type_id: candidate.product_supply_type_id, product_type: candidate.product_type });
  const familyOf = await readArticleFoTypes(supabase, tenantId, candidates.map(articleOf));
  const products = items.map((item, index): ComparisonProduct => {
    const id = productIds[index];
    const group = id ? grouped.get(id) ?? [] : [];
    const retained = item.selected_supplier_price_id && retainedOnly.get(item.selected_supplier_price_id);
    const compared = retained ? [...group, retained] : group;
    return {
      candidates: compared,
      articleSupplyTypeId: compared[0] ? familyOf(articleOf(compared[0])) : null,
      preferredSupplierId: id ? preferredByProduct.get(id) ?? null : null,
    };
  });

  const revisions = new Map(candidates.map(candidate => [candidate.supplier_price_id, candidate.updated_at]));
  const conditions = await readSupplierOfferConditions(supabase, tenantId, [...revisions.keys()], revisions);
  // A withdrawn supplier or an archived article may explain the current selection only.
  for (const [id, candidate] of retainedOnly) {
    if (!isActive(candidate)) conditions.set(id, { ...conditions.get(id), is_active: false });
  }
  return { products, conditions };
}

function normalizeSupplierComparisonQuery(value: string | null | undefined) {
  if (!value) return "";
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function extractCatalogueUrl(value: string | null | undefined) {
  if (!value) return null;
  const match = value.match(/https?:\/\/[^\s]+/i);
  if (!match?.[0]) return null;
  return match[0];
}

export async function suggestEstimateCataloguePrices(
  versionId: string,
  query: string,
  // A deliberate search (the "associate an article" panel) may reach drafts; it shows them labelled.
  // « Proposer les prix » also keeps the reference price of an article that has supplier offers.
  options: { includeDrafts?: boolean; withReferencePrices?: boolean } = {}
) {
  const includeDrafts = options.includeDrafts === true;
  const normalizedQuery = query.trim();
  if (normalizedQuery.length < 2) {
    throw badRequest("Le paramètre q doit contenir au moins 2 caractères.");
  }

  const context = await getAuthenticatedContext();
  const { supabase, tenantId } = context;
  await getVersionAccessOrThrow(supabase, versionId, context);

  const stalePriceDays = await getStalePriceDaysForTenant(tenantId, { supabase });
  // The search takes the wording as it is written, « d'arrêt » and « (laiton) » included (#1657).
  const startsWith = `${ilikeLiteral(normalizedQuery)}%`;
  const contains = `%${startsWith}`;

  // The family of an article is its supply type: its name is read with the article, and searched below.
  const productFields =
    "id, designation, reference, product_type, material, grade, dimensions, standard, unit, unit_price_cents, updated_at, reference_transport_mode, catalogue_status, reference_quantity, reference_price_validation_id";
  const productColumns = `${productFields}, supply_types(id, name)`;
  const suggestedStatuses: Array<"draft" | "validated"> = includeDrafts
    ? ["validated", "draft"]
    : ["validated"];
  // The exports search the same columns, limits and offers in memory (catalogue-title-search.ts): change both together.
  const productContainsFilter = orIlike(["designation", "reference", "product_type", "material", "grade", "dimensions", "standard"], contains);
  const productPrefixFilter = orIlike(["designation", "reference"], startsWith);

  const [prefixProductResult, productResult, familyProductResult, supplierResult] = await Promise.all([
    supabase
      .from("products")
      .select(productColumns)
      .eq("tenant_id", tenantId)
      .eq("is_active", true)
      .in("catalogue_status", suggestedStatuses)
      .eq("supply_types.tenant_id", tenantId)
      .or(productPrefixFilter)
      .order("designation", { ascending: true })
      .limit(CATALOGUE_SEARCH_LIMITS.prefixProducts),
    supabase
      .from("products")
      .select(productColumns)
      .eq("tenant_id", tenantId)
      .eq("is_active", true)
      .in("catalogue_status", suggestedStatuses)
      .eq("supply_types.tenant_id", tenantId)
      .or(productContainsFilter)
      .order("designation", { ascending: true })
      .limit(CATALOGUE_SEARCH_LIMITS.products),
    // Articles whose family is named by the search (« raccord » finds the fittings whatever their wording).
    supabase
      .from("products")
      .select(`${productFields}, supply_types!inner(id, name)`)
      .eq("tenant_id", tenantId)
      .eq("is_active", true)
      .in("catalogue_status", suggestedStatuses)
      .eq("supply_types.tenant_id", tenantId)
      .ilike("supply_types.name", contains)
      .order("designation", { ascending: true })
      .limit(CATALOGUE_SEARCH_LIMITS.familyProducts),
    supabase
      .from("suppliers")
      .select("id, name")
      .eq("tenant_id", tenantId)
      .ilike("name", contains)
      .limit(CATALOGUE_SEARCH_LIMITS.suppliers),
  ]);

  const productError = prefixProductResult.error ?? productResult.error ?? familyProductResult.error;
  if (productError) {
    throw mapSupabaseError(
      productError,
      "Impossible de charger les produits catalogue."
    );
  }
  if (supplierResult.error) {
    throw mapSupabaseError(
      supplierResult.error,
      "Impossible de charger les fournisseurs catalogue."
    );
  }

  const matchingProducts = [
    ...(prefixProductResult.data ?? []),
    ...(productResult.data ?? []),
    ...(familyProductResult.data ?? []),
  ] as unknown as CatalogueProductSuggestionRecord[];
  const products = Array.from(
    new Map(matchingProducts.map((product) => [product.id, product])).values()
  );
  const suppliers = (supplierResult.data ?? []) as Array<{
    id: string;
    name: string;
  }>;

  const productIds = products.map((product) => product.id);
  const supplierIds = suppliers.map((supplier) => supplier.id);

  const filterClauses = [orIlike(["supplier_sku"], contains)];
  if (productIds.length > 0) {
    filterClauses.push(`product_id.in.(${productIds.join(",")})`);
  }
  if (supplierIds.length > 0) {
    filterClauses.push(`supplier_id.in.(${supplierIds.join(",")})`);
  }

  let supplierPricesQuery = supabase
    .from("supplier_pricebook")
    .select(
      "id, supplier_id, product_id, supplier_sku, unit, unit_price_cents, zero_price_kind, transport_mode, estimate_unit_code, estimate_units_per_purchase_unit, purchase_rounding, currency, updated_at, created_at, notes, is_active, supplier_catalog_items!supplier_pricebook_supplier_catalog_item_id_fkey!inner(supplier_sku, product_url, is_active), products!supplier_pricebook_product_id_fkey!inner(catalogue_status)"
    )
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    // TI-691: the offers of a supplier withdrawn from the article are not suggested; filtered before the cap too.
    .eq("supplier_catalog_items.is_active", true)
    // TI-690: an offer found by its supplier or its SKU can belong to an article the product search never
    // returned. Filtered here, before the cap, so the offers of draft articles cannot crowd out the others.
    .in("products.catalogue_status", suggestedStatuses)
    .order("updated_at", { ascending: false })
    .limit(CATALOGUE_SEARCH_LIMITS.offers);

  supplierPricesQuery = supplierPricesQuery.or(filterClauses.join(","));

  const { data: supplierPricesData, error: supplierPricesError } = await supplierPricesQuery;

  if (supplierPricesError) {
    throw mapSupabaseError(
      supplierPricesError,
      "Impossible de charger les suggestions de prix catalogue."
    );
  }

  // A7: an unmarked offer at 0 € never becomes a suggestion, a best price or a preselection.
  const supplierPrices = ((supplierPricesData ?? []) as unknown as SupplierPricebookRow[]).map(
    normalizeSupplierPricebookRow
  ).filter(isSupplierOfferPriceEligible);

  const preferredSupplierId =
    supplierPrices.length > 0
      ? await resolvePreferredSupplierIdForCandidates({
          supabase,
          tenantId,
          supplierPrices,
        })
      : null;
  const { candidates } = await hydrateSuggestedCatalogueCandidates({
    supabase, tenantId, supplierPrices, stalePriceDays, query: normalizedQuery, filterByRelevance: true,
  });

  const candidatesByProductId = new Map<string, typeof candidates>();
  candidates.forEach((candidate) => {
    const productCandidates = candidatesByProductId.get(candidate.product_id) ?? [];
    productCandidates.push(candidate);
    candidatesByProductId.set(candidate.product_id, productCandidates);
  });

  const supplierSuggestions = Array.from(candidatesByProductId.values()).map(
    (productCandidates) => {
      const candidate = productCandidates[0]!;
      return {
        ...candidate,
        supplier_offer_count: productCandidates.length,
        alternatives: buildSuggestedCatalogueAlternatives({
          productCandidates,
          preferredSupplierId,
        }),
      };
    }
  ) satisfies SuggestedCataloguePrice[];
  const suggestions = mergeCatalogueProductSuggestions({
    query: normalizedQuery,
    stalePriceDays,
    products,
    supplierSuggestions,
    withReferencePrices: options.withReferencePrices === true,
  });

  return {
    query: normalizedQuery,
    stale_price_days: stalePriceDays,
    suggestions,
  };
}

type ComparedVersion = Awaited<ReturnType<typeof getVersionAccessOrThrow>>["version"];

/** Every offer of each line's article, ranked for that line. */
async function compareLines({ supabase, tenantId, version, lines, stalePriceDays, findTitledProduct }: {
  supabase: Supabase; tenantId: string; version: ComparedVersion; lines: ComparedItem[]; stalePriceDays: number;
  findTitledProduct: FindTitledProduct;
}) {
  const engine = resolveEstimateEngineVersion(version);
  const estimateCurrency = version.currency?.trim() || "EUR";
  const { products, conditions } = await readComparisonProducts(supabase, tenantId, lines, stalePriceDays, findTitledProduct);
  return lines.map((item, index): EstimateSupplierComparison => {
    const product = products[index];
    const selectedSupplierPriceId = item.selected_supplier_price_id ?? null;
    const unit = estimateLineUnit(item, engine)?.trim() || null;
    const alternatives = buildEstimateSupplierComparisonAlternatives({
      product, selectedSupplierPriceId, conditions, line: { unit, currency: estimateCurrency, quantity: item.quantity },
    });
    const bestSupplierPriceId = alternatives.find(offer => offer.kind === "best_price")?.supplier_price_id ?? null;
    const selectedAlternative = findSelectedSupplierComparisonAlternative(alternatives, selectedSupplierPriceId);
    const riskFlags = computeEstimateSupplierComparisonRiskFlags({
      alternatives, selectedSupplierPriceId, bestSupplierPriceId, selectedAlternative,
    });
    return {
      item_id: item.id,
      quantity: item.quantity,
      unit,
      unit_price_ht_cents: item.unit_price_ht_cents,
      selected_supplier_price_id: selectedSupplierPriceId,
      best_supplier_price_id: bestSupplierPriceId,
      coverage_status: computeEstimateSupplierComparisonCoverageStatus({ alternatives, selectedAlternative, riskFlags,
        line: { currency: estimateCurrency, unit, quantity: item.quantity } }),
      risk_flags: riskFlags,
      selected_alternative: selectedAlternative,
      alternatives,
    };
  });
}

/** A line save during the catalogue and conditions reads must invalidate the quote. */
async function stampComparedVersion(supabase: Supabase, tenantId: string, version: ComparedVersion, comparisons: EstimateSupplierComparison[]) {
  const { data: revision, error } = await supabase.from("estimate_versions")
    .select("updated_at").eq("tenant_id", tenantId).eq("id", version.id).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de vérifier la version du chiffrage.");
  if (!revision) throw notFound("Version de chiffrage introuvable.");
  if (revision.updated_at !== version.updated_at) throw conflict("Le devis a changé. Relancez la comparaison.");
  for (const comparison of comparisons) comparison.versionUpdatedAt = revision.updated_at;
}

/**
 * The comparison of every line an export prints, however many: the lines and the catalogue are read once, and each title
 * finds its article in the catalogue already read. The other callers compare the few lines of a screen, one search each.
 */
export async function getEstimateSupplierComparisonsForExport(versionId: string, lineItemIds: readonly string[]) {
  if (!lineItemIds.length) return [];
  const context = await getAuthenticatedContext();
  const { supabase, tenantId } = context;
  const { version } = await getVersionAccessOrThrow(supabase, versionId, context);
  const [items, stalePriceDays] = await Promise.all([
    readAllRows(() => supabase.from("estimate_items").select(COMPARED_COLUMNS, { count: "exact" })
      .eq("tenant_id", tenantId).eq("version_id", versionId).eq("item_type", "line"), { concurrency: 4, pageSize: 1000 }),
    getStalePriceDaysForTenant(tenantId, { supabase }),
  ]);
  if (items.error) throw mapSupabaseError(items.error, "Impossible de charger les lignes.");
  const itemById = new Map((items.data as ComparedItem[]).map((item) => [item.id, item]));
  const lines = lineItemIds.map((id) => {
    const item = itemById.get(id);
    if (!item) throw conflict("Le devis a changé. Relancez l’export.");
    return item;
  });
  const findTitledProduct = lines.some((line) => !line.selected_supplier_price_id && !line.product_id)
    ? await loadCatalogueTitleSearch(supabase, tenantId) : () => null;
  const comparisons = await compareLines({ supabase, tenantId, version, lines, stalePriceDays, findTitledProduct });
  await stampComparedVersion(supabase, tenantId, version, comparisons);
  return comparisons;
}

export async function getEstimateSupplierComparisons(
  versionId: string,
  itemIds: string[] | null
) {
  const normalizedItemIds =
    itemIds === null
      ? null
      : Array.from(
          new Set(itemIds.map((itemId) => itemId.trim()).filter((itemId) => itemId.length > 0))
        );

  if (normalizedItemIds !== null) {
    if (normalizedItemIds.length === 0) {
      throw badRequest("item_ids ne peut pas être vide.");
    }
    if (normalizedItemIds.length > MAX_SUPPLIER_COMPARISON_ITEMS) {
      throw badRequest("item_ids ne peut pas contenir plus de 200 identifiants.");
    }
  }

  const context = await getAuthenticatedContext();
  const { supabase, tenantId } = context;
  const { version: accessedVersion } = await getVersionAccessOrThrow(
    supabase,
    versionId,
    context
  );

  // Devise du devis : un prix fournisseur libellé dans une autre devise ne doit
  // jamais être préselectionné automatiquement, son montant étant écrit tel quel
  // dans unit_price_ht_cents.
  const estimateCurrency = accessedVersion.currency?.trim() || "EUR";

  let itemsQuery = supabase
    .from("estimate_items")
    .select(COMPARED_COLUMNS)
    .eq("tenant_id", tenantId)
    .eq("version_id", versionId);

  if (normalizedItemIds === null) {
    itemsQuery = itemsQuery.eq("item_type", "line");
  } else {
    itemsQuery = itemsQuery.in("id", normalizedItemIds);
  }

  const { data: rows, error } = await itemsQuery;

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les lignes.");
  }

  const items = (rows ?? []) as ComparedItem[];
  const lineItems = items.filter((item) => item.item_type === "line");
  const itemById = new Map(lineItems.map((item) => [item.id, item]));
  const resolvedItemIds = normalizedItemIds ?? lineItems.map((item) => item.id);

  if (
    normalizedItemIds === null &&
    resolvedItemIds.length > MAX_SUPPLIER_COMPARISON_ITEMS
  ) {
    throw badRequest("all_items ne peut pas charger plus de 200 lignes.");
  }

  if (normalizedItemIds !== null) {
    normalizedItemIds.forEach((itemId) => {
      const item = itemById.get(itemId);
      if (!item) {
        throw badRequest("item_id doit correspondre a une ligne de devis.", {
          item_id: itemId,
        });
      }
    });
  }

  const stalePriceDays = await getStalePriceDaysForTenant(tenantId, { supabase });

  if (resolvedItemIds.length === 0) {
    return {
      stale_price_days: stalePriceDays,
      coverage_summary: summarizeEstimateSupplierComparisonCoverage([]),
      comparisons: [] as EstimateSupplierComparison[],
      bulk_preselection: buildEstimateSupplierPreselectionReview({
        comparisons: [],
        itemTitleById: new Map(),
        estimateCurrency,
      }),
    };
  }

  const comparisons = await compareLines({
    supabase, tenantId, lines: resolvedItemIds.map(id => itemById.get(id)!), stalePriceDays, version: accessedVersion,
    findTitledProduct: async (query) => (await suggestEstimateCataloguePrices(versionId, query))
      .suggestions.find(isSupplierBackedCatalogueSuggestion)?.product_id ?? null,
  });

  const itemTitleById = new Map(lineItems.map((item) => [item.id, item.title]));

  const result = {
    stale_price_days: stalePriceDays,
    coverage_summary: summarizeEstimateSupplierComparisonCoverage(comparisons),
    comparisons,
    bulk_preselection: buildEstimateSupplierPreselectionReview({
      comparisons,
      itemTitleById,
      estimateCurrency,
      siteCostItemIds: new Set(lineItems.filter((item) => readSiteCostSource(item.fo_price_origin)).map((item) => item.id)),
    }),
  };

  await stampComparedVersion(supabase, tenantId, accessedVersion, comparisons);
  return result;
}
