import { describe, expect, it } from "vitest";

import {
  editableRegister, registerQuantities, type StoredVertical, type StoredVerticalRegister, type StoredVerticalRun, type VerticalLevel,
} from "@/lib/takeoff/vertical-register";
import type { ItemVerticalPart } from "@/lib/takeoff/item-table";
import {
  checkVerticalPart, defaultRubricKeys, natureMatchesNetwork, posteVerticalMeasure, rubricDefaults, rubricQuantity, rubricSelection,
  rubricView, verticalPartFacts, verticalPartKeys, verticalPartRubricScope, type RubricScope, type VerticalPartFacts,
} from "@/lib/takeoff/vertical-register-poste";

/** The comparison of a part on a poste still in the part's unit. */
const checkInItsUnit = (stated: ItemVerticalPart, from: Parameters<typeof checkVerticalPart>[1]) => checkVerticalPart(stated, from, stated.unit);

/** A part as stored from the facts a selection gives. */
function part(facts: VerticalPartFacts, extra: Partial<ItemVerticalPart> = {}): ItemVerticalPart {
  return { ...facts, id: "00000000-0000-4000-8000-000000000900", revision: 1, active: true, listRevision: 1,
    setBy: "00000000-0000-4000-8000-000000000999", setAt: "2026-12-09T08:00:00Z", ...extra };
}

// Every value is invented: a fictional building of four levels, 3 m apart, then a roof 1,50 m higher.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const levels: VerticalLevel[] = [
  { id: id(1), building: "", level: "RDC", rank: 0, altitude_m: 10, altitude_nature: "fini", altitude_datum: "NGF" },
  { id: id(2), building: "", level: "R+1", rank: 1, altitude_m: 13, altitude_nature: "fini", altitude_datum: "NGF" },
  { id: id(3), building: "", level: "R+2", rank: 2, altitude_m: 16, altitude_nature: "fini", altitude_datum: "NGF" },
  { id: id(4), building: "", level: "R+3", rank: 3, altitude_m: 19, altitude_nature: "fini", altitude_datum: "NGF" },
  { id: id(5), building: "", level: "TOIT", rank: 4, altitude_m: null, altitude_nature: "unknown", altitude_datum: null },
];
const level = (name: string) => levels.find((entry) => entry.level === name)!;
let runs = 100;
function run(bottom: string, top: string, material: string | null, diameter: string | null, extra: Partial<StoredVerticalRun> = {}): StoredVerticalRun {
  runs += 1;
  return { id: id(runs), position: 0, bottom_level_id: level(bottom).id, bottom_level_label: bottom, top_level_id: level(top).id,
    top_level_label: top, crosses_top_slab: true, typed_height_m: null, extra_length_m: 0, extra_note: null, material, diameter, ...extra };
}
let verticals = 200;
function vertical(nature: string, number: string, shaft: string | null, ...tronçons: StoredVerticalRun[]): StoredVertical {
  verticals += 1;
  return { id: id(verticals), nature, number, shaft_id: shaft, rank: verticals, note: null, set_by: id(999), set_at: "2026-12-09T08:00:00Z",
    runs: tronçons.map((entry, position) => ({ ...entry, position })) };
}
const GT1 = id(301), GT2 = id(302);
function register(extra: StoredVertical[] = [], changes: Partial<StoredVerticalRegister> = {}): StoredVerticalRegister {
  return {
    revision: 7, stack_revision: 3, levels,
    shafts: [{ id: GT1, number: 1, label: null }, { id: GT2, number: 2, label: "noyau nord" }],
    verticals: [
      // EU PVC Ø100 (two spellings of one outside diameter, one total): 9 m + 9 m + 0,50 m of complement.
      vertical("EU", "1", GT1, run("RDC", "R+3", "PVC", "Ø100")),
      vertical("EU", "2", GT2, run("RDC", "R+3", "pvc", "ø 100 mm", { extra_length_m: 0.5 })),
      // EV PVC Ø100, then a change of diameter on the same vertical; one tronçon to complete (no roof altitude).
      vertical("EV", "1", GT1, run("RDC", "R+2", "PVC", "diamètre 100"), run("R+2", "R+3", "PVC", "Ø125"), run("R+3", "TOIT", "PVC", "Ø125")),
      // Out of any gaine: a nature outside the base list, a material with spaces.
      vertical("EUG", "1", null, run("RDC", "R+1", "Fonte SMU", "Ø150")),
      ...extra,
    ],
    ...changes,
  };
}

describe("posteVerticalMeasure", () => {
  it("takes lengths on a metric length, slabs on a count, nothing elsewhere", () => {
    expect(["ml", "m", " ML ", "cm"].map(posteVerticalMeasure)).toEqual(["length", "length", "length", "length"]);
    expect(["u", "U", "un", "unité", "pce", "pièce", "Pcs", "nb"].map(posteVerticalMeasure)).toEqual(Array(8).fill("slabs"));
    expect(["m2", "m²", "kg", "ft", "", null, undefined].map(posteVerticalMeasure)).toEqual([null, null, null, null, null, null, null]);
  });

  it("never takes slabs into a lump sum: « Retenir 104 ens » would be 104 times the lump sum's price", () => {
    expect(["ens", "Ens", "ensemble", "lot", "forfait", "Fft"].map(posteVerticalMeasure)).toEqual([null, null, null, null, null, null]);
  });
});

describe("rubricView and rubricSelection", () => {
  it("lists the affaire's lines with their verticals, and the scopes the rubric offers", () => {
    const view = rubricView(register());
    expect(view.verticals).toBe(4);
    expect(view.scopes.map(({ label }) => label)).toEqual(["Toute l’affaire", "GT 1", "GT 2 — noyau nord", "Hors gaine"]);
    expect(view.lines!.map((line) => [line.nature, line.material, line.diameter, line.verticalKeys.size, line.length_m, line.slabs,
      line.left_out_of_length])).toEqual([
      ["EU", "PVC", "Ø100", 2, 18.5, 6, 0],
      ["EV", "PVC", "Ø100", 1, 6, 2, 0],
      ["EV", "PVC", "Ø125", 1, 3, 2, 1],
      ["EUG", "Fonte SMU", "Ø150", 1, 3, 1, 0],
    ]);
  });

  it("gives each line the rubric's own figures, for the affaire and under each gaine", () => {
    const stored = register();
    const page = registerQuantities(editableRegister(stored), stored.levels);
    const figures = (lines: ReadonlyArray<{ nature: string; material: string; diameter: string; verticals: number; length_m: number;
      slabs: number; left_out_of_length: number; left_out_of_slabs: number }>) => lines.map((line) => [line.nature, line.material,
      line.diameter, line.verticals, line.length_m, line.slabs, line.left_out_of_length, line.left_out_of_slabs]);
    expect(figures(rubricView(stored).lines!)).toEqual(figures(page.lines));
    for (const group of page.groups) {
      const scope: RubricScope = group.shaft ? { kind: "shaft", number: group.shaft.number } : { kind: "unshafted" };
      expect(figures(rubricView(stored, scope).lines!)).toEqual(figures(group.lines));
    }
  });

  it("keys a line by the rubric's spellings, never by the words it shows for « not given »", () => {
    // A material typed as the very words shown for one left empty: two lines, each with its own key, length and note.
    const literal = register([vertical("EF", "1", null, run("RDC", "R+1", "non précisé", "Ø20")),
      vertical("EF", "2", null, run("RDC", "R+2", null, "Ø20"))]);
    const view = rubricView(literal, { kind: "unshafted" });
    const ef = view.lines!.filter((line) => line.nature === "EF");
    expect(ef.map((line) => [line.material, line.length_m, line.verticalKeys.size])).toEqual([["non précisé", 3, 1], ["non précisé", 6, 1]]);
    expect(new Set(ef.map((line) => line.key)).size).toBe(2);
    expect(rubricSelection(view.lines!, [ef[0]!.key], "length")).toMatchObject({ total: 3, verticals: 1 });
    const parts = ef.map((line) => verticalPartFacts(view, rubricSelection(view.lines!, [line.key], "length"), "length", "ml")!);
    expect(parts.map((facts) => facts.lines)).toEqual([
      [{ nature: "EF", materialKey: "nonprécisé", diameterKey: "ø:20", material: "non précisé", diameter: "Ø20" }],
      [{ nature: "EF", materialKey: "", diameterKey: "ø:20", material: null, diameter: "Ø20" }],
    ]);
    expect(parts.map((facts) => checkInItsUnit(part(facts), literal)))
      .toEqual([{ kind: "equal", leftOut: 0 }, { kind: "equal", leftOut: 0 }]);
  });

  it("sums a selection to the millimetre, counts each vertical once and says what it leaves out", () => {
    const view = rubricView(register());
    const ev = view.lines!.filter((line) => line.nature === "EV").map((line) => line.key);
    expect(rubricSelection(view.lines!, ev, "length")).toMatchObject({ verticals: 1, total: 9, leftOut: 1 });
    expect(rubricSelection(view.lines!, ev, "slabs")).toMatchObject({ verticals: 1, total: 4, leftOut: 0 });
    const all = view.lines!.map((line) => line.key);
    expect(rubricSelection(view.lines!, all, "length")).toMatchObject({ verticals: 4, total: 30.5, leftOut: 1 });
    expect(rubricSelection(view.lines!, [], "length")).toMatchObject({ lines: [], verticals: 0, total: 0, leftOut: 0 });
  });

  it("gives a gaine's subtotal, and no lines for a gaine that is gone", () => {
    const view = rubricView(register(), { kind: "shaft", number: 2 });
    expect(view.lines!.map((line) => [line.nature, line.length_m, line.verticalKeys.size])).toEqual([["EU", 9.5, 1]]);
    expect(view.scope).toEqual({ kind: "shaft", number: 2, label: "noyau nord", id: GT2 });
    expect(rubricView(register(), { kind: "unshafted" }).lines!.map((line) => line.nature)).toEqual(["EUG"]);
    expect(rubricView(register(), { kind: "shaft", number: 9 }).lines).toBeNull();
  });

  it("rounds the entry's figure by the unit: two decimals of the poste's metric unit, a whole number of slabs", () => {
    expect(rubricQuantity(352.4, "length", "ml")).toBe(352.4);
    expect(rubricQuantity(12.345, "length", "m")).toBe(12.35);
    expect(rubricQuantity(1.5, "length", "cm")).toBe(150);
    expect(rubricQuantity(104, "slabs", "u")).toBe(104);
    expect(rubricQuantity(10, "length", "u")).toBeNull();
    expect(rubricQuantity(10, "slabs", "ml")).toBeNull();
  });
});

describe("defaultRubricKeys", () => {
  const lines = rubricView(register()).lines!;
  const ticked = (qualifiers: Parameters<typeof defaultRubricKeys>[1], label = "") => defaultRubricKeys(lines, qualifiers, label)
    .map((key) => lines.find((line) => line.key === key)!).map((line) => `${line.nature} ${line.diameter}`);

  it("ticks the lines of the poste's material and diameter, spellings grouped as the totals group them", () => {
    expect(ticked({ network: "EU/EV", material: "PVC", diameter: "Ø100" })).toEqual(["EU Ø100", "EV Ø100"]);
    expect(ticked({ network: "EU/EV", material: " pvc ", diameter: "⌀ 100 mm" })).toEqual(["EU Ø100", "EV Ø100"]);
    expect(ticked({ network: "EUG", material: "fonte smu", diameter: "diam. 150" })).toEqual(["EUG Ø150"]);
  });

  it("narrows to the network when the poste names one", () => {
    expect(ticked({ network: "EU", material: "PVC", diameter: "Ø100" })).toEqual(["EU Ø100"]);
    expect(ticked({ network: "Eaux vannes", material: "PVC", diameter: "Ø100" })).toEqual(["EV Ø100"]);
    expect(ticked({ network: "EU/EV", material: "PVC", diameter: "Ø100" })).toEqual(["EU Ø100", "EV Ø100"]);
    expect(ticked({ network: "Chute EU", material: "PVC", diameter: "Ø100" })).toEqual(["EU Ø100"]);
    expect(ticked({ network: "EP", material: "PVC", diameter: "Ø100" })).toEqual([]);
  });

  it("keeps a diameter in its family: outside diameter, nominal size and bare number are never ticked for one another", () => {
    // Beside the outside diameters, a nominal size and a bare number of the same figure: three lines.
    const families = rubricView(register([vertical("EU", "3", GT1, run("RDC", "R+1", "PVC", "DN 100")),
      vertical("EU", "4", GT1, run("RDC", "R+1", "PVC", "100"))])).lines!;
    expect(families.filter((line) => line.nature === "EU").map((line) => line.diameter).sort()).toEqual(["100", "DN 100", "Ø100"]);
    const tick = (diameter: string) => defaultRubricKeys(families, { network: "EU/EV", material: "PVC", diameter }, "")
      .map((key) => families.find((line) => line.key === key)!).map((line) => `${line.nature} ${line.diameter}`);
    expect(tick("Ø100")).toEqual(["EU Ø100", "EV Ø100"]);
    expect(tick("DN100")).toEqual(["EU DN 100"]);
    expect(tick("dn 100 mm")).toEqual(["EU DN 100"]);
    expect(tick("100")).toEqual(["EU 100"]);
    expect(tick("100 mm")).toEqual(["EU 100"]);
    // Without the line of its own family, a poste ticks nothing rather than a neighbour's.
    expect(ticked({ material: "PVC", diameter: "DN 100" })).toEqual([]);
    expect(ticked({ material: "PVC", diameter: "100" })).toEqual([]);
  });

  it("ticks only when the poste gives both a material and a diameter, both the line's", () => {
    expect(ticked({ network: "EU", diameter: "Ø100" })).toEqual([]);
    expect(ticked({ diameter: "Ø100" }, "Chute EU")).toEqual([]);
    expect(ticked({ network: "EU", material: "PVC" })).toEqual([]);
    expect(ticked({ diameter: "Ø150" })).toEqual([]);
  });

  it("takes the network its label names when no qualifier names one", () => {
    expect(ticked({ material: "PVC", diameter: "Ø100" }, "Chute EU PVC Ø100")).toEqual(["EU Ø100"]);
    expect(ticked({ material: "PVC", diameter: "Ø100" }, "Chute EU/EV")).toEqual(["EU Ø100", "EV Ø100"]);
    expect(ticked({ material: "PVC", diameter: "Ø100" }, "Descente EP")).toEqual([]);
    // The qualifier wins over the label.
    expect(ticked({ network: "EV", material: "PVC", diameter: "Ø100" }, "Chute EU")).toEqual(["EV Ø100"]);
  });

  it("ticks nothing for a poste that names no network the application reads, even when its lines have one nature only", () => {
    expect(ticked({ material: "PVC", diameter: "Ø100" })).toEqual([]);
    expect(ticked({ material: "PVC", diameter: "Ø100" }, "Chute")).toEqual([]);
    expect(ticked({ material: "Fonte SMU", diameter: "Ø150" }, "Collecteur")).toEqual([]);
    // A rubric whose only PVC Ø100 lines are waste water: a label of another network, written in words the reader does
    // not know or with its code away from the head, never ticks them.
    const wasteOnly = rubricView(register()).lines!.filter((line) => line.nature === "EU");
    const tick = (label: string, network?: string) => defaultRubricKeys(wasteOnly, { network, material: "PVC", diameter: "Ø100" }, label);
    for (const label of ["Descente pluviale PVC Ø100", "Chute eaux pluviales PVC Ø100", "Chute PVC Ø100 EP", "Gaine VMC PVC Ø100",
      "Ventilation primaire PVC Ø100"]) expect(tick(label), label).toEqual([]);
    expect(tick("Chute EU PVC Ø100")).toHaveLength(1);
  });

  it("ticks nothing when the qualifier or the label spells the codes of several networks, « EU/EV » apart", () => {
    for (const label of ["Chute EU+EP PVC Ø100", "Chute EP/EU PVC Ø100", "Chute EP raccordée EU PVC Ø100", "Chute EU et EUG"]) {
      expect(ticked({ material: "PVC", diameter: "Ø100" }, label), label).toEqual([]);
    }
    expect(ticked({ network: "EU+EP", material: "PVC", diameter: "Ø100" })).toEqual([]);
    expect(ticked({ network: "EU, EP", material: "PVC", diameter: "Ø100" }, "Chute EU")).toEqual([]);
    expect(ticked({ network: "EU/EV", material: "PVC", diameter: "Ø100" })).toEqual(["EU Ø100", "EV Ø100"]);
    expect(ticked({ material: "PVC", diameter: "Ø100" }, "Chute EU/EV PVC Ø100")).toEqual(["EU Ø100", "EV Ø100"]);
  });

  it("says what the ticks matched, the network and where it was read included", () => {
    const said = (qualifiers: Parameters<typeof defaultRubricKeys>[1], label = "") => rubricDefaults(lines, qualifiers, label).matched;
    expect(said({ network: "EU", material: "PVC", diameter: "Ø100" })).toBe("PVC, Ø100, réseau EU");
    expect(said({ material: "PVC", diameter: "Ø100" }, "Chute EU PVC Ø100")).toBe("PVC, Ø100, réseau EU d’après le libellé du poste");
    expect(said({ material: "Fonte SMU", diameter: "Ø150" })).toBeNull();
    expect(said({ material: "PVC", diameter: "Ø100" })).toBeNull();
  });

  it("ticks nothing when nothing matches, or when the poste gives neither material nor diameter", () => {
    expect(ticked({ material: "Cuivre", diameter: "Ø100" })).toEqual([]);
    expect(ticked({ network: "EU" })).toEqual([]);
    expect(ticked({})).toEqual([]);
  });

  it("matches a nature outside the trade vocabulary by its code or its label", () => {
    expect(natureMatchesNetwork("VMC", "Ventilation")).toBe(true);
    expect(natureMatchesNetwork("VMC", "vmc")).toBe(true);
    expect(natureMatchesNetwork("GT", "gt")).toBe(true);
    expect(natureMatchesNetwork("EU", "EV")).toBe(false);
  });
});

describe("verticalPartFacts", () => {
  const stored = register();
  const factsFor = (natures: string[], measure: "length" | "slabs", unit: string, scope: RubricScope = { kind: "affaire" }) => {
    const view = rubricView(stored, scope);
    const keys = view.lines!.filter((line) => natures.includes(`${line.nature} ${line.diameter}`)).map((line) => line.key);
    return verticalPartFacts(view, rubricSelection(view.lines!, keys, measure), measure, unit);
  };

  it("gives the part the selection's exact figure, its unit, its scope, its lines and the rubric's two generations", () => {
    expect(factsFor(["EU Ø100", "EV Ø100"], "length", "ml")).toEqual({ measure: "length", quantity: 24.5, unit: "ml",
      scope: { kind: "all" }, verticals: 3, leftOut: 0, registerRevision: 7, stackRevision: 3, lines: [
        { nature: "EU", materialKey: "pvc", diameterKey: "ø:100", material: "PVC", diameter: "Ø100" },
        { nature: "EV", materialKey: "pvc", diameterKey: "ø:100", material: "PVC", diameter: "Ø100" }] });
    expect(factsFor(["EU Ø100"], "slabs", "u")).toMatchObject({ measure: "slabs", quantity: 6, unit: "u" });
    expect(factsFor([], "length", "ml")).toBeNull();
    // A unit that does not take the measure gives no part.
    expect(factsFor(["EU Ø100"], "length", "u")).toBeNull();
  });

  it("names a gaine by its identifier, number and label as read, and « hors gaine » apart", () => {
    expect(factsFor(["EU Ø100"], "length", "ml", { kind: "shaft", number: 2 })?.scope)
      .toEqual({ kind: "shaft", id: GT2, number: 2, label: "noyau nord" });
    expect(factsFor(["EU Ø100"], "length", "ml", { kind: "shaft", number: 1 })?.scope).toEqual({ kind: "shaft", id: GT1, number: 1, label: null });
    expect(factsFor(["EUG Ø150"], "length", "ml", { kind: "unshafted" })?.scope).toEqual({ kind: "outside" });
  });

  it("orders its lines by code points, as the database checks them, whatever the page's order", () => {
    const view = rubricView(register([vertical("EU", "5", null, run("RDC", "R+1", "Éternit", "Ø100")),
      vertical("EU", "6", null, run("RDC", "R+1", "zinc", "Ø100"))]));
    const facts = verticalPartFacts(view, rubricSelection(view.lines!, view.lines!.map((line) => line.key), "length"), "length", "ml")!;
    const triples = facts.lines.map((line) => [line.nature, line.materialKey, line.diameterKey]);
    expect(triples.map((triple) => JSON.stringify(triple))).toEqual([...triples].map((triple) => JSON.stringify(triple)).sort());
    expect(triples.slice(0, 5)).toEqual([["EU", "pvc", "ø:100"], ["EU", "zinc", "ø:100"], ["EU", "éternit", "ø:100"],
      ["EUG", "fontesmu", "ø:150"], ["EV", "pvc", "ø:100"]]);
  });

  it("comes back to the same lines and scope when the part is modified", () => {
    const facts = factsFor(["EU Ø100"], "length", "ml", { kind: "shaft", number: 2 })!;
    expect(verticalPartRubricScope(part(facts))).toEqual({ kind: "shaft", id: GT2, number: 2, label: "noyau nord" });
    const view = rubricView(stored, verticalPartRubricScope(part(facts)));
    expect(view.lines!.filter((line) => verticalPartKeys(part(facts)).includes(line.key)).map((line) => line.nature)).toEqual(["EU"]);
    expect(verticalPartRubricScope(part({ ...facts, scope: { kind: "all" } }))).toEqual({ kind: "affaire" });
    expect(verticalPartRubricScope(part({ ...facts, scope: { kind: "outside" } }))).toEqual({ kind: "unshafted" });
  });
});

describe("checkVerticalPart", () => {
  const stored = register();
  const partFor = (natures: string[], measure: "length" | "slabs", unit: string, scope: RubricScope = { kind: "affaire" }, from = stored) => {
    const view = rubricView(from, scope);
    const keys = view.lines!.filter((line) => natures.includes(`${line.nature} ${line.diameter}`)).map((line) => line.key);
    return part(verticalPartFacts(view, rubricSelection(view.lines!, keys, measure), measure, unit)!);
  };

  it("says equal while the rubric still gives the part, whatever its generation", () => {
    const stated = partFor(["EU Ø100", "EV Ø100"], "length", "ml");
    expect(checkInItsUnit(stated, stored)).toEqual({ kind: "equal", leftOut: 0 });
    expect(checkInItsUnit(stated, { ...stored, revision: 9 })).toEqual({ kind: "equal", leftOut: 0 });
  });

  it("gives the new figure and the part that would replace it once the rubric moved", () => {
    const stated = partFor(["EU Ø100", "EV Ø100"], "length", "ml");
    // A level corrected (R+3 two metres higher) and a column added.
    const moved = register([vertical("EU", "3", null, run("RDC", "R+1", "PVC", "Ø100"))], { revision: 8, stack_revision: 4,
      levels: levels.map((entry) => (entry.level === "R+3" ? { ...entry, altitude_m: 21 } : entry)) });
    expect(checkInItsUnit(stated, moved)).toEqual({ kind: "different", now: "31,50 ml", retained: "24,50 ml", leftOut: 0,
      facts: { measure: "length", quantity: 31.5, unit: "ml", scope: { kind: "all" }, lines: stated.lines, verticals: 4, leftOut: 0,
        registerRevision: 8, stackRevision: 4 } });
    // The poste spelt « ML » by a new list (same unit): the part to write is in the poste's spelling, the one the server compares.
    expect(checkVerticalPart(stated, moved, " ML ")).toMatchObject({ kind: "different", facts: { quantity: 31.5, unit: "ML" } });
  });

  it("compares slabs as whole numbers and a gaine's subtotal in its gaine", () => {
    expect(checkInItsUnit(partFor(["EU Ø100"], "slabs", "u"), stored)).toEqual({ kind: "equal", leftOut: 0 });
    expect(checkInItsUnit({ ...partFor(["EU Ø100"], "slabs", "u"), quantity: 5 }, stored))
      .toMatchObject({ kind: "different", now: "6 u", retained: "5 u" });
    expect(checkInItsUnit(partFor(["EU Ø100"], "length", "ml", { kind: "shaft", number: 2 }), stored)).toEqual({ kind: "equal", leftOut: 0 });
  });

  it("says plainly which lines or gaine are gone, with no figure", () => {
    const stated = partFor(["EU Ø100", "EUG Ø150"], "length", "ml");
    const without = { ...stored, verticals: stored.verticals.filter((entry) => entry.nature !== "EUG") };
    expect(checkInItsUnit(stated, without)).toEqual({ kind: "gone", missing: ["EUG Fonte SMU Ø150"], leftOut: 0 });
    const gaine = partFor(["EU Ø100"], "length", "ml", { kind: "shaft", number: 2 });
    expect(checkInItsUnit(gaine, { ...stored, shafts: stored.shafts.filter((shaft) => shaft.number !== 2),
      verticals: stored.verticals.filter((entry) => entry.shaft_id !== GT2) })).toEqual({ kind: "gaine", name: "GT 2 — noyau nord" });
  });

  it("finds a gaine by its identifier: another gaine that took its number is not it, the same one renamed or filled is", () => {
    const gaine = partFor(["EU Ø100"], "length", "ml", { kind: "shaft", number: 2 });
    // GT 2 « noyau nord » removed; a new GT 2, unlabelled, holds another EU PVC Ø100 column.
    const GT2B = id(303);
    const renumbered = { ...stored, revision: 8, shafts: [{ id: GT1, number: 1, label: null }, { id: GT2B, number: 2, label: null }],
      verticals: [...stored.verticals.filter((entry) => entry.shaft_id !== GT2), vertical("EU", "7", GT2B, run("RDC", "R+1", "PVC", "Ø100"))] };
    expect(checkInItsUnit(gaine, renumbered)).toEqual({ kind: "gaine", name: "GT 2 — noyau nord" });
    // The same gaine renamed and renumbered: still compared, and still equal.
    const renamed = { ...stored, revision: 8, shafts: [{ id: GT1, number: 1, label: null }, { id: GT2, number: 5, label: "noyau est" }] };
    expect(checkInItsUnit(gaine, renamed)).toEqual({ kind: "equal", leftOut: 0 });
    // The same gaine, a column added on the line: a new figure to take.
    const added = register([vertical("EU", "8", GT2, run("RDC", "R+1", "PVC", "Ø100"))], { revision: 8 });
    expect(checkInItsUnit(gaine, added)).toMatchObject({ kind: "different", now: "12,50 ml",
      facts: { scope: { kind: "shaft", id: GT2, number: 2, label: "noyau nord" }, verticals: 2 } });
  });

  it("compares nothing once the poste's unit is no longer the part's: it says the unit changed", () => {
    const stated = partFor(["EU Ø100"], "length", "ml");
    // The poste now in « m » (a new list): no figure, nothing to update, whatever the rubric.
    expect(checkVerticalPart(stated, stored, "m")).toEqual({ kind: "unit", part: "ml", poste: "m" });
    expect(checkVerticalPart(stated, { ...stored, revision: 9 }, " ML ")).toEqual({ kind: "equal", leftOut: 0 });
    expect(checkVerticalPart(stated, stored, null)).toEqual({ kind: "unit", part: "ml", poste: null });
    expect(checkVerticalPart(partFor(["EU Ø100"], "slabs", "u"), stored, "ml")).toEqual({ kind: "unit", part: "u", poste: "ml" });
  });

  it("carries the tronçons the lines now leave out, so the poste never takes a smaller figure unwarned", () => {
    const withThird = register([vertical("EU", "3", GT1, run("RDC", "R+1", "PVC", "Ø100"))]);
    const stated = partFor(["EU Ø100"], "length", "ml", { kind: "affaire" }, withThird);
    expect(stated.quantity).toBe(21.5);
    // R+3's altitude removed: EU.1 and EU.2 become « à compléter »; the line now gives 3 m and leaves out two tronçons.
    const lost = { ...withThird, stack_revision: 4, levels: levels.map((entry) => (entry.level === "R+3"
      ? { ...entry, altitude_m: null, altitude_nature: "unknown" as const, altitude_datum: null } : entry)) };
    expect(checkInItsUnit(stated, lost)).toMatchObject({ kind: "different", now: "3,00 ml", leftOut: 2 });
    // Set with a tronçon already left out: equal, and still said.
    expect(checkInItsUnit(partFor(["EV Ø125"], "length", "ml"), stored)).toEqual({ kind: "equal", leftOut: 1 });
  });

  it("finds a line in its own diameter family, never in another", () => {
    const families = register([vertical("EU", "3", GT1, run("RDC", "R+1", "PVC", "DN 100")),
      vertical("EU", "4", GT1, run("RDC", "R+1", "PVC", "100"))]);
    const nominal = partFor(["EU DN 100"], "length", "ml", { kind: "affaire" }, families);
    const bare = partFor(["EU 100"], "length", "ml", { kind: "affaire" }, families);
    expect([nominal.quantity, bare.quantity]).toEqual([3, 3]);
    const withoutNominal = { ...families, verticals: families.verticals.filter((entry) => entry.runs[0]!.diameter !== "DN 100") };
    expect(checkInItsUnit(nominal, withoutNominal)).toEqual({ kind: "gone", missing: ["EU PVC DN 100"], leftOut: 0 });
    const withoutBare = { ...families, verticals: families.verticals.filter((entry) => entry.runs[0]!.diameter !== "100") };
    expect(checkInItsUnit(bare, withoutBare)).toEqual({ kind: "gone", missing: ["EU PVC 100"], leftOut: 0 });
  });

  it("takes the rubric's figures to the centimetre: each tronçon rounded once, half up, then summed", () => {
    const rounded = register([vertical("EUG", "2", null, run("RDC", "R+1", "Fonte SMU", "Ø150"))],
      { levels: levels.map((entry) => (entry.level === "R+1" ? { ...entry, altitude_m: 13.005 } : entry)) });
    const stated = partFor(["EUG Ø150"], "length", "ml", { kind: "unshafted" }, rounded);
    expect(stated.quantity).toBe(6.02);
    expect(partFor(["EUG Ø150"], "length", "cm", { kind: "unshafted" }, rounded).quantity).toBe(602);
    expect(checkInItsUnit(stated, rounded)).toEqual({ kind: "equal", leftOut: 0 });
    expect(checkInItsUnit({ ...stated, quantity: 6.01 }, rounded)).toMatchObject({ kind: "different", now: "6,02 ml" });
  });

  it("compares nothing once the poste's unit no longer takes the part's measure", () => {
    expect(checkInItsUnit({ ...partFor(["EU Ø100"], "length", "ml"), unit: "u" }, stored)).toBeNull();
  });
});
