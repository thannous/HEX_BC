import { describe, expect, it } from "vitest";

import {
  agreedClue, clueFromLabel, labelNamesPipe, placesOf, preselectedMatch, preselectionMeasureOf, rankPostesForClue, readPosteKey, sheetPlaces, type PlanClue,
  type PreselectionPoste,
} from "@/lib/takeoff/poste-preselection";
import { createDrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";
import { RED, p, strokesOf } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";
import { interiorAwayFrom, labelAt, labelsAlong, nearestOnPolylines } from "@/lib/takeoff/poste-preselection-labels";

// A fictional plumbing bordereau: one zone of a plan, its sections and its look-alike lines (diameter, material, service).
let next = 0;
const poste = (label: string, expectedUnit: string | null, sectionPath: string[] = []): PreselectionPoste => ({
  itemId: `poste-${++next}`, label, expectedUnit, sectionPath,
});
const EVACUATION = ["LOT 12 PLOMBERIE", "Réseaux d'évacuation"];
const ALIMENTATION = ["LOT 12 PLOMBERIE", "Réseaux d'alimentation"];
const list = {
  euPvc100: poste("Tube PVC EU Ø100", "ml", EVACUATION),
  euPvc110: poste("Tube PVC EU Ø110", "ml", EVACUATION),
  euPvc40: poste("Tube PVC EU Ø40", "ml", EVACUATION),
  euFonte100: poste("Tube fonte SMU EU DN100", "ml", EVACUATION),
  evPvc100: poste("Tube PVC EV Ø100", "ml", EVACUATION),
  epPvc100: poste("Tube PVC EP Ø100", "ml", EVACUATION),
  euCoude100: poste("Coude PVC EU Ø100", "u", EVACUATION),
  euCalo100: poste("Calorifuge EU Ø100", "ml", EVACUATION),
  eu100Bare: poste("Canalisation Ø100", "ml", [...EVACUATION, "Eaux usées EU"]),
  efCuivre22: poste("Tube cuivre EF 20/22", "ml", ALIMENTATION),
  ecsCuivre22: poste("Tube cuivre ECS 20/22", "ml", ALIMENTATION),
  essais: poste("Essais et mise en service", "Ft", ["LOT 12 PLOMBERIE"]),
};
const all = Object.values(list);

const clue = (overrides: Partial<PlanClue>): PlanClue => ({
  network: null, material: null, materialLabel: null, size: null, measure: null, places: [], printed: null, ...overrides,
});

describe("rankPostesForClue", () => {
  it("puts the poste of the run's label first, with why in a few words, and leaves out every look-alike that differs", () => {
    const ranked = rankPostesForClue(clueFromLabel("EU - PVC Ø100", { measure: "length", places: [] }), all);
    expect(ranked[0]).toEqual({ itemId: list.euPvc100.itemId, score: 11, reasons: "EU Ø100 · PVC · ml", agreeing: 3 });
    const proposed = ranked.map(({ itemId }) => itemId);
    // Another diameter, material or network (EV is not EU), a fitting counted in units, an insulation, a lump sum.
    for (const other of [list.euPvc110, list.euPvc40, list.euFonte100, list.evPvc100, list.epPvc100, list.euCoude100, list.euCalo100,
      list.essais]) {
      expect(proposed).not.toContain(other.itemId);
    }
    // A poste that names its network in its section and no material still goes, after the one that names everything.
    expect(proposed).toEqual([list.euPvc100.itemId, list.eu100Bare.itemId]);
    expect(ranked.find(({ itemId }) => itemId === list.eu100Bare.itemId)?.reasons).toBe("EU Ø100 · ml");
  });

  it("reads EU and EV printed together as holding both, after a poste of that same confounded network", () => {
    const confounded = poste("Tube PVC EU/EV Ø100", "ml", EVACUATION);
    const ranked = rankPostesForClue(clueFromLabel("EU/EV - PVC Ø100", { measure: "length", places: [] }), [list.evPvc100, list.euPvc100, confounded,
      list.epPvc100]);
    expect(ranked.map(({ itemId }) => itemId)).toEqual([confounded.itemId, list.evPvc100.itemId, list.euPvc100.itemId]);
    expect(ranked[1]?.reasons).toBe("EU/EV Ø100 · PVC · ml");
  });

  it("gives a mark to a poste counted in units, never to one in metres", () => {
    const ranked = rankPostesForClue(clue({ network: "EU", size: "Ø 100", material: "pvc", materialLabel: "PVC", measure: "count" }), all);
    expect(ranked.map(({ itemId }) => itemId)).toEqual([list.euCoude100.itemId]);
    expect(ranked[0]?.reasons).toBe("EU Ø100 · PVC · u");
  });

  it("tells cold from hot water at the same size and material", () => {
    const ranked = rankPostesForClue(clueFromLabel("EF - Cuivre 20/22", { measure: "length", places: [] }), all);
    expect(ranked.map(({ itemId }) => itemId)).toEqual([list.efCuivre22.itemId]);
    expect(ranked[0]?.reasons).toBe("EF 20/22 · Cuivre · ml");
  });

  it("matches a size printed as a DN to the same tube printed by its outer diameter", () => {
    const fonte = [poste("Tube fonte SMU EU Ø110", "ml", EVACUATION)];
    expect(rankPostesForClue(clue({ network: "EU", size: "DN 100", material: "fonte", materialLabel: "fonte SMU", measure: "length" }), fonte))
      .toEqual([{ itemId: fonte[0]!.itemId, score: 11, reasons: "EU DN100 · Fonte SMU · ml", agreeing: 3 }]);
  });

  it("ranks the level of the sheet first and leaves out a poste of another level", () => {
    const r1 = poste("Tube PVC EU Ø100", "ml", ["LOT 12 PLOMBERIE", "R+1"]);
    const r2 = poste("Tube PVC EU Ø100", "ml", ["LOT 12 PLOMBERIE", "R+2"]);
    const anywhere = poste("Tube PVC EU Ø100", "ml", ["LOT 12 PLOMBERIE"]);
    const ranked = rankPostesForClue(clueFromLabel("EU - PVC Ø100", { measure: "length", places: ["R+1"] }), [anywhere, r2, r1]);
    expect(ranked.map(({ itemId }) => itemId)).toEqual([r1.itemId, anywhere.itemId]);
    expect(ranked[0]?.reasons).toBe("EU Ø100 · PVC · ml · R+1");
  });

  it("compares levels and zones each on its own: one that differs leaves the poste out, whatever the other", () => {
    const sameZoneOtherLevel = poste("Tube PVC EU Ø100", "ml", ["R+2 zone 2"]);
    const sameLevelOtherZone = poste("Tube PVC EU Ø100", "ml", ["R+1 zone 3"]);
    const both = poste("Tube PVC EU Ø100", "ml", ["R+1 zone 2"]);
    const levelOnly = poste("Tube PVC EU Ø100", "ml", ["R+1"]);
    const ranked = rankPostesForClue(clueFromLabel("EU - PVC Ø100", { measure: "length", places: ["R+1", "Z2"] }),
      [sameZoneOtherLevel, sameLevelOtherZone, levelOnly, both]);
    expect(ranked.map(({ itemId }) => itemId)).toEqual([levelOnly.itemId, both.itemId]);
    expect(ranked.find(({ itemId }) => itemId === both.itemId)?.reasons).toBe("EU Ø100 · PVC · ml · R+1 Z2");
  });

  it("ranks nothing when nothing is readable: a unit alone, or no clue", () => {
    expect(rankPostesForClue(clue({ measure: "length" }), all)).toEqual([]);
    expect(rankPostesForClue(null, all)).toEqual([]);
    expect(rankPostesForClue(clueFromLabel("Voir détail 3", { measure: "length", places: [] }), all)).toEqual([]);
  });

  it("reads the poste's size in its network's series, as the label's: stainless drainage DN100 is Ø110 on both sides", () => {
    const inox = poste("Tube EU inox DN100", "ml", EVACUATION);
    const ranked = rankPostesForClue(clueFromLabel("EU inox DN100", { measure: "length", places: [] }), [inox, list.euPvc40]);
    expect(ranked.map(({ itemId }) => itemId)).toEqual([inox.itemId]);
    expect(readPosteKey(inox).sizes.map(({ outer }) => outer)).toEqual([[110]]);
  });

  it("reads a stainless drainage outer diameter the generic reader leaves out: Ø110 before Ø125, whatever their order", () => {
    const inox125 = poste("Tube EU inox Ø125", "ml", EVACUATION);
    const inox110 = poste("Tube EU inox Ø110", "ml", EVACUATION);
    expect(readPosteKey(inox125).sizes).toEqual([{ printed: "Ø 125", outer: [125] }]);
    expect(readPosteKey(inox110).sizes).toEqual([{ printed: "Ø 110", outer: [110] }]);
    const label = clueFromLabel("EU inox Ø110", { measure: "length", places: [] });
    for (const order of [[inox125, inox110], [inox110, inox125]]) {
      expect(rankPostesForClue(label, order)).toEqual([{ itemId: inox110.itemId, score: 11, reasons: "EU Ø110 · Inox · ml", agreeing: 3 }]);
    }
    // An outer diameter printed that differs rules the poste out: one naming no network (read in the label's), one of a
    // size the series does not have.
    const bare125 = poste("Tube inox Ø125", "ml", ["LOT 12 PLOMBERIE"]);
    const bare110 = poste("Tube inox Ø110", "ml", ["LOT 12 PLOMBERIE"]);
    const outOfSeries = poste("Tube EU inox Ø37", "ml", EVACUATION);
    expect(readPosteKey(outOfSeries).sizes).toEqual([{ printed: "Ø 37", outer: [] }]);
    expect(rankPostesForClue(label, [bare125, outOfSeries, bare110]).map(({ itemId }) => itemId)).toEqual([bare110.itemId]);
  });

  it("reads both sizes of a poste printing two (a reducer): it goes with either, never with a third", () => {
    const reducer = poste("Réduction PVC EU Ø100 Ø50", "ml", [...EVACUATION, "EU Ø125"]);
    const ranked = (printed: string) => rankPostesForClue(clueFromLabel(printed, { measure: "length", places: [] }), [reducer]);
    expect(ranked("EU - PVC Ø125")).toEqual([]);
    expect(ranked("EU - PVC Ø50")).toEqual([{ itemId: reducer.itemId, score: 11, reasons: "EU Ø50 · PVC · ml", agreeing: 3 }]);
    expect(ranked("EU - PVC Ø100").map(({ itemId }) => itemId)).toEqual([reducer.itemId]);
    expect(readPosteKey(reducer).sizes.map(({ printed }) => printed)).toEqual(["Ø 100", "Ø 50"]);
  });

  it("reads inches with their mark, never as an ID/OD pair: a reducer 3/4\" 1/2\" goes with DN15", () => {
    const reducer = poste('Réduction acier EF 3/4" 1/2"', "u", ALIMENTATION);
    const count = (printed: string) => rankPostesForClue(clueFromLabel(printed, { measure: "count", places: [] }), [reducer]).map(({ itemId }) => itemId);
    expect(count("EF DN15")).toEqual([reducer.itemId]);
    expect(count("EF DN20")).toEqual([reducer.itemId]);
    expect(count("EF DN50")).toEqual([]);
    expect(readPosteKey(reducer).sizes.map(({ printed }) => printed)).toEqual(['3/4"', '1/2"']);
    expect(readPosteKey(poste('Tube acier EF 1/2"', "ml", ALIMENTATION)).sizes.map(({ printed }) => printed)).toEqual(['1/2"']);
    expect(readPosteKey(poste("Tube cuivre EF 20/22", "ml", ALIMENTATION)).sizes).toEqual([{ printed: "20/22", outer: [22] }]);
  });

  it("reads a mixed number of inches as one size: « 1 1/4\" », « 1-1/4\" », « 1\"1/4 » are DN32", () => {
    const count = (printed: string, postes: PreselectionPoste[]) => rankPostesForClue(clueFromLabel(printed, { measure: "count", places: [] }), postes)
      .map(({ itemId }) => itemId);
    const reducer = poste('Réduction acier EF 1 1/4" 1/2"', "u", ALIMENTATION);
    expect(count("EF DN32", [reducer])).toEqual([reducer.itemId]);
    expect(count("EF DN15", [reducer])).toEqual([reducer.itemId]);
    expect(count("EF DN50", [reducer])).toEqual([]);
    expect(readPosteKey(reducer).sizes).toEqual([{ printed: '1"1/4', outer: [42.4] }, { printed: '1/2"', outer: [21.3] }]);
    for (const label of ['Tube acier EF 1-1/4"', 'Tube acier EF 1"1/4', 'Tube acier EF 1 1/4"', 'Tube acier EF 1" 1/4"']) {
      expect(readPosteKey(poste(label, "ml", ALIMENTATION)).sizes.map(({ outer }) => outer)).toEqual([[42.4]]);
    }
    const tube = poste('Tube acier 1-1/4"', "ml", ALIMENTATION);
    expect(rankPostesForClue(clueFromLabel("EF DN32", { measure: "length", places: [] }), [tube]).map(({ itemId }) => itemId)).toEqual([tube.itemId]);
    // An inch size the table does not have restricts nothing, never another size.
    const odd = poste('Raccord acier EF 7 5/8"', "u", ALIMENTATION);
    expect(count("EF DN15", [odd])).toEqual([odd.itemId]);
  });

  it("reads inches as the generic reader does: « 1\" 1/4\" 1/2\" » is a reducer 1\"1/4 to 1/2\", never a 1\" size", () => {
    const reducer = poste('Réduction acier EF 1" 1/4" 1/2"', "u", ALIMENTATION);
    const count = (printed: string) => rankPostesForClue(clueFromLabel(printed, { measure: "count", places: [] }), [reducer]).map(({ itemId }) => itemId);
    expect(readPosteKey(reducer).sizes).toEqual([{ printed: '1"1/4', outer: [42.4] }, { printed: '1/2"', outer: [21.3] }]);
    expect(count("EF DN32")).toEqual([reducer.itemId]);
    expect(count("EF DN15")).toEqual([reducer.itemId]);
    expect(count("EF DN25")).toEqual([]);
    expect(count("EF DN50")).toEqual([]);
    // A label printing its inches so, with a slope after them, is a pipe annotation; a slope before them is not.
    expect(labelNamesPipe('EF acier 1" 1/4" pente 1 %')).toBe(true);
    expect(labelNamesPipe('EF acier 1-1/4" 2 %')).toBe(true);
    expect(labelNamesPipe('2 % EF acier 1-1/4"')).toBe(false);
  });

  it("compares an outer diameter printed outside the table with a poste's resolved one, in mm", () => {
    const copper = poste("Tube cuivre EF 20/22", "ml", ALIMENTATION);
    expect(rankPostesForClue(clueFromLabel("EF cuivre Ø37", { measure: "length", places: [] }), [copper])).toEqual([]);
    const at22 = rankPostesForClue(clueFromLabel("EF cuivre Ø22", { measure: "length", places: [] }), [copper]);
    expect(preselectedMatch(at22)?.itemId).toBe(copper.itemId);
    // Not comparable (an inch no series resolves against a DN): neither agrees nor differs.
    const fitting = poste('Raccord EF 5/16"', "u", ALIMENTATION);
    expect(rankPostesForClue(clueFromLabel("EF DN15", { measure: "count", places: [] }), [fitting]).map(({ itemId }) => itemId))
      .toEqual([fitting.itemId]);
  });

  it("keeps the size the generic reader resolves when a poste prints one tube twice (« 20/22 Ø22 », « DN100 Ø100 »)", () => {
    const copper = poste("Tube cuivre EF 20/22 Ø22", "ml", ALIMENTATION);
    const ranked = (printed: string, postes: PreselectionPoste[]) => rankPostesForClue(clueFromLabel(printed, { measure: "length", places: [] }), postes)
      .map(({ itemId }) => itemId);
    expect(ranked("EF - Cuivre Ø28", [copper])).toEqual([]);
    expect(ranked("EF - Cuivre 20/22", [copper])).toEqual([copper.itemId]);
    expect(ranked("EF - Cuivre Ø22", [copper])).toEqual([copper.itemId]);
    const pvc = poste("Tube PVC EU DN100 Ø100", "ml", EVACUATION);
    expect(ranked("EU - PVC Ø125", [pvc])).toEqual([]);
    expect(ranked("EU - PVC Ø100", [pvc])).toEqual([pvc.itemId]);
    expect(readPosteKey(copper).sizes).toHaveLength(1);
  });

  it("keeps the list's order between equal scores", () => {
    const first = poste("Tube PVC EU Ø100", "ml", EVACUATION);
    const second = poste("Tube PVC EU Ø100", "ml", EVACUATION);
    expect(rankPostesForClue(clue({ network: "EU" }), [second, first]).map(({ itemId }) => itemId)).toEqual([second.itemId, first.itemId]);
  });
});

describe("preselectedMatch", () => {
  const ranked = (printed: string, postes: PreselectionPoste[]) => rankPostesForClue(clueFromLabel(printed, { measure: "length", places: [] }), postes);

  it("preselects the first only when it ranks strictly ahead and two of network, size and material agree", () => {
    expect(preselectedMatch(ranked("EF - Cuivre 20/22", all))?.itemId).toBe(list.efCuivre22.itemId);
    const inox = [poste("Tube EU inox Ø125", "ml", EVACUATION), poste("Tube EU inox Ø110", "ml", EVACUATION)];
    expect(preselectedMatch(ranked("EU inox Ø110", inox))?.itemId).toBe(inox[1]!.itemId);
  });

  it("lists without preselecting on a size alone, in any trade", () => {
    for (const printed of ["20/22", "Ø110", "DN100"]) {
      const matches = ranked(printed, [...all, poste("Tube acier noir DN100", "ml", ["LOT 14 CVC"])]);
      expect(matches.length).toBeGreaterThan(0);
      expect(preselectedMatch(matches)).toBeNull();
    }
    // A landscape plan: « 12/14 » beside an edging run proposes the copper tube, never preselected.
    const landscape = [poste("Bordure béton", "ml", ["LOT 3 ESPACES VERTS"]), poste("Tube cuivre EF 12/14", "ml", ALIMENTATION)];
    const matches = ranked("12/14", landscape);
    expect(matches.map(({ itemId }) => itemId)).toEqual([landscape[1]!.itemId]);
    expect(preselectedMatch(matches)).toBeNull();
  });

  it("preselects nothing between two postes of equal score, in any trade", () => {
    const plumbing = [poste("Tube PVC EU Ø100", "ml", EVACUATION), poste("Tube PVC EU Ø100 (vide sanitaire)", "ml", EVACUATION)];
    expect(preselectedMatch(ranked("EU - PVC Ø100", plumbing))).toBeNull();
    const heating = [poste("Tube acier noir EC-D DN40 chaufferie", "ml", ["LOT 14 CVC"]), poste("Tube acier noir EC-D DN40 gaine", "ml", ["LOT 14 CVC"])];
    expect(preselectedMatch(ranked("EC-D - Acier noir DN40", heating))).toBeNull();
  });
});

describe("readers", () => {
  it("reads a poste's network in its sections when its designation names none", () => {
    expect(readPosteKey(list.eu100Bare)).toMatchObject({ networks: ["EU"], measure: "length" });
    expect(readPosteKey(list.essais)).toMatchObject({ networks: [], measure: null });
  });

  it("reads each attribute in the nearest section that names it, never a broader one over it", () => {
    // « EU » under « EU/EV »: EU alone, so an EV run proposes nothing of it.
    const scoped = poste("Tube PVC Ø100", "ml", ["EU/EV", "EU"]);
    expect(readPosteKey(scoped)).toMatchObject({ networks: ["EU"], material: "pvc" });
    expect(rankPostesForClue(clue({ network: "EV", size: "Ø 100", measure: "length" }), [scoped])).toEqual([]);
    // A nearer section without network leaves a further one to give it; one naming two keeps the ambiguity.
    expect(readPosteKey(poste("Tube PVC Ø100", "ml", ["Eaux usées EU", "Sous dallage"]))).toMatchObject({ networks: ["EU"] });
    expect(readPosteKey(poste("Tube Ø100", "ml", ["Eaux usées EU", "EF / ECS"])).networks.toSorted()).toEqual(["ECS", "EF"]);
    // The material the designation leaves out is the nearest section's.
    expect(readPosteKey(poste("Tube EU Ø100", "ml", ["Fonte SMU", "PVC"]))).toMatchObject({ material: "pvc" });
  });

  it("reads the network of a label anywhere in it when its head names none", () => {
    expect(clueFromLabel("Ø100 PVC EU", { measure: null, places: [] })).toMatchObject({ network: "EU", size: "Ø 100", material: "pvc" });
  });

  it("reads units: metres, square metres, units; a lump sum measures nothing", () => {
    expect(["ml", "m", "M.L.", "m²", "U", "pce", "Ft", "ens", null].map(preselectionMeasureOf))
      .toEqual(["length", "length", "length", "surface", "count", "count", null, null, null]);
  });

  it("takes the sheet's places from its plan's name, else from the one level its page prints", () => {
    expect(placesOf(["Plomberie R+1 zone 2"])).toEqual(["R+1", "Z2"]);
    expect(sheetPlaces("PLB - R+1.pdf", ["RDC"])).toEqual(["R+1"]);
    expect(sheetPlaces("Plomberie", ["PLAN DU R+1", "Échelle 1/50"])).toEqual(["R+1"]);
    expect(sheetPlaces("Plomberie", ["PLAN DU R+1", "Vers R+2"])).toEqual([]);
  });

  it("keeps what labels along a run agree on", () => {
    const along = [clueFromLabel("EU - PVC Ø100", { measure: "length", places: [] }), clueFromLabel("EU - PVC Ø125", { measure: "length", places: [] })];
    expect(agreedClue(along)).toMatchObject({ network: "EU", material: "pvc", size: null, printed: "EU - PVC Ø100 / EU - PVC Ø125" });
    const apart = [clueFromLabel("EU Ø100", { measure: null, places: [] }), clueFromLabel("EP Ø125", { measure: null, places: [] })];
    expect(agreedClue(apart)).toBeNull();
  });

  it("never completes a label with another along a run: a size and a network printed apart give no clue", () => {
    const size = clueFromLabel("20/22", { measure: "length", places: [] });
    const network = clueFromLabel("EF", { measure: "length", places: [] });
    expect(agreedClue([size, network])).toBeNull();
    // The size alone proposes the postes of that size, whatever their network.
    expect(rankPostesForClue(agreedClue([size]), all).map(({ itemId }) => itemId)).toEqual([list.efCuivre22.itemId, list.ecsCuivre22.itemId]);
  });

  it("keeps as a pipe annotation a text of nothing but a network, a material, a size and a slope naming a network or a size", () => {
    expect(["Cuivre 20/22 EF", "20/22", "EF - Cuivre 20/22", "Cuivre 20/22 mm", "20/22 pente 1 %", "EF 20/22 pente 1 %", "Ø110 mm EU 2 %"]
      .map(labelNamesPipe)).toEqual([true, true, true, true, true, true, true]);
    expect(["Cuivre", "Voir détail 3", "LOT 12 PLOMBERIE", "Échelle 1/50", "Feuille 20/22", "Lot 20/22", "Cote 20/22",
      "Cartouche – Plan du réseau EF", "Pente 1 %", "Feuille 20/22 mm"].map(labelNamesPipe)).toEqual(Array(10).fill(false));
  });

  it("reads a percentage without « pente » as a slope only after a size, in a text naming a network or a material", () => {
    expect(["90 % EF", "20/22 90 %", "EF 90 % 20/22"].map(labelNamesPipe)).toEqual([false, false, false]);
    expect(["Ø110 mm EU 2 %", "Cuivre 20/22 1 %", "EF 20/22 pente 1 %"].map(labelNamesPipe)).toEqual([true, true, true]);
  });

  it("reads no network in a text naming two, wherever they stand (two lines read as one)", () => {
    expect(clueFromLabel("EF Cuivre 20/22 ECS", { measure: null, places: [] })).toMatchObject({ network: null, size: "20/22", material: "cuivre" });
    expect(clueFromLabel("Cuivre 20/22 ECS", { measure: null, places: [] })).toMatchObject({ network: "ECS", size: "20/22" });
  });

  it("reads no network in a supply and its return printed together, and preselects neither, whatever the list's order", () => {
    const supplyAndReturn = clueFromLabel("EG-D / EG-R DN50", { measure: "length", places: [] });
    expect(supplyAndReturn).toMatchObject({ network: null, size: "DN 50" });
    const supply = poste("Tube acier EG-D DN50", "ml", ["LOT 14 CVC"]);
    const back = poste("Tube acier EG-R DN50", "ml", ["LOT 14 CVC"]);
    for (const order of [[supply, back], [back, supply]]) {
      const ranked = rankPostesForClue(supplyAndReturn, order);
      expect(ranked.map(({ itemId }) => itemId)).toEqual(order.map(({ itemId }) => itemId));
      expect(preselectedMatch(ranked)).toBeNull();
    }
  });
});

describe("labels near what was pointed", () => {
  const label = (text: string, x0: number, y0: number) => ({ text, height: 2.5, box: { x0, y0, x1: x0 + 30, y1: y0 + 2.5 } });
  const near = label("EU - PVC Ø100", 100, 95);
  const far = label("EF - Cuivre 20/22", 100, 160);
  const crossing = label("EP Ø100", 140, 98);

  it("reads the labels beside a run, nearest first, and leaves those out of reach", () => {
    const run = [{ x: 50, y: 100 }, { x: 200, y: 100 }];
    expect(labelsAlong([far, near, crossing], [run]).map(({ text }) => text)).toEqual(["EP Ø100", "EU - PVC Ø100"]);
    expect(labelsAlong([far], [run])).toEqual([]);
  });

  it("reads the label under a tap, or the nearest within one and a half line heights", () => {
    expect(labelAt([near, far], { x: 110, y: 96 })?.text).toBe("EU - PVC Ø100");
    expect(labelAt([near, far], { x: 110, y: 101 })?.text).toBe("EU - PVC Ø100");
    expect(labelAt([near, far], { x: 110, y: 130 })).toBeNull();
  });

  it("selects a run chosen among several again from inside it, away from where they cross, even halfway along it", () => {
    // Two runs crossing at the horizontal's midpoint, with no shared vertex: the tap there lists both.
    const index = createDrawnSelectionIndex(strokesOf({ lines: [[[100, 250], [900, 250]]] }, { lines: [[[500, 50], [500, 450]]], style: RED }));
    const tap = p(500, 250);
    const under = index.candidates(tap, 6);
    expect(under).toHaveLength(2);
    for (const chosen of under) {
      const anchor = interiorAwayFrom([chosen.points], tap)!;
      expect(Math.hypot(anchor.x - tap.x, anchor.y - tap.y)).toBeGreaterThan(50);
      expect(index.candidates(anchor, 6)[0]?.points).toEqual(chosen.points);
    }
  });

  it("finds the point of a run nearest a tap, to select that run again", () => {
    expect(nearestOnPolylines([[{ x: 100, y: 100 }, { x: 400, y: 100 }, { x: 400, y: 300 }]], { x: 250, y: 110 })).toEqual({ x: 250, y: 100 });
    expect(nearestOnPolylines([[{ x: 100, y: 100 }, { x: 400, y: 100 }, { x: 400, y: 300 }]], { x: 420, y: 250 })).toEqual({ x: 400, y: 250 });
  });
});
