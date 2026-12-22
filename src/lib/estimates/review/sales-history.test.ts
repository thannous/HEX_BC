import { describe, expect, it } from "vitest";
import { siteFoPriceOrigin } from "../fo-price-origin";
import { resizeOuvrage } from "../ouvrage-quantity";
import type { Item } from "./lines";
import { frozenSale, historicalVersions, saleComparison, saleSubjects, type SaleReference } from "./sales-history";

const line = (patch: Partial<Item> = {}): Item => ({
  id: "article", item_type: "line", title: "Vanne DN 50", description: "PN 16", product_id: "vanne",
  unit_code: "u", line_nature: "supply_only", pricing_status: "priced", quantity: 2, parent_id: null,
  pu_ht_cents: 2040, snapshot_pu_ht_cents: 2040, snapshot_gross_ht_cents: 4080, ...patch,
} as Item);
const root = (quantity: number, assembly = "kit") => ({
  id: "ouvrage", title: "Arrivée", item_type: "section", parent_id: null, source_metadata: {
    kit_metier: true, assembly_id: assembly, ouvrage_unit: "u", ouvrage_quantity: quantity,
  },
} as unknown as Item);
const kit = (q = 1, assembly = "kit") => [root(q, assembly), line({ parent_id: "ouvrage", quantity: q * 2,
  snapshot_gross_ht_cents: q * 4080 })];
const identity = (items: Item[]) => saleSubjects(items)[0]?.key;
describe("Comparatif strict des prix de vente", () => {
  it("ne remplace jamais l’identité de l’article par son libellé ou son diamètre", () => {
    const key = identity([line()]);
    expect(key).toBeTruthy();
    for (const change of [
      { product_id: "autre" }, { product_id: null }, { unit_code: "m" }, { line_nature: "supply_and_labor" },
      { description: "PN 10" }, { title: "Vanne DN 40" }, { h_mo_majoration: 1.2 },
      { k_mo: 1.1 }, { k_mo_atelier: 1.2 }, { k_mo_chantier: 1.1 },
      { fo_price_origin: siteFoPriceOrigin({ supplier: "Fictif", offerDate: "2026-12-01", transportIncluded: true }) },
    ] as Partial<Item>[]) expect(frozenSale([line(change)], key)).toBeNull();
    expect(frozenSale([line()], key, new Set(["article"]))).toBeNull();
    expect(frozenSale(kit(), key)).toBeNull();
  });
  it("rejette les snapshots incomplets ou incohérents, préserve le PU figé et regroupe les occurrences d’une affaire", () => {
    const key = identity([line()]);
    for (const change of [{ snapshot_pu_ht_cents: null }, { pu_ht_cents: 8 }, { snapshot_gross_ht_cents: 4079 }])
      expect(frozenSale([line(change)], key)).toBeNull();
    expect(frozenSale([line({ line_total_ht_cents: 3500 }), line({ id: "autre", quantity: 1,
      pu_ht_cents: 2100, snapshot_pu_ht_cents: 2100, snapshot_gross_ht_cents: 2100 })], key))
      .toMatchObject({ cents: 2060, quantity: 3, occurrences: 2 });
  });
  it("accepte le même kit à une autre quantité prouvée et écarte les compositions différentes ou indémontrables", () => {
    const key = identity(kit());
    expect(key).toBeTruthy();
    expect(frozenSale(kit(4), key)).toMatchObject({ quantity: 4, cents: 4080 });
    expect(frozenSale(kit(1, "autre"), key)).toBeNull();
    expect(frozenSale([root(4), kit()[1]], key)).toBeNull();
    expect(frozenSale([...kit(), line({ id: "extra", parent_id: "ouvrage" })], key)).toBeNull();
    expect(frozenSale(kit(), key, new Set(["article"]))).toBeNull();
    expect(saleSubjects([{ ...root(1), source_metadata: { kit_metier: true, assembly_id: "kit" } }, kit()[1]])).toEqual([]);
  });
  it("reconnaît l’ordre différent de composants identiques sans assimiler les sous-kits modifiés", () => {
    const sub = { ...root(1, "sous-kit"), id: "sous-kit", parent_id: "ouvrage" };
    const member = line({ parent_id: sub.id, id: "second", product_id: "autre" });
    const a = [...kit(), sub, member];
    const key = identity(a);
    expect(key).toBeTruthy();
    expect(frozenSale(a.slice().reverse(), key)).toMatchObject({ cents: 8160 });
    expect(frozenSale([...kit(), sub, { ...member, parent_id: "ouvrage" }], key)).toBeNull();
    expect(frozenSale([...kit(), sub, { ...member, product_id: "similaire" }], key)).toBeNull();
    expect(frozenSale(a, key, new Set([sub.id]))).toBeNull();
  });
  it("conserve la base exacte même lorsque deux compositions ont le même arrondi", () => {
    const changed = (quantity: number) =>
      resizeOuvrage([root(1), line({ quantity, parent_id: "ouvrage" })], "ouvrage", 0.1, true);
    const a = changed(0.333), b = changed(0.334);
    expect(a[1].quantity).toBe(b[1].quantity);
    expect(identity(a)).toBeTruthy();
    expect(identity(a)).not.toBe(identity(b));
  });
  it("ne mélange ni autres révisions ni tests, ni affaires envoyées et acceptées", () => {
    const source = (project_id: string, version_number: number, status = "accepted") =>
      ({ id: project_id + version_number, project_id, status, version_number, project_name: project_id, title: "" });
    const versions = [source("Courante", 1), source("[TEST] École", 5), source("École", 1),
      source("École", 2), source("École", 3, "sent"), source("Gymnase", 1, "sent"), source("Bureau", 1, "draft")];
    expect(historicalVersions(versions, "Courante", "accepted")).toEqual([versions[3]]);
    expect(historicalVersions(versions, "Courante", "sent")).toEqual([versions[5]]);
  });
  it("laisse la comparaison vide sans référence et signale un prix actuel manquant", () => {
    const prices = [102000, 98000, 100000].map(cents => ({ cents } as SaleReference));
    expect(saleComparison([], 104000)).toBeNull();
    expect(saleComparison(prices, 104000)).toEqual({ median: 100000, delta: 4000, percent: 4 });
    expect(saleComparison(prices, null)).toEqual({ median: 100000, delta: null, percent: null });
  });
});
