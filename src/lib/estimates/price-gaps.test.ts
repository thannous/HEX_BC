import { describe, expect, it } from "vitest";
import { comparePrices, findPriceGaps, priceComparisonShortfalls, priceGapFingerprint, priceGapSnapshot, type PriceGapItem } from "./price-gaps";

function line(id: string, patch: Partial<PriceGapItem> = {}): PriceGapItem {
  return { id, version_id: "devis", item_type: "line", title: "Tube PVC DN 40", unit_code: "ml",
    parent_id: null, line_nature: "supply_only", product_id: null, quantity: 3, pricing_status: "priced",
    unit_price_ht_cents: 1500, pu_ht_cents: 1800, ...patch } as PriceGapItem;
}
const groups = (items: PriceGapItem[]) => findPriceGaps(items, "devis", true);

describe("écarts de prix unitaires de vente", () => {
  it("retrouve toutes les occurrences du même article au centime, y compris les prix répétés", () => {
    const input = Array.from({ length: 7 }, (_, i) => line(String(i), { title: i % 2 ? "Tube PVC DN40" : "Tube PVC DN 40",
      pu_ht_cents: i === 6 ? 1801 : 1800, quantity: i + 1 }));
    expect(groups(input).map(({ occurrences }) => occurrences.map(({ id, cents }) => [id, cents])))
      .toEqual([input.map((item) => [item.id, item.pu_ht_cents])]);
  });

  it.each([["DN", { title: "Tube PVC DN50" }], ["matière", { title: "Tube cuivre DN40" }],
    ["unité", { unit_code: "u" }], ["unité manquante", { unit_code: null }],
    ["prestation", { line_nature: "pose_only" }], ["précision", { description: "pose en gaine" }],
    ["article catalogue", { product_id: "autre" }], ["inclus", { pricing_status: "included" }],
    ["prix manquant", { unit_price_ht_cents: 0 }], ["autre version", { version_id: "autre" }],
    ["même PU", { pu_ht_cents: 1800, unit_price_ht_cents: 990 }]] as const)(
    "écarte un poste distinct ou non évaluable (%s)", (_, patch) => {
      expect(groups([line("a"), line("b", { pu_ht_cents: 2400, ...patch })])).toEqual([]);
    });

  it.each([
    ["Clapet réducteur entrée DN 25 sortie DN 40", "Clapet réducteur entrée DN 40 sortie DN 25"],
    ["Remplacement tube cuivre par acier DN 40", "Remplacement tube acier par cuivre DN 40"],
  ])("respecte le sens de la prestation %s", (title, opposite) => {
    expect(groups([line("a", { title }), line("b", { title: opposite, pu_ht_cents: 2400 })])).toEqual([]);
  });

  it.each([
    ["Réducteur DN 25 × DN 40", "Réducteur DN25x40"],
    ["Tube PVC DN 40, PN 16", "Tube PVC DN40 PN16"],
  ])("accepte les graphies équivalentes de %s", (title, alias) => {
    expect(groups([line("a", { title }), line("b", { title: alias, pu_ht_cents: 2400 })])).toHaveLength(1);
  });

  it("laisse les diamètres non renseignés et les désignations réduites à une cote à vérifier", () => {
    for (const title of ["Tube PVC", "DN 40"]) {
      expect(groups([line("a", { title }), line("b", { title, pu_ht_cents: 2400 })])).toEqual([]);
    }
  });

  it("lit l’unité historique des devis moteur 1 et l’unité codée des devis moteur 3", () => {
    const items = [line("a", { unit_code: null, description: "ml" }), line("b", { unit_code: null, description: "m.l.", pu_ht_cents: 2400 })];
    expect(findPriceGaps(items, "devis", false).map(({ unit }) => unit)).toEqual(["ml"]);
    expect(groups(items)).toEqual([]);
  });

  it("conserve le motif après tri ou changement de quantité, le redemande après changement de PU ou de lot", async () => {
    const root = line("lot", { item_type: "section", title: "RDC" });
    const first = line("a", { parent_id: "lot" });
    const upper = line("b", { pu_ht_cents: 2400 });
    const hash = (items: PriceGapItem[]) => priceGapFingerprint(priceGapSnapshot(groups([root, ...items])[0], "EUR"));
    const initial = await hash([first, upper]);
    expect(await hash([upper, { ...first, quantity: 10 }])).toBe(initial);
    expect(await hash([first, { ...upper, pu_ht_cents: 2410 }])).not.toBe(initial);
    expect(await hash([first, { ...upper, parent_id: "lot" }])).not.toBe(initial);
  });
});

// TI-855: « no gap » is only a result when prices were compared.
describe("ce que le contrôle des écarts a rapproché", () => {
  const compare = (items: PriceGapItem[]) => {
    const { gaps, ...counts } = comparePrices(items, "devis", true);
    return { ...counts, gaps: gaps.length };
  };
  const none = { supplyCost: 0, salePrice: 0, unit: 0 };

  it("ne rapproche rien sur un devis à une seule ligne", () => {
    expect(compare([line("a")])).toEqual({ comparisons: 0, comparedLines: 0, pricedLines: 1, insufficient: none, gaps: 0 });
  });

  it("compte les rapprochements réalisés, leurs postes et leurs écarts", () => {
    const items = [line("a"), line("b", { pu_ht_cents: 2400 }),
      line("c", { title: "Collier DN 40", unit_code: "u" }), line("d", { title: "Collier DN 40", unit_code: "u" }),
      line("e", { title: "Tube PVC DN 50" }), line("f", { title: "Lavabo céramique", unit_code: "u" }),
      line("g", { pricing_status: "included" }), line("lot", { item_type: "section" })];
    expect(compare(items)).toEqual({ comparisons: 2, comparedLines: 4, pricedLines: 6, insufficient: none, gaps: 1 });
    expect(priceComparisonShortfalls(comparePrices(items, "devis", true))).toEqual([]);
  });

  it("signale les postes d’un DN laissés de côté faute de données, le coût de fourniture d’abord", () => {
    const items = [line("a"), line("b"),
      line("c", { unit_price_ht_cents: 0, pu_ht_cents: 0 }), line("d", { unit_price_ht_cents: 0 }),
      line("e", { pu_ht_cents: null }), line("f", { unit_code: null }),
      line("g", { title: "Lavabo céramique", unit_price_ht_cents: 0 })];
    const comparison = comparePrices(items, "devis", true);
    expect(comparison).toMatchObject({ comparisons: 1, comparedLines: 2, pricedLines: 7,
      insufficient: { supplyCost: 2, salePrice: 1, unit: 1 }, gaps: [] });
    expect(priceComparisonShortfalls(comparison).map(({ label }) => label))
      .toEqual(["2 sans coût de fourniture", "1 sans prix de vente", "1 sans unité"]);
  });
});
