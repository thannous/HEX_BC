import { describe, expect, it } from "vitest";

import {
  editableRegister, registerQuantities, type StoredVertical, type StoredVerticalRegister, type StoredVerticalRun, type VerticalLevel,
} from "@/lib/takeoff/vertical-register";
import {
  checkRubricEntry, defaultRubricKeys, natureMatchesNetwork, posteVerticalMeasure, readRubricNote, rubricDefaults, rubricPrefill, rubricQuantity,
  rubricSelection, rubricView, writeRubricNote, type RubricNote, type RubricScope,
} from "@/lib/takeoff/vertical-register-poste";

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
    const notes = ef.map((line) => rubricPrefill(view, rubricSelection(view.lines!, [line.key], "length"), "length", "ml")!);
    expect(notes.map((entry) => entry.note)).toEqual([
      "Liaisons verticales · Hors gaine · EF «non précisé» Ø20 · 1 verticale · rubrique 7, niveaux 3",
      "Liaisons verticales · Hors gaine · EF — Ø20 · 1 verticale · rubrique 7, niveaux 3",
    ]);
    expect(notes.map((entry) => checkRubricEntry({ quantity: entry.value, unit: "ml", note: entry.note }, literal)))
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
    expect(view.scope).toEqual({ kind: "shaft", number: 2, label: "noyau nord" });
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

describe("the note", () => {
  const note = (changes: Partial<RubricNote> = {}): RubricNote => ({ measure: "length", scope: { kind: "affaire" },
    lines: [{ nature: "EU", material: "PVC", diameter: "Ø100" }, { nature: "EV", material: "PVC", diameter: "Ø100" }],
    verticals: 26, revision: 7, stackRevision: 3, ...changes });

  it("writes the lines, the verticals and both generations", () => {
    expect(writeRubricNote(note())).toEqual({ named: true,
      text: "Liaisons verticales · EU PVC Ø100 ; EV PVC Ø100 · 26 verticales · rubrique 7, niveaux 3" });
    expect(writeRubricNote(note({ measure: "slabs", scope: { kind: "shaft", number: 2 }, verticals: 1,
      lines: [{ nature: "EU", material: "", diameter: "Ø100" }] })).text)
      .toBe("Liaisons verticales (dalles traversées) · GT 2 · EU — Ø100 · 1 verticale · rubrique 7, niveaux 3");
  });

  it("names a gaine by its number and its label, the label always between « »", () => {
    expect(writeRubricNote(note({ scope: { kind: "shaft", number: 2, label: "noyau nord" } })).text)
      .toBe("Liaisons verticales · GT 2 «noyau nord» · EU PVC Ø100 ; EV PVC Ø100 · 26 verticales · rubrique 7, niveaux 3");
    // A line of a nature « GT » is never read as a gaine, labelled or not.
    const gtLine = note({ lines: [{ nature: "GT", material: "2", diameter: "«noyau nord»" }] });
    expect(readRubricNote(writeRubricNote(gtLine).text)).toEqual(gtLine);
  });

  it("reads back what it wrote: natures outside the base list, materials with spaces, diameters written several ways", () => {
    const cases: RubricNote[] = [
      note(),
      note({ measure: "slabs", scope: { kind: "unshafted" }, verticals: 1 }),
      note({ scope: { kind: "shaft", number: 12 }, revision: 0, stackRevision: 0 }),
      note({ scope: { kind: "shaft", number: 2, label: "noyau nord" } }),
      note({ scope: { kind: "shaft", number: 3, label: "A · B ; C «D» — E" }, lines: [{ nature: "GT", material: "2", diameter: "«x»" }] }),
      note({ scope: { kind: "shaft", number: 4, label: "—" }, measure: "slabs" }),
      note({ scope: { kind: "shaft", number: 5, label: "»" }, lines: { count: 3 } }),
      note({ lines: [
        { nature: "EUG", material: "Fonte SMU", diameter: "DN 150" },
        { nature: "GT", material: "1", diameter: "Ø100" },
        { nature: "X9", material: "PVC « CR »", diameter: "diam. 100" },
        { nature: "EP", material: "", diameter: "" },
        { nature: "EV", material: "—", diameter: "Ø 125 ; 2" },
        { nature: "EF", material: "—PE", diameter: "«16»" },
        { nature: "CS", material: "Acier · galva", diameter: "»" },
        { nature: "ECS", material: "Cu", diameter: "ø 22/1" },
        { nature: "EU", material: "PVC", diameter: "DN 100" },
        { nature: "EU", material: "PVC", diameter: "100" },
        { nature: "EU", material: "PVC", diameter: "∅100 mm" },
        { nature: "EU", material: "PVC", diameter: "diamètre 100" },
      ] }),
      note({ lines: { count: 40 } }),
      note({ lines: { count: 1 }, verticals: 1 }),
    ];
    for (const entry of cases) {
      const { text } = writeRubricNote(entry);
      expect(readRubricNote(text)).toEqual(entry);
    }
  });

  it("never passes the entry's note limit: names give way to their count, never cut", () => {
    const lines = Array.from({ length: 12 }, (_, index) => ({ nature: "EU", material: `Matériau à paroi composite ${index}`,
      diameter: `DN ${100 + index}` }));
    const written = writeRubricNote(note({ lines }));
    expect(written).toEqual({ named: false, text: "Liaisons verticales · 12 lignes · 26 verticales · rubrique 7, niveaux 3" });
    expect(readRubricNote(written.text)).toEqual(note({ lines: { count: 12 } }));
    const longest = Array.from({ length: 400 }, (_, index) => ({ nature: "ABCDEFGH", material: "M".repeat(60), diameter: `${index}`.padEnd(20, "D") }));
    expect([...writeRubricNote(note({ lines: longest, verticals: 400, revision: 2_147_483_647, stackRevision: 2_147_483_647,
      scope: { kind: "shaft", number: 999 } })).text].length).toBeLessThanOrEqual(500);
  });

  it("reads nothing from a note the member rewrote", () => {
    const { text } = writeRubricNote(note());
    for (const rewritten of [`${text} · vérifié sur coupe`, text.replace("26", "vingt-six"), text.replace(" ; ", ";"), `Relevé · ${text}`,
      "Liaisons verticales", "", null, "Liaisons verticales · EU PVC · 2 verticales · rubrique 1, niveaux 1",
      "Liaisons verticales · EU «PVC Ø100 · 2 verticales · rubrique 1, niveaux 1", text.replace("26 verticales", "1 verticales")]) {
      expect(readRubricNote(rewritten)).toBeNull();
    }
  });
});

describe("checkRubricEntry", () => {
  const stored = register();
  const prefillFor = (natures: string[], measure: "length" | "slabs", unit: string, scope: RubricScope = { kind: "affaire" }) => {
    const view = rubricView(stored, scope);
    const keys = view.lines!.filter((line) => natures.includes(`${line.nature} ${line.diameter}`)).map((line) => line.key);
    return rubricPrefill(view, rubricSelection(view.lines!, keys, measure), measure, unit)!;
  };

  it("prefills the selection's exact figure, the unit and the note", () => {
    expect(prefillFor(["EU Ø100", "EV Ø100"], "length", "ml")).toEqual({ quantity: "24,50", value: 24.5, unit: "ml", named: true,
      note: "Liaisons verticales · EU PVC Ø100 ; EV PVC Ø100 · 3 verticales · rubrique 7, niveaux 3" });
    expect(prefillFor(["EU Ø100"], "slabs", "u").quantity).toBe("6");
    expect(prefillFor([], "length", "ml")).toBeNull();
  });

  it("says equal while the rubric still gives the quantity retained, whatever its generation", () => {
    const { value, note } = prefillFor(["EU Ø100", "EV Ø100"], "length", "ml");
    expect(checkRubricEntry({ quantity: value, unit: "ml", note }, stored)).toEqual({ kind: "equal", leftOut: 0 });
    expect(checkRubricEntry({ quantity: value, unit: "ml", note }, { ...stored, revision: 9 })).toEqual({ kind: "equal", leftOut: 0 });
  });

  it("gives the new figure and the entry that replaces it once the rubric moved", () => {
    const { value, note } = prefillFor(["EU Ø100", "EV Ø100"], "length", "ml");
    // A level corrected (R+3 two metres higher) and a column added.
    const moved = register([vertical("EU", "3", null, run("RDC", "R+1", "PVC", "Ø100"))], { revision: 8, stack_revision: 4,
      levels: levels.map((entry) => (entry.level === "R+3" ? { ...entry, altitude_m: 21 } : entry)) });
    const check = checkRubricEntry({ quantity: value, unit: "ml", note }, moved);
    expect(check).toEqual({ kind: "different", now: "31,50 ml", retained: "24,50 ml", prefill: { quantity: "31,50", value: 31.5, unit: "ml",
      named: true, note: "Liaisons verticales · EU PVC Ø100 ; EV PVC Ø100 · 4 verticales · rubrique 8, niveaux 4" }, leftOut: 0 });
    // A quantity the member changed in the entry, the note kept: compared as retained.
    expect(checkRubricEntry({ quantity: 20, unit: "ml", note }, stored)).toMatchObject({ kind: "different", retained: "20,00 ml" });
  });

  it("compares slabs as whole numbers and a gaine's subtotal in its gaine", () => {
    const slabs = prefillFor(["EU Ø100"], "slabs", "u");
    expect(checkRubricEntry({ quantity: 6, unit: "u", note: slabs.note }, stored)).toEqual({ kind: "equal", leftOut: 0 });
    expect(checkRubricEntry({ quantity: 5, unit: "u", note: slabs.note }, stored)).toMatchObject({ kind: "different", now: "6 u", retained: "5 u" });
    const gaine = prefillFor(["EU Ø100"], "length", "ml", { kind: "shaft", number: 2 });
    // A gaine's lines show the rubric's first spelling, as its subtotals do.
    expect(gaine.note).toBe("Liaisons verticales · GT 2 «noyau nord» · EU PVC Ø100 · 1 verticale · rubrique 7, niveaux 3");
    expect(checkRubricEntry({ quantity: 9.5, unit: "ml", note: gaine.note }, stored)).toEqual({ kind: "equal", leftOut: 0 });
  });

  it("says plainly which lines or gaine are gone, with no figure", () => {
    const { value, note } = prefillFor(["EU Ø100", "EUG Ø150"], "length", "ml");
    const without = { ...stored, verticals: stored.verticals.filter((entry) => entry.nature !== "EUG") };
    expect(checkRubricEntry({ quantity: value, unit: "ml", note }, without)).toEqual({ kind: "gone", missing: ["EUG Fonte SMU Ø150"] });
    const gaine = prefillFor(["EU Ø100"], "length", "ml", { kind: "shaft", number: 2 });
    expect(checkRubricEntry({ quantity: 9.5, unit: "ml", note: gaine.note }, { ...stored, shafts: stored.shafts.filter((shaft) => shaft.number !== 2),
      verticals: stored.verticals.filter((entry) => entry.shaft_id !== GT2) })).toEqual({ kind: "gaine", name: "GT 2 — noyau nord" });
  });

  it("never compares a gaine's note with another gaine that took its number, nor with a gaine whose verticals changed", () => {
    const gaine = prefillFor(["EU Ø100"], "length", "ml", { kind: "shaft", number: 2 });
    // GT 2 « noyau nord » removed; a new GT 2, unlabelled, holds another EU PVC Ø100 column.
    const GT2B = id(303);
    const renumbered = { ...stored, revision: 8, shafts: [{ id: GT1, number: 1, label: null }, { id: GT2B, number: 2, label: null }],
      verticals: [...stored.verticals.filter((entry) => entry.shaft_id !== GT2), vertical("EU", "7", GT2B, run("RDC", "R+1", "PVC", "Ø100"))] };
    expect(checkRubricEntry({ quantity: 9.5, unit: "ml", note: gaine.note }, renumbered)).toEqual({ kind: "gaine", name: "GT 2 — noyau nord" });
    // The same GT 2 « noyau nord », a column added on the line: not the selection the note counted.
    const added = register([vertical("EU", "8", GT2, run("RDC", "R+1", "PVC", "Ø100"))], { revision: 8 });
    expect(checkRubricEntry({ quantity: 9.5, unit: "ml", note: gaine.note }, added)).toEqual({ kind: "gaine", name: "GT 2 — noyau nord" });
    // The same gaine, its line moved by a level: compared as any note.
    const moved = register([], { revision: 8, stack_revision: 4, levels: levels.map((entry) => (entry.level === "R+3" ? { ...entry, altitude_m: 21 } : entry)) });
    expect(checkRubricEntry({ quantity: 9.5, unit: "ml", note: gaine.note }, moved)).toMatchObject({ kind: "different", now: "11,50 ml" });
  });

  it("carries the tronçons the lines now leave out, so the poste never takes a smaller figure unwarned", () => {
    const withThird = register([vertical("EU", "3", GT1, run("RDC", "R+1", "PVC", "Ø100"))]);
    const view = rubricView(withThird);
    const eu = view.lines!.filter((line) => line.nature === "EU").map((line) => line.key);
    const retained = rubricPrefill(view, rubricSelection(view.lines!, eu, "length"), "length", "ml")!;
    expect(retained.value).toBe(21.5);
    // R+3's altitude removed: EU.1 and EU.2 become « à compléter »; the line now gives 3 m and leaves out two tronçons.
    const lost = { ...withThird, stack_revision: 4, levels: levels.map((entry) => (entry.level === "R+3"
      ? { ...entry, altitude_m: null, altitude_nature: "unknown" as const, altitude_datum: null } : entry)) };
    expect(checkRubricEntry({ quantity: 21.5, unit: "ml", note: retained.note }, lost)).toMatchObject({ kind: "different", now: "3,00 ml", leftOut: 2 });
    // Retained with a tronçon already left out: equal, and still said.
    const ev125 = prefillFor(["EV Ø125"], "length", "ml");
    expect(checkRubricEntry({ quantity: ev125.value, unit: "ml", note: ev125.note }, stored)).toEqual({ kind: "equal", leftOut: 1 });
  });

  it("finds a line written back from the note in its own family, never in another", () => {
    const families = register([vertical("EU", "3", GT1, run("RDC", "R+1", "PVC", "DN 100")),
      vertical("EU", "4", GT1, run("RDC", "R+1", "PVC", "100"))]);
    const prefill = (diameter: string) => {
      const view = rubricView(families);
      return rubricPrefill(view, rubricSelection(view.lines!, view.lines!.filter((line) => line.nature === "EU" && line.diameter === diameter)
        .map((line) => line.key), "length"), "length", "ml")!;
    };
    const nominal = prefill("DN 100"), bare = prefill("100"), outside = prefill("Ø100");
    expect([nominal.value, bare.value, outside.value]).toEqual([3, 3, 18.5]);
    expect(nominal.note).toBe("Liaisons verticales · EU PVC «DN 100» · 1 verticale · rubrique 7, niveaux 3");
    expect(bare.note).toBe("Liaisons verticales · EU PVC 100 · 1 verticale · rubrique 7, niveaux 3");
    for (const entry of [nominal, bare, outside]) {
      expect(checkRubricEntry({ quantity: entry.value, unit: "ml", note: entry.note }, families)).toEqual({ kind: "equal", leftOut: 0 });
    }
    // The nominal size gone: said gone, though an outside diameter and a bare number of the same figure remain.
    const withoutNominal = { ...families, verticals: families.verticals.filter((entry) => entry.runs[0]!.diameter !== "DN 100") };
    expect(checkRubricEntry({ quantity: 3, unit: "ml", note: nominal.note }, withoutNominal)).toEqual({ kind: "gone", missing: ["EU PVC DN 100"] });
    // A note naming the bare number never takes the outside diameter's length.
    const withoutBare = { ...families, verticals: families.verticals.filter((entry) => entry.runs[0]!.diameter !== "100") };
    expect(checkRubricEntry({ quantity: 3, unit: "ml", note: bare.note }, withoutBare)).toEqual({ kind: "gone", missing: ["EU PVC 100"] });
  });

  it("takes the rubric's figures to the centimetre: each tronçon rounded once, half up, then summed", () => {
    // R+1 at 13,005: each RDC → R+1 tronçon is 3,005 m, shown 3,01; two of them make 6,02 on the page, never 6,01.
    const rounded = register([vertical("EUG", "2", null, run("RDC", "R+1", "Fonte SMU", "Ø150"))],
      { levels: levels.map((entry) => (entry.level === "R+1" ? { ...entry, altitude_m: 13.005 } : entry)) });
    const view = rubricView(rounded, { kind: "unshafted" });
    expect(view.lines!.map((line) => [line.nature, line.length_m])).toEqual([["EUG", 6.02]]);
    const selection = rubricSelection(view.lines!, view.lines!.map((line) => line.key), "length");
    expect(selection.total).toBe(6.02);
    const entry = rubricPrefill(view, selection, "length", "ml")!;
    expect([entry.quantity, entry.value]).toEqual(["6,02", 6.02]);
    expect(rubricPrefill(view, selection, "length", "cm")!.value).toBe(602);
    expect(checkRubricEntry({ quantity: 6.02, unit: "ml", note: entry.note }, rounded)).toEqual({ kind: "equal", leftOut: 0 });
    expect(checkRubricEntry({ quantity: 6.01, unit: "ml", note: entry.note }, rounded)).toMatchObject({ kind: "different", now: "6,02 ml" });
  });

  it("compares nothing for a rewritten note, a unit that no longer takes the measure, or lines only counted", () => {
    const { value, note } = prefillFor(["EU Ø100"], "length", "ml");
    expect(checkRubricEntry({ quantity: value, unit: "ml", note: `${note} (vérifié)` }, stored)).toBeNull();
    expect(checkRubricEntry({ quantity: value, unit: "ml", note: null }, stored)).toBeNull();
    expect(checkRubricEntry({ quantity: value, unit: "u", note }, stored)).toBeNull();
    expect(checkRubricEntry({ quantity: 1, unit: "ml", note: "Liaisons verticales · 30 lignes · 90 verticales · rubrique 7, niveaux 3" }, stored))
      .toEqual({ kind: "unnamed", lines: 30 });
  });
});
