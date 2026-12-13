import { describe, expect, it } from "vitest";
import { reviewPrices } from "./before-send-prices";
import { moneyFor, type Item, type Line } from "./lines";

const make = (dn: number, pu: number, patch: Partial<Item> = {}) => ({
  id: "ligne-" + dn, version_id: "devis", title: "Conduite acier PN16 DN " + dn, unit_code: "ml",
  item_type: "line", quantity: 3, line_nature: "supply_only", pricing_status: "priced", unit_price_ht_cents: 500,
  pu_ht_cents: pu, line_total_ht_cents: pu * 3, ...patch,
} as Item);
const run = (items: Item[], changes: Partial<Line> = {}) => {
  const lines = items.map(i => ({
    id: i.id, name: i.title, priced: i.pricing_status === "priced", status: i.pricing_status,
    unit: i.unit_code, qty: i.quantity, pu: i.pu_ht_cents, gross: i.quantity! * i.pu_ht_cents!,
    net: i.line_total_ht_cents, nature: i.line_nature, cadence: i.h_mo_per_unit, ...changes,
  } as Line));
  return reviewPrices(items, lines, "devis", moneyFor("EUR"));
};

describe("Prix avant envoi", () => {
  it("retrouve la série dispersée, chiffre la baisse HT et laisse confirmer le prix", () => {
    const items = [make(40, 2400), make(25, 3200, { unit_code: "m", parent_id: "lot-a" }),
      make(30, 1800, { title: "Raccord acier PN 16 DN30", unit_code: "u" }),
      make(32, 4100, { title: "Conduite acier DN-32 PN 16", parent_id: "lot-b" })];
    const copy = structuredClone(items);
    const { cards } = run(items);
    const point = cards.find(c => c.titre.includes("Baisse"));
    expect(point).toMatchObject({ niveau: "controle", ligne: "ligne-40", impactHtCentimes: 5100 });
    expect(point?.lignes).toEqual(["ligne-25", "ligne-32", "ligne-40"]);
    expect(point?.constat).toMatch(/DN 25.*32.*€\/m.*DN 32.*41.*€\/m.*DN 40.*24.*€\/m/u);
    expect(point?.constat).toContain("−41,5 %");
    expect(point?.proposition).toContain("confirmer");
    expect(items).toEqual(copy);
    expect(run([items[1], items[3], make(40, 4500)]).cards.some(c => c.titre.includes("Baisse"))).toBe(false);
  });

  it("signale un saut même dans une progression croissante et fait apparaître le seuil", () => {
    const { cards, checks } = run([make(25, 3200), make(32, 4100), make(40, 6150)]);
    expect(cards.find(c => c.titre.includes("Hausse"))?.constat).toContain("+50 %");
    expect(checks.join(" ")).toContain("50 %");
  });

  it.each([
    ["pose_only", 0, 0.4, false], ["labor_only", 0, 0.4, false],
    ["supply_and_labor", 2400, 0.5, false], ["supply_and_labor", 0, 0, true],
  ] as const)("garde la série %s autorisée avec une cadence ventilée ou un PU imposé", (line_nature, unit_price_ht_cents, cadence, imposed) => {
    const data = { line_nature, unit_price_ht_cents, h_mo_chantier_per_unit: cadence };
    const { cards } = run([make(32, 4100, data), make(40, 2400, data)], { split: true, cadence, imposed });
    expect(cards.some(c => c.titre.includes("Baisse"))).toBe(true);
  });

  it("ne compare pas deux PU de même DN si la pose manque sur l’un des deux", () => {
    const data = { line_nature: "supply_and_labor" as const, h_mo_per_unit: 0.5 };
    const items = [make(32, 4100, data), make(32, 2400, { ...data, id: "incomplet", h_mo_per_unit: 0 })];
    const { cards } = run(items);
    expect(cards.some(c => c.titre.includes("DN identique"))).toBe(false);
    expect(cards.filter(c => c.titre.includes("Temps de pose")).map(c => c.ligne)).toEqual(["incomplet"]);
  });

  it.each([
    { title: "Raccord acier PN16 DN40" }, { title: "Conduite PVC PN16 DN40" }, { title: "Conduite acier PN10 DN40" },
    { title: "Conduite acier PN16 DN40x25" }, { title: "Conduite acier PN16 DN40 / 25" },
    { title: "Conduite acier PN16 DN40 DN25" }, { title: "Conduite acier PN16 DN40 MF" },
    { title: "Conduite acier PN16 DN40 isolée" }, { description: "en tranchée" },
    { line_nature: "pose_only" }, { line_nature: "supply_and_labor" }, { unit_code: "u" }, { unit_code: null },
    { pricing_status: "included" }, { pricing_status: "out_of_scope" }, { pricing_status: "not_applicable" },
  ] as Partial<Item>[])("ne compare pas %j au même tarif", patch => {
    const { cards } = run([make(25, 3200), make(40, 500, patch)]);
    expect(cards.filter(c => /Baisse|Hausse/.test(c.titre))).toEqual([]);
  });

  it("nomme l’incertitude si la matière ou la famille manque", () => {
    for (const title of ["Tube", "Inox", ""]) {
      const { cards, notes } = run([make(25, 3200, { title: title + " DN25" }), make(40, 100, { title: title + " DN40" })]);
      expect(cards.filter(c => /Baisse|Hausse/.test(c.titre))).toEqual([]);
      expect(notes.join(" ")).toContain("non compar");
    }
  });

  it("n’élit pas arbitrairement un prix parmi deux PU du même DN, et garde le contrôle existant", () => {
    const { cards } = run([make(25, 3200), make(32, 4100), make(32, 2250, { id: "autre" }), make(40, 3000)]);
    expect(cards.filter(c => /Baisse|Hausse/.test(c.titre))).toEqual([]);
    expect(cards.some(c => c.titre.includes("DN identique"))).toBe(true);
  });

  it("distingue un prix absent, un montant stocké différent et une remise légitime", () => {
    expect(run([make(25, 0, { unit_price_ht_cents: 0 })]).cards.some(c => c.titre.includes("Prix manquant"))).toBe(true);
    expect(run([make(25, 1000, { line_total_ht_cents: 2700 })], { net: 2700 }).cards).toEqual([]);
    const wrong = run([make(25, 1000)], { net: 2700 });
    expect(wrong.cards).toContainEqual(expect.objectContaining({ niveau: "alerte", impactHtCentimes: 300 }));
    expect(run([make(25, 1000)], { pu: 750, gross: 2250, net: 2250 }).cards[0].constat).toMatch(/PU.*10.*7,50/);
  });

  it("montre chaque poste au même prix avec sa propre quantité, quel que soit l’ordre", () => {
    const items = [make(32, 4100), make(40, 2400, { quantity: 1, line_total_ht_cents: 2400 }),
      make(40, 2400, { id: "autre", quantity: 100, line_total_ht_cents: 240000 })];
    for (const list of [items, [...items].reverse()]) {
      expect(run(list).cards.filter(c => c.titre.includes("Baisse")).map(c => c.impactHtCentimes).sort((a,b) => a! - b!))
        .toEqual([1700, 170000]);
    }
  });

  it.each([["sous dalle", true], ["sur support", true], ["par soudure", true], ["au 50", false],
    ["jusqu’à 50", false], ["jusqu'à 50", false], ["jusqu a 50", false]])(
    "respecte la précision %s", (term, compare) => {
      const { cards } = run([make(32, 4100, { title: "Tube acier DN32 " + term }), make(40, 2400, { title: "Tube acier DN40 " + term })]);
      expect(cards.some(c => c.titre.includes("Baisse"))).toBe(compare);
    });
});

describe("Familles de diamètres avant envoi", () => {
  it.each([
    ["Tube galva DN: 25 mm", "Tube acier galvanisé DN32"],
    ["Tuyau PE-HD diamètre nominal 25", "Tuyau PEHD DN = 32"],
    ["Coude fonte SMU DN 25", "Coude SMU DN32"],
    ["Conduite acier inoxydable 316L DN25", "Conduite inox 316L DN32"],
    ["Tube Cu DN 25", "Tube cuivre DN32"],
  ])("accepte les graphies équivalentes de %s et %s sans relâcher le seuil", (a, b) => {
    const pair = (pu: number) => run([make(25, 1000, { title: a }), make(32, pu, { title: b })]);
    expect(pair(1490)).toMatchObject({ pairs: 1, cards: [] });
    expect(pair(1500).cards[0].constat).toMatch(/\+50 %.*seuil de 50/);
    expect(pair(999).cards[0].constat).toContain("−0,1 %");
  });

  it("retrouve le DN dans le descriptif seul ou répété sans compter une paire deux fois", () => {
    const items = [25, 32, 40, 50, 65].map((dn, i) => make(dn, 2000, {
      title: i % 2 ? "Raccord cuivre" : "Raccord cuivre DN" + dn, description: "DN " + dn + " brasé sous dalle",
    }));
    expect(run(items)).toMatchObject({ pairs: 4, cards: [] });
  });

  it("explique les DN seuls d’une rubrique de conduites sans extrapoler aux autres rubriques ou aux titres mixtes", () => {
    const section = "Tubes en acier galvanisé PN16";
    const a = make(25, 2000, { title: "DN 25", parent_id: "A" });
    const b = make(32, 1800, { title: "DN 32", parent_id: "A" });
    expect(run([a, b], { section }).cards[0].constat).toContain("Rubrique " + section);
    expect(run([a, { ...b, parent_id: "B" }], { section }).pairs).toBe(0);
    for (const heading of ["Tubes et raccords cuivre", "Inox", "Tubes", "Tubes acier / cuivre", "Lot technique",
      "Tubes acier – cuivre", "Tubes cuivre PVC", "Tubes PEHD-PVC"]) {
      expect(run([a, b], { section: heading }).pairs).toBe(0);
    }
  });

  it.each([
    ["Tube inox 304L DN25", "Tube inox 316L DN32"],
    ["Tube acier DN25 Ø33", "Tube acier DN32 Ø42"],
    ["Tube cuivre DN25", "Tube cuivre Ø32"],
    ["Coude acier 45° DN25", "Coude acier 90° DN32"],
    ["Tube cuivre DN25 ép. 2 mm", "Tube cuivre DN32 ép. 3 mm"],
    ["Tube acier CHW-S DN25", "Tube acier CHW-R DN32"],
    ["Tube acier DN25 sans isolation", "Tube acier DN32 avec isolation"],
    ["Tube PVC DN25 à 50", "Tube PVC DN32 à 50"],
    ["Raccord laiton 1/2 M 3/4 F DN20", "Raccord laiton 3/4 M 1/2 F DN25"],
    ["Raccord laiton 1/2 M DN20", "Raccord laiton 1/2 m DN25"],
    ["Joint acier DN20 sans pose avec dépose", "Joint acier DN25 avec pose sans dépose"],
  ])("sépare %s de %s", (a, b) => {
    expect(run([make(25, 2000, { title: a }), make(32, 1000, { title: b })]).pairs).toBe(0);
  });

  it("conserve le transport, le mode de pose et les diamètres secondaires dans les conditions", () => {
    const origin = { kind: "reference" as const, selection_id: crypto.randomUUID(), source_id: crypto.randomUUID() };
    expect(run([make(25, 1000, { fo_price_origin: { ...origin, transport_mode: "included" } }),
      make(32, 800, { fo_price_origin: { ...origin, transport_mode: "excluded" } })]).pairs).toBe(0);
    for (const description of ["DN32 en tranchée", "DN25 sous dalle", "DN32 × 15 sous dalle", "DN32 / 15 sous dalle"]) {
      expect(run([make(25, 1000, { description: "DN25 sous dalle" }), make(32, 800, { description })]).pairs).toBe(0);
    }
  });
});
