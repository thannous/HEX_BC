import { describe, expect, it } from "vitest";
import { findPriceGaps, priceGapFingerprint, priceGapSnapshot, type PriceGapItem } from "./price-gaps";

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
