import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

vi.mock("@/lib/feature-flags", () => ({
  getFeatureFlagValueForTenant: vi.fn().mockResolvedValue(null),
  getStalePriceDaysForTenant: vi.fn().mockResolvedValue(90),
}));

import {
  getEstimateSupplierComparisons, getEstimateSupplierComparisonsForExport, suggestEstimateCataloguePrices,
} from "@/lib/estimates/supplier-comparison-server";
import { parseSupplierComparisonResult } from "@/components/estimates/editor/supplier-comparison-client";
import { quoteSupplierComparison } from "@/components/estimates/editor/quote-supplier-comparison";
import {
  supplierComparisonDatabase, savedLine, revision, TENANT, ELBOW, ELBOW_FAMILY, ELBOW_REFERENCE_ONLY, KEPT_PRICE, LINE, VERSION, WITHDRAWN_PRICE,
} from "@/test/fixtures/supplier-comparison";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Failure modes (TI-691, Codex review of #274). Withdrawing a supplier from an article (supplier_catalog_items.is_active
 * false) keeps its price rows, which stay active: the screen says they are no longer proposed.
 *  1. The catalogue suggestion of an estimate line still offers the withdrawn supplier's price (here, the cheapest).
 *  2. The alternatives of a line whose selected offer is that withdrawn price rank it as the best price.
 *  3. Once the supplier is restored to the article (item active again), its price is not suggested again.
 *  4. Counterexample: an article without any supplier item (no offer at all) is no longer suggested by its reference
 *     price, or an offer whose item is active disappears.
 * The fake applies equality filters, embedded ones included; it does not run text searches (every row matches).
 */

function seed(withdrawn: boolean) {
  vi.mocked(createSupabaseServerClient).mockResolvedValue(supplierComparisonDatabase(withdrawn).supabase as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("suggested prices of a supplier withdrawn from the article", () => {
  it("are not suggested, while the other supplier's price and an article without supplier items still are", async () => {
    seed(true);
    const result = await suggestEstimateCataloguePrices(VERSION, "coude");
    expect(JSON.stringify(result)).not.toContain(WITHDRAWN_PRICE);
    const elbow = result.suggestions.find((suggestion) => suggestion.product_id === ELBOW);
    expect(elbow).toMatchObject({ supplier_price_id: KEPT_PRICE, supplier_offer_count: 1 });
    expect(result.suggestions.find((suggestion) => suggestion.product_id === ELBOW_REFERENCE_ONLY)).toMatchObject({
      supplier_price_id: null, price_source: "reference",
    });
  });

  it("are suggested again once the supplier is restored to the article", async () => {
    seed(false);
    const result = await suggestEstimateCataloguePrices(VERSION, "coude");
    const elbow = result.suggestions.find((suggestion) => suggestion.product_id === ELBOW);
    expect(elbow).toMatchObject({ supplier_offer_count: 2 });
    expect(JSON.stringify(elbow)).toContain(WITHDRAWN_PRICE);
    expect(result.suggestions.find((suggestion) => suggestion.product_id === ELBOW_REFERENCE_ONLY)).toMatchObject({
      price_source: "reference",
    });
  });

  it("come with the family of the article, which the line takes with the offer", async () => {
    seed(false);
    const { comparisons } = await getEstimateSupplierComparisons(VERSION, [LINE]);
    expect(comparisons[0]?.alternatives.map((alternative) => alternative.article_supply_type_id)).toEqual([ELBOW_FAMILY, ELBOW_FAMILY]);
  });

  it("never rank as the best price beside a line that had selected one of them, which stays its selection", async () => {
    seed(true);
    const { comparisons } = await getEstimateSupplierComparisons(VERSION, [LINE]);
    expect(comparisons[0]).toMatchObject({ selected_supplier_price_id: WITHDRAWN_PRICE, best_supplier_price_id: KEPT_PRICE });
    expect(comparisons[0]?.alternatives
      .filter((alternative) => alternative.supplier_price_id === WITHDRAWN_PRICE)
      .every((alternative) => alternative.is_selected)).toBe(true);
  });

  it("keeps the withdrawn offer in history and saves only 20 € with the active offer", async () => {
    const reads: { table: string; columns?: string; equalities: Record<string, unknown> }[] = [];
    const fake = supplierComparisonDatabase(true, query => reads.push(query));
    vi.mocked(createSupabaseServerClient).mockResolvedValue(fake.supabase as never);
    const data = await getEstimateSupplierComparisons(VERSION, [LINE]);
    expect(reads.find(read => read.table === "estimate_items")?.columns?.split(", ")).toContain("unit_price_ht_cents");
    expect(reads.at(-2)).toMatchObject({ table: "supplier_pricebook",
      columns: expect.stringContaining("supplier_catalog_items!supplier_pricebook_supplier_catalog_item_id_fkey(is_active)") });
    expect(reads.filter(read => read.table === "estimate_versions" && read.columns === "updated_at")).toHaveLength(1);
    expect(reads.at(-1)).toEqual({ table: "estimate_versions", columns: "updated_at", equalities: { tenant_id: TENANT, id: VERSION } });
    const comparison = parseSupplierComparisonResult({ data }, LINE);
    expect(comparison).toMatchObject({ quantity: 4, unit_price_ht_cents: 2000, versionUpdatedAt: revision });
    const answer = quoteSupplierComparison(savedLine, comparison, savedLine.description, "EUR", false);
    expect(answer).toMatchObject({ offre_retenue: { fournisseur: "Fournisseur Retiré" },
      moins_chere: { fournisseur: "Fournisseur Gardé" }, economie_ht: "20,00\u00a0€",
      lignes: [
        { fournisseur: "Fournisseur Gardé", total_ht: "60,00\u00a0€" },
        { fournisseur: "Fournisseur Retiré", applicable: false, motif: "Fournisseur retiré de l’article", total_ht: null },
      ] });
    // An applicable offer says nothing more: only an offer that may not be retained carries « applicable: false ».
    expect("lignes" in answer && answer.lignes[0]).not.toHaveProperty("applicable");
  });

  it.each([
    { engine: 3, code: null, description: "barre", offerUnit: "u", unit: null, propose: true },
    { engine: 3, code: "ml", description: "barre", offerUnit: "barre", unit: "ml", propose: false },
    { engine: 1, code: null, description: "Barre", offerUnit: "barre", unit: "Barre", propose: true },
    { engine: 1, code: null, description: " ", offerUnit: "barre", unit: null, propose: true },
  ])("compare et présélectionne en moteur $engine avec code $code et description « $description »", async ({
    engine, code, description, offerUnit, unit, propose,
  }) => {
    const fake = supplierComparisonDatabase(true);
    Object.assign(fake.tables.estimate_versions[0], { calc_engine_version: engine });
    Object.assign(fake.tables.estimate_items[0], { description, unit_code: code, selected_supplier_price_id: null });
    for (const price of fake.tables.supplier_pricebook) {
      Object.assign(price, { unit: offerUnit, updated_at: new Date().toISOString() });
    }
    vi.mocked(createSupabaseServerClient).mockResolvedValue(fake.supabase as never);
    const result = await getEstimateSupplierComparisons(VERSION, [LINE]);
    expect(result.comparisons[0].unit).toBe(unit);
    expect(result.bulk_preselection.proposals).toMatchObject(propose
      ? [{ item_id: LINE, item_unit: unit, patch: { selected_supplier_price_id: KEPT_PRICE, unit_price_ht_cents: 1500 } }]
      : []);
  });

  it("counterexample: rank as the best price again once the supplier is restored", async () => {
    seed(false);
    const { comparisons } = await getEstimateSupplierComparisons(VERSION, [LINE]);
    expect(comparisons[0]).toMatchObject({ selected_supplier_price_id: WITHDRAWN_PRICE, best_supplier_price_id: WITHDRAWN_PRICE });
  });
});

describe("the comparison an export prints", () => {
  const TITLED_LINE = "d0000000-0000-4000-8000-000000000002";
  const LINKED_LINE = "d0000000-0000-4000-8000-000000000003";
  function exportDatabase(beforeRead?: Parameters<typeof supplierComparisonDatabase>[1]) {
    const fake = supplierComparisonDatabase(true, beforeRead);
    // This line retains nothing: its title alone names the article, in the catalogue read once for the whole export.
    fake.tables.estimate_items.push({ ...savedLine, id: TITLED_LINE, selected_supplier_price_id: null, title: "coude 90° inox  DN 50" });
    // This one names its article itself, under a title no article has.
    fake.tables.estimate_items.push({ ...savedLine, id: LINKED_LINE, selected_supplier_price_id: null, product_id: ELBOW, title: "Pièce hors catalogue" });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(fake.supabase as never);
    return fake;
  }

  it("is the one of the screen, line by line and in the order asked", async () => {
    exportDatabase();
    const ids = [TITLED_LINE, LINKED_LINE, LINE];
    const { comparisons } = await getEstimateSupplierComparisons(VERSION, ids);
    expect(await getEstimateSupplierComparisonsForExport(VERSION, ids)).toEqual(comparisons);
    expect(comparisons.map((comparison) => [comparison.item_id, comparison.best_supplier_price_id]))
      .toEqual([[TITLED_LINE, KEPT_PRICE], [LINKED_LINE, KEPT_PRICE], [LINE, KEPT_PRICE]]);
  });

  it("reads nothing without a line, and the catalogue only for a line that names no article", async () => {
    const { rpcCalls, reads } = exportDatabase();
    expect(await getEstimateSupplierComparisonsForExport(VERSION, [])).toEqual([]);
    expect(reads).toEqual([]);
    await getEstimateSupplierComparisonsForExport(VERSION, [LINE, LINKED_LINE]);
    expect(rpcCalls).toEqual([]);
    await getEstimateSupplierComparisonsForExport(VERSION, [LINE, TITLED_LINE]);
    expect(rpcCalls).toEqual(["read_catalogue_titles"]);
  });

  it("refuses an estimate that changed while it was read", async () => {
    const fake = exportDatabase((query) => {
      if (query.table === "supplier_pricebook") fake.tables.estimate_versions[0].updated_at = "2026-11-10T09:00:00Z";
    });
    await expect(getEstimateSupplierComparisonsForExport(VERSION, [LINE])).rejects.toMatchObject({ status: 409 });
    exportDatabase();
    await expect(getEstimateSupplierComparisonsForExport(VERSION, [LINE, ELBOW])).rejects.toMatchObject({ status: 409 });
  });
});
