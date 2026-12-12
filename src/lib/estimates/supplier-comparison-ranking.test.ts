import { describe, expect, it, vi } from "vitest";
import { compareOffersForLine } from "@/components/estimates/supplier-comparison-amounts";
import { parseSupplierComparisonResult } from "@/components/estimates/editor/supplier-comparison-client";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  ELBOW, KEPT_PRICE, LINE, TENANT, VERSION, WITHDRAWN_PRICE, supplierComparisonDatabase,
} from "@/test/fixtures/supplier-comparison";
import { getEstimateSupplierComparisons } from "./supplier-comparison-server";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("@/lib/feature-flags", () => ({
  getFeatureFlagValueForTenant: vi.fn().mockResolvedValue(null),
  getStalePriceDaysForTenant: vi.fn().mockResolvedValue(90),
}));

const thirdPrice = "c0000000-0000-4000-8000-000000000003";
const thirdSupplier = "40000000-0000-4000-8000-000000000003";
const otherLine = "d0000000-0000-4000-8000-000000000002";
const line = { currency: "EUR", unit: "u", isV3: true, quantity: 2 };
const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

function seed(beforeRead?: Parameters<typeof supplierComparisonDatabase>[1]) {
  const { tables, supabase } = supplierComparisonDatabase(false, beforeRead);
  Object.assign(tables.estimate_versions[0], { calc_engine_version: 3 });
  Object.assign(tables.estimate_items[0], { selected_supplier_price_id: null, quantity: 2, unit_code: "u" });
  tables.suppliers.push({ id: thirdSupplier, tenant_id: TENANT, name: "Fournisseur C", is_active: true });
  const [a, b] = tables.supplier_pricebook;
  Object.assign(a, { unit_price_cents: 4200, transport_mode: "excluded" });
  Object.assign(b, { unit_price_cents: 4700 });
  tables.supplier_pricebook.push({ ...b, id: thirdPrice, supplier_id: thirdSupplier, unit: "barre", unit_price_cents: 2100 });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
  return tables;
}

describe("Classement du comparateur par ligne, avant réduction de la liste", () => {
  it.each(orders)("garde 42 €/u et explique le rejet à 21 €/barre, chronologie %d %d %d", async (...dates) => {
    for (const order of orders) {
      const tables = seed();
      const prices = tables.supplier_pricebook;
      dates.forEach((index, i) => { prices[index].updated_at = new Date(Date.UTC(2026, 10, 1 + i)).toISOString(); });
      tables.supplier_pricebook = order.map(index => prices[index]);
      const data = await getEstimateSupplierComparisons(VERSION, [LINE]);
      expect(data.comparisons[0].best_supplier_price_id).toBe(KEPT_PRICE);
      expect(data.bulk_preselection.proposals).toEqual([]);
      const view = parseSupplierComparisonResult({ data }, LINE);
      const { offers, cheapest } = compareOffersForLine(view.alternatives, line);
      expect(cheapest?.offer).toMatchObject({ supplier_price_id: KEPT_PRICE, transport_mode: "excluded" });
      expect(cheapest?.totalCents).toBe(8400);
      expect(offers.find(({ offer }) => offer.supplier_price_id === thirdPrice)?.ineligibility).toBe("Unité différente du devis");
      expect(offers).toHaveLength(3);
    }
  });

  it.each([
    { currency: "USD" }, { min_quantity: 3 }, { valid_from: "2999-01-01" }, { valid_to: "2001-01-01" },
    { estimate_unit_code: "u", estimate_units_per_purchase_unit: 3, purchase_rounding: "exact", unit: "barre" },
  ])("exclut les prix incompatibles, y compris si déjà retenus, %j", async (restriction) => {
    const tables = seed();
    Object.assign(tables.supplier_pricebook[0], restriction);
    tables.estimate_items[0].selected_supplier_price_id = KEPT_PRICE;
    const { comparisons: [comparison] } = await getEstimateSupplierComparisons(VERSION, [LINE]);
    expect(comparison.best_supplier_price_id).toBe(WITHDRAWN_PRICE);
    expect(comparison.selected_alternative?.supplier_price_id).toBe(KEPT_PRICE);
    expect(comparison.risk_flags).toContain("selected_not_best_price");
  });

  it("traite séparément deux lignes homonymes, l'arrondi d'achat et le prix par barre", async () => {
    const tables = seed();
    Object.assign(tables.supplier_pricebook[2], {
      estimate_unit_code: "u", estimate_units_per_purchase_unit: 3, purchase_rounding: "ceil", min_quantity: 2,
    });
    tables.estimate_items.push({ ...tables.estimate_items[0], id: otherLine, quantity: 4 });
    const read = () => getEstimateSupplierComparisons(VERSION, [LINE, otherLine]);
    const { comparisons } = await read();
    expect(comparisons.map(c => c.best_supplier_price_id)).toEqual([KEPT_PRICE, thirdPrice]);
    tables.estimate_items[1].unit_code = "barre";
    Object.assign(tables.supplier_pricebook[0], { unit: "barre", unit_price_cents: 1500 });
    expect((await read()).comparisons[1].best_supplier_price_id).toBe(KEPT_PRICE);
  });

  it("ne nomme aucun meilleur prix si aucune offre ne s'applique", async () => {
    const tables = seed();
    tables.estimate_items[0].unit_code = "m2";
    const { comparisons: [comparison] } = await getEstimateSupplierComparisons(VERSION, [LINE]);
    expect(comparison.best_supplier_price_id).toBeNull();
    expect(comparison.alternatives.some(offer => offer.kind === "best_price")).toBe(false);
  });

  it("départage deux prix égaux de même date de façon déterministe", async () => {
    const tables = seed();
    tables.supplier_pricebook[1].unit_price_cents = 4200;
    for (const order of orders) {
      const prices = tables.supplier_pricebook;
      tables.supplier_pricebook = order.map(i => prices[i]);
      const { comparisons } = await getEstimateSupplierComparisons(VERSION, [LINE]);
      expect(comparisons[0].best_supplier_price_id).toBe(KEPT_PRICE);
    }
  });

  it("compare les autres fournisseurs du même article trouvé uniquement par la référence d’un fournisseur", async () => {
    const tables = seed();
    tables.estimate_items[0].title = "SKU-900";
    const { comparisons: [comparison] } = await getEstimateSupplierComparisons(VERSION, [LINE]);
    expect(comparison.best_supplier_price_id).toBe(KEPT_PRICE);
    expect(comparison.alternatives).toHaveLength(3);
  });

  it("relit la deuxième page de l’article lié, même renommé, et borne seulement la réponse", async () => {
    const tables = seed();
    Object.assign(tables.estimate_items[0], { title: "X", product_id: ELBOW });
    const first = tables.supplier_pricebook[0];
    for (let n = 0; n < 501; n++) {
      const suffix = n.toString().padStart(12, "0");
      const supplier = "51000000-0000-4000-8000-" + suffix;
      tables.suppliers.push({ id: supplier, tenant_id: TENANT, name: "Essai " + n, is_active: true });
      tables.supplier_pricebook.push({ ...first, id: "e0000000-0000-4000-8000-" + suffix,
        supplier_id: supplier, unit_price_cents: n === 500 ? 3000 : 4900,
        updated_at: n === 500 ? "2026-11-01T10:00:00Z" : "2026-11-02T10:00:00Z" });
    }
    const { comparisons: [comparison] } = await getEstimateSupplierComparisons(VERSION, [LINE]);
    expect(comparison.best_supplier_price_id).toBe(tables.supplier_pricebook.at(-1)?.id);
    expect(comparison.alternatives[0].supplier_name).toBe("Essai 500");
    expect(comparison.alternatives).toHaveLength(8);
  });

  it("réserve le zéro non marqué à sa ligne et distingue ce refus de l’archivage", async () => {
    const tables = seed();
    Object.assign(tables.supplier_pricebook[0], { unit_price_cents: 0, zero_price_kind: null });
    Object.assign(tables.estimate_items[0], { selected_supplier_price_id: KEPT_PRICE });
    tables.estimate_items.push({ ...tables.estimate_items[0], id: otherLine, selected_supplier_price_id: null, product_id: ELBOW });
    const read = () => getEstimateSupplierComparisons(VERSION, [LINE, otherLine]);
    const data = await read();
    const [linked, other] = data.comparisons;
    expect(linked).toMatchObject({ best_supplier_price_id: WITHDRAWN_PRICE, coverage_status: "ambiguous" });
    expect(linked.risk_flags).toContain("selected_not_best_price");
    expect(other.alternatives.some(offer => offer.supplier_price_id === KEPT_PRICE)).toBe(false);
    const reason = (result: typeof data) => compareOffersForLine(parseSupplierComparisonResult({ data: result }, LINE).alternatives, line)
      .offers.find(({ offer }) => offer.supplier_price_id === KEPT_PRICE)?.ineligibility;
    expect(reason(data)).toBe("Offre à 0 € non marquée");
    expect(linked.selected_alternative?.is_active).toBe(true);
    tables.suppliers[0].is_active = false;
    expect(reason(await read())).toBe("Offre archivée");
  });

  it.each(["included", "free"])("conserve l’offre à zéro explicitement marquée %s", async (kind) => {
    const tables = seed();
    Object.assign(tables.supplier_pricebook[0], { unit_price_cents: 0, zero_price_kind: kind });
    const data = await getEstimateSupplierComparisons(VERSION, [LINE]);
    const { cheapest } = compareOffersForLine(parseSupplierComparisonResult({ data }, LINE).alternatives, line);
    expect(data.comparisons[0].best_supplier_price_id).toBe(KEPT_PRICE);
    expect(cheapest?.offer.supplier_price_id).toBe(KEPT_PRICE);
    expect(cheapest?.totalCents).toBe(0);
  });

  it("n’utilise pas un article archivé et isole les sélections historiques par ligne", async () => {
    const tables = seed();
    Object.assign(tables.estimate_items[0], { selected_supplier_price_id: KEPT_PRICE });
    tables.estimate_items.push({ ...tables.estimate_items[0], id: otherLine, selected_supplier_price_id: null, product_id: ELBOW });
    for (const price of tables.supplier_pricebook) price.products = { catalogue_status: "validated", is_active: false };
    const { comparisons } = await getEstimateSupplierComparisons(VERSION, [LINE, otherLine]);
    expect(comparisons[0].best_supplier_price_id).toBeNull();
    expect(comparisons[0].selected_alternative?.is_active).toBe(false);
    expect(comparisons[0].coverage_status).toBe("ambiguous");
    expect(comparisons[1].alternatives).toEqual([]);
  });

  it("un fournisseur archivé entre la simulation et la confirmation ne peut plus gagner", async () => {
    const tables = seed();
    const compare = async () => (await getEstimateSupplierComparisons(VERSION, [LINE])).comparisons[0];
    expect((await compare()).best_supplier_price_id).toBe(KEPT_PRICE);
    tables.suppliers[0].is_active = false;
    const updated = await compare();
    expect(updated.best_supplier_price_id).toBe(WITHDRAWN_PRICE);
    expect(updated.alternatives.some(offer => offer.supplier_price_id === KEPT_PRICE)).toBe(false);
    tables.estimate_items[0].selected_supplier_price_id = KEPT_PRICE;
    expect(await compare()).toMatchObject({ best_supplier_price_id: WITHDRAWN_PRICE, coverage_status: "ambiguous",
      selected_alternative: { supplier_price_id: KEPT_PRICE, is_active: false } });
  });

  it("écarte toute comparaison si le tarif change pendant la lecture des conditions", async () => {
    seed((query, tables) => {
      if (query.table === "supplier_pricebook" && query.columns?.includes("min_quantity")) {
        Object.assign(tables.supplier_pricebook[0], { unit_price_cents: 4800, updated_at: "2026-12-01T10:00:00Z" });
      }
    });
    await expect(getEstimateSupplierComparisons(VERSION, [LINE])).rejects.toMatchObject({ status: 409 });
  });

  it("invalide la lecture si le devis change pendant la comparaison", async () => {
    const tables = seed(read => {
      if (read.table === "estimate_versions" && read.columns === "updated_at") {
        tables.estimate_versions[0].updated_at = "2026-12-01T10:00:00Z";
      }
    });
    await expect(getEstimateSupplierComparisons(VERSION, [LINE])).rejects.toMatchObject({ status: 409 });
  });
});
