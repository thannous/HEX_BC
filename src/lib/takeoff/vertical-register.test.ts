import { describe, expect, it } from "vitest";

import {
  addRun, addVertical, duplicateVertical, editableRegister, nextVerticalNumber, nextVerticalNumbers, proposedRun, registerTableText, runCalculation,
  seriesLabel, spellingKey, usedSpellings, verticalSeriesNames, normalizeVerticalNature, normalizeVerticalNumber, parseVerticalMetres,
  refusedRoutes, registerPayloadBytes, registerQuantities, removeShaft, storedRoutes, VERTICAL_PAYLOAD_MAX_BYTES, runQuantities, setRunEnd, toRegisterPayload, verticalGroups, verticalNatureLabel, verticalRegisterIssues,
  verticalRouteIssue, type EditableRegister, type EditableRun, type StoredVerticalRegister, type VerticalLevel,
} from "@/lib/takeoff/vertical-register";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** A fictional stack: SS1 (brut), RDC, R+1, R+2 and the roof in NGF; R+3 with no altitude; a building B apart. */
const levels: VerticalLevel[] = [
  { id: id(1), building: "", level: "SS1", rank: 0, altitude_m: 28.40, altitude_nature: "brut", altitude_datum: "NGF" },
  { id: id(2), building: "", level: "RDC", rank: 1, altitude_m: 31.20, altitude_nature: "fini", altitude_datum: "NGF" },
  { id: id(3), building: "", level: "R+1", rank: 2, altitude_m: 34.35, altitude_nature: "fini", altitude_datum: "NGF" },
  { id: id(4), building: "", level: "R+2", rank: 3, altitude_m: 37.50, altitude_nature: "fini", altitude_datum: "NGF" },
  { id: id(5), building: "", level: "R+3", rank: 4, altitude_m: null, altitude_nature: "unknown", altitude_datum: null },
  { id: id(6), building: "", level: "TOITURE", rank: 5, altitude_m: 43.80, altitude_nature: "fini", altitude_datum: "local" },
  { id: id(7), building: "B", level: "RDC", rank: 0, altitude_m: 31.50, altitude_nature: "fini", altitude_datum: "NGF" },
];
const byId = new Map(levels.map((level) => [level.id, level]));
const level = (name: string) => levels.find((entry) => entry.level === name && entry.building === "") as VerticalLevel;
const end = (name: string) => ({ level_id: level(name).id, label: name });
const removed = (label: string) => ({ level_id: null, label });
const none = { level_id: null, label: null };

function run(bottom: EditableRun["bottom"], top: EditableRun["top"], extra: Partial<EditableRun> = {}): EditableRun {
  return { key: `run-${Math.random()}`, id: null, bottom, top, crosses_top_slab: true, typed_height_m: null, extra_length_m: 0, extra_note: "",
    material: "PVC", diameter: "100", ...extra };
}

describe("runQuantities", () => {
  it("takes the height from the two altitudes and adds the complement", () => {
    expect(runQuantities(run(end("RDC"), end("R+2"), { extra_length_m: 0.5 }), byId)).toEqual({
      height: { value: 6.3, mm: 6300, typed: false, hint: null }, length_cm: 680, length: 6.8, slabs: 2, missing: [] });
  });

  it("computes across finished and raw levels, with a hint", () => {
    expect(runQuantities(run(end("SS1"), end("RDC")), byId).height).toEqual({ value: 2.8, mm: 2800, typed: false,
      hint: "natures différentes (fini au-dessus, brut au-dessous)" });
  });

  it("never guesses: an unknown altitude or another datum leaves the height to complete", () => {
    expect(runQuantities(run(end("R+2"), end("R+3")), byId)).toMatchObject({ height: null, length: null, slabs: 1, missing: ["altitude inconnue"] });
    expect(runQuantities(run(end("R+2"), end("TOITURE")), byId)).toMatchObject({ height: null, slabs: 2, missing: ["référentiels différents"] });
    expect(runQuantities(run(none, end("R+1")), byId)).toMatchObject({ height: null, slabs: null, missing: ["niveau bas à choisir"] });
  });

  it("counts a typed height at once when the ends were never chosen, as typed", () => {
    expect(runQuantities(run(none, none, { typed_height_m: 2.8, extra_length_m: 1.2 }), byId)).toEqual({
      height: { value: 2.8, mm: 2800, typed: true, hint: null }, length_cm: 400, length: 4, slabs: null, missing: [] });
  });

  it("keeps a typed height but leaves the length to complete once a linked end is removed", () => {
    const quantities = runQuantities(run(removed("R+1"), end("R+2"), { typed_height_m: 3.15 }), byId);
    expect(quantities).toEqual({ height: null, length_cm: null, length: null, slabs: null, missing: ["niveau retiré : R+1"] });
  });

  it("says a removed level by its label", () => {
    expect(runQuantities(run(end("RDC"), removed("R+4")), byId).missing).toEqual(["niveau retiré : R+4"]);
  });

  it("counts one slab less when the tronçon stops under the upper slab; zero is a result", () => {
    expect(runQuantities(run(end("RDC"), end("R+2"), { crosses_top_slab: false }), byId).slabs).toBe(1);
    expect(runQuantities(run(end("RDC"), end("R+1"), { crosses_top_slab: false }), byId).slabs).toBe(0);
  });

  it("counts no slab between two buildings", () => {
    expect(runQuantities(run({ level_id: id(7), label: "RDC" }, end("R+1")), byId)).toMatchObject({ height: null, slabs: null,
      missing: ["niveaux de deux bâtiments"] });
  });
});

describe("lengths to the centimetre", () => {
  // Altitudes whose half-centimetre falls on a binary-float edge: 2.005 − 1 is 1.00499… in floating point.
  const edges: VerticalLevel[] = [
    { id: id(81), building: "", level: "N0", rank: 0, altitude_m: 1, altitude_nature: "fini", altitude_datum: "NGF" },
    { id: id(82), building: "", level: "N1", rank: 1, altitude_m: 2.005, altitude_nature: "fini", altitude_datum: "NGF" },
    { id: id(83), building: "", level: "N2", rank: 2, altitude_m: 10.075, altitude_nature: "fini", altitude_datum: "NGF" },
  ];
  const edgeById = new Map(edges.map((entry) => [entry.id, entry]));
  const at = (name: string) => { const found = edges.find((entry) => entry.level === name)!; return { level_id: found.id, label: name }; };

  it("rounds each tronçon once, half up, from whole millimetres", () => {
    expect(runQuantities(run(at("N0"), at("N1")), edgeById)).toMatchObject({ height: { mm: 1005 }, length_cm: 101, length: 1.01 });
    expect(runQuantities(run(at("N1"), at("N2")), edgeById)).toMatchObject({ height: { mm: 8070 }, length_cm: 807 });
    expect(runQuantities(run(at("N0"), at("N2")), edgeById)).toMatchObject({ height: { mm: 9075 }, length_cm: 908 });
    expect(runQuantities(run(at("N0"), at("N1"), { extra_length_m: 0.29 }), edgeById)).toMatchObject({ length_cm: 130 });
    expect(runQuantities(run(none, none, { typed_height_m: 1.15, extra_length_m: 0.29 }), edgeById)).toMatchObject({ length_cm: 144, length: 1.44 });
  });

  it("shows the millimetre of the height, and the rounded length the totals add", () => {
    const entry = run(at("N0"), at("N1"));
    expect(runCalculation(entry, edgeById, runQuantities(entry, edgeById))).toBe("N1 (2,005) − N0 (1,00) = 1,005, soit 1,01 m");
  });

  it("adds the rounded lengths: three tronçons of 1,01 make 3,03, never 3,02", () => {
    const register: EditableRegister = { shafts: [], verticals: [1, 2, 3].map((number) => ({ key: `v${number}`, id: null, nature: "EU", number: String(number),
      shaft: null, note: "", runs: [run(at("N0"), at("N1"))] })) };
    const totals = registerQuantities(register, edges);
    expect(totals.lines).toMatchObject([{ verticals: 3, length_m: 3.03 }]);
    expect(registerTableText(register, edges).split("\n")[2]).toBe("EU\tPVC\t100\t3\t3,03\t3\t0\t0");
  });
});

describe("refusedRoutes", () => {
  const stored = (runs: EditableRun[]) => ({ key: id(90), id: id(90), nature: "EU", number: "1", shaft: null, note: "", runs });

  it("names a new or changed invalid route, and lets an unchanged one the stack made invalid save back", () => {
    const before: EditableRegister = { shafts: [], verticals: [stored([run(end("R+1"), end("RDC"))])] };
    const routes = storedRoutes(before);
    expect(refusedRoutes(before, levels, routes)).toEqual(new Map());
    const changed = { shafts: [], verticals: [stored([run(end("R+2"), end("RDC"))])] };
    expect(refusedRoutes(changed, levels, routes)).toEqual(new Map([[id(90), "tronçon descendant"]]));
    const added: EditableRegister = { shafts: [], verticals: [...before.verticals,
      { key: "new", id: null, nature: "EU", number: "2", shaft: null, note: "", runs: [run(end("RDC"), end("R+2")), run(end("R+1"), end("R+3"))] },
      { key: "two", id: null, nature: "EU", number: "3", shaft: null, note: "", runs: [run(end("RDC"), none), run({ level_id: id(7), label: "RDC" }, none)] },
      { key: "fine", id: null, nature: "EU", number: "4", shaft: null, note: "", runs: [run(end("RDC"), end("R+1"))] }] };
    expect(refusedRoutes(added, levels, routes)).toEqual(new Map([["new", "tronçons qui se chevauchent"], ["two", "tracé sur deux bâtiments"]]));
  });

  it("compares the levels only: a note, a height or a material changed keeps a stored route saved back", () => {
    const before: EditableRegister = { shafts: [], verticals: [stored([run(end("R+1"), end("RDC"))])] };
    const edited = { shafts: [], verticals: [stored([run(end("R+1"), end("RDC"), { material: "Fonte", typed_height_m: 3, extra_length_m: 0.4 })])] };
    expect(refusedRoutes(edited, levels, storedRoutes(before))).toEqual(new Map());
  });
});

describe("verticalRouteIssue", () => {
  it("accepts runs sharing a level and flags a run going down, an overlap and two buildings", () => {
    expect(verticalRouteIssue([run(end("SS1"), end("RDC")), run(end("RDC"), end("R+2"))], byId)).toBeNull();
    expect(verticalRouteIssue([run(end("R+2"), end("RDC"))], byId)).toBe("tronçon descendant");
    expect(verticalRouteIssue([run(end("RDC"), end("R+2")), run(end("R+1"), end("R+3"))], byId)).toBe("tronçons qui se chevauchent");
    expect(verticalRouteIssue([run(end("RDC"), none), run({ level_id: id(7), label: "RDC" }, none)], byId)).toBe("tracé sur deux bâtiments");
  });

  it("ignores ends not chosen or removed", () => {
    expect(verticalRouteIssue([run(none, end("R+1")), run(removed("R+4"), end("R+2"))], byId)).toBeNull();
  });
});

describe("registerQuantities", () => {
  const register: EditableRegister = {
    shafts: [{ key: "s1", id: null, number: 1, label: "" }],
    verticals: [
      { key: "eu1", id: null, nature: "EU", number: "1", shaft: 1, note: "", runs: [run(end("SS1"), end("RDC")), run(end("RDC"), end("R+2"), { diameter: "125" })] },
      { key: "eu2", id: null, nature: "EU", number: "2", shaft: 1, note: "", runs: [run(end("RDC"), end("R+1")), run(end("R+2"), end("R+3"))] },
      { key: "ep1", id: null, nature: "EP", number: "1", shaft: null, note: "", runs: [run(end("R+1"), end("RDC"), { typed_height_m: 3 })] },
    ],
  };

  it("gives one line per nature, material and diameter with its verticals, length and slabs, stating what each leaves out", () => {
    const totals = registerQuantities(register, levels);
    const eu100 = { key: '["EU","pvc","100"]', nature: "EU", material: "PVC", diameter: "100", verticals: 2, length_m: 5.95, slabs: 3, left_out_of_length: 1, left_out_of_slabs: 0 };
    const eu125 = { key: '["EU","pvc","125"]', nature: "EU", material: "PVC", diameter: "125", verticals: 1, length_m: 6.3, slabs: 2, left_out_of_length: 0, left_out_of_slabs: 0 };
    const ep100 = { key: '["EP","pvc","100"]', nature: "EP", material: "PVC", diameter: "100", verticals: 1, length_m: 0, slabs: 0, left_out_of_length: 1, left_out_of_slabs: 1 };
    expect(totals.lines).toEqual([eu100, eu125, ep100]);
    expect(totals.groups.map(({ shaft, lines }) => [shaft?.number ?? null, lines])).toEqual([[1, [eu100, eu125]], [null, [ep100]]]);
    expect([totals.left_out_of_lengths, totals.left_out_of_slabs]).toEqual([2, 1]);
  });

  it("sums a line over several gaines for the affaire, each gaine keeping its subtotal", () => {
    const split = { ...register, shafts: [...register.shafts, { key: "s2", id: null, number: 2, label: "" }],
      verticals: register.verticals.map((vertical) => vertical.key === "eu2" ? { ...vertical, shaft: 2 } : vertical) };
    const totals = registerQuantities(split, levels);
    expect(totals.lines[0]).toMatchObject({ diameter: "100", verticals: 2, length_m: 5.95 });
    expect(totals.groups.map(({ shaft, lines }) => [shaft?.number ?? null, lines.map((line) => [line.diameter, line.verticals, line.length_m])]))
      .toEqual([[1, [["100", 1, 2.8], ["125", 1, 6.3]]], [2, [["100", 1, 3.15]]], [null, [["100", 1, 0]]]]);
  });

  it("groups spellings within a diameter family only: « Ø », « DN » and a bare number stay apart, shown as first entered", () => {
    const spelled = { shafts: [], verticals: [
      { key: "a", id: null, nature: "EU", number: "1", shaft: null, note: "", runs: [run(end("RDC"), end("R+1"), { material: "PVC", diameter: "Ø100" })] },
      { key: "b", id: null, nature: "EU", number: "2", shaft: null, note: "", runs: [run(end("RDC"), end("R+1"), { material: "pvc ", diameter: "diam. 100 mm" })] },
      { key: "c", id: null, nature: "EU", number: "3", shaft: null, note: "", runs: [run(end("RDC"), end("R+1"), { material: "P V C", diameter: "DN 100" })] },
      { key: "d", id: null, nature: "EU", number: "4", shaft: null, note: "", runs: [run(end("RDC"), end("R+1"), { material: "PVC", diameter: "dn100" })] },
      { key: "e", id: null, nature: "EU", number: "5", shaft: null, note: "", runs: [run(end("RDC"), end("R+1"), { material: "PVC", diameter: "100 mm" })] },
      { key: "f", id: null, nature: "EU", number: "6", shaft: null, note: "", runs: [run(end("RDC"), end("R+1"), { material: "Fonte", diameter: "100" })] },
    ] };
    expect(registerQuantities(spelled, levels).lines.map((line) => [line.material, line.diameter, line.verticals, line.length_m])).toEqual([
      ["Fonte", "100 mm", 1, 3.15], ["PVC", "100 mm", 1, 3.15], ["PVC", "DN 100", 2, 6.3], ["PVC", "Ø100", 2, 6.3]]);
    expect(usedSpellings(spelled, "diameter")).toEqual(["Ø100", "DN 100", "100 mm"]);
    expect(usedSpellings(spelled, "material")).toEqual(["PVC", "Fonte"]);
    const key = (text: string) => spellingKey(text, "diameter");
    expect(new Set(["Ø125", "ø 125", "⌀125", "∅ 125 mm", "diam.125", "Diam 125", "diamètre 125", "DIAMÈTRE 125MM", "diametre 125"].map(key))).toEqual(new Set(["ø:125"]));
    expect(new Set(["DN125", " dn 125 ", "DN 125 mm"].map(key))).toEqual(new Set(["dn:125"]));
    expect(new Set(["125", "125 mm", "125MM"].map(key))).toEqual(new Set(["125"]));
    expect(spellingKey("DN", "material")).toBe("dn");
    expect(spellingKey("Fonte SMU", "material")).toBe(spellingKey(" fonte  smu", "material"));
    expect(spellingKey("PVC mm", "material")).not.toBe(spellingKey("PVC", "material"));
  });

  // A line is keyed by its nature and spelling keys as a structured triple, never joined with « | »: a material holding the
  // separator would otherwise merge two lines (lot 2c; the review of PR 1156).
  it("keeps apart two lines a « | » join would merge", () => {
    const piped = { shafts: [], verticals: [
      { key: "a", id: null, nature: "EU", number: "1", shaft: null, note: "", runs: [run(end("RDC"), end("R+1"), { material: "a|b", diameter: "" })] },
      { key: "b", id: null, nature: "EU", number: "2", shaft: null, note: "", runs: [run(end("RDC"), end("R+1"), { material: "a", diameter: "b|" })] },
    ] };
    const lines = registerQuantities(piped, levels).lines;
    expect(lines.map((line) => [line.material, line.diameter, line.verticals])).toEqual([["a", "b|", 1], ["a|b", "non précisé", 1]]);
    expect(new Set(lines.map((line) => line.key)).size).toBe(2);
  });

  it("leaves a route the stack made invalid out of every total, even with a typed height", () => {
    expect(registerQuantities(register, levels).verticals.get("ep1")).toMatchObject({ route: "tronçon descendant" });
  });

  it("names a material or diameter not given « non précisé »", () => {
    const totals = registerQuantities({ shafts: [], verticals: [{ key: "cs", id: null, nature: "CS", number: "B1", shaft: null, note: "",
      runs: [run(end("RDC"), end("R+1"), { material: "", diameter: " " })] }] }, levels);
    expect(totals.lines).toEqual([{ key: '["CS","",""]', nature: "CS", material: "non précisé", diameter: "non précisé", verticals: 1, length_m: 3.15, slabs: 1,
      left_out_of_length: 0, left_out_of_slabs: 0 }]);
  });
});

describe("naming", () => {
  it("knows the base list and accepts another code", () => {
    expect(verticalNatureLabel("EU")).toBe("Eaux usées");
    expect(verticalNatureLabel("CS")).toBe("Colonne sèche");
    expect(verticalNatureLabel("GZ")).toBeNull();
    expect(normalizeVerticalNature(" gz ")).toBe("GZ");
    expect(normalizeVerticalNature("1EU")).toBeNull();
    expect(normalizeVerticalNumber("b1")).toBe("B1");
    expect(normalizeVerticalNumber("1.2")).toBeNull();
  });

  it("proposes one more than the highest number in digits of the nature", () => {
    const verticals = [{ nature: "EU", number: "1" }, { nature: "EU", number: "4" }, { nature: "EU", number: "B1" }, { nature: "EP", number: "9" }];
    expect(nextVerticalNumber(verticals, "EU")).toBe("5");
    expect(nextVerticalNumber(verticals, "CS")).toBe("1");
  });
});

describe("editing", () => {
  const empty: EditableRegister = { shafts: [], verticals: [] };

  it("adds a vertical with the proposed number, in a new gaine, with one tronçon to fill", () => {
    const next = addVertical(addVertical(empty, { nature: "eu", number: "", shaft: "new" }), { nature: "EU", number: "", shaft: null });
    expect(next.shafts.map((shaft) => shaft.number)).toEqual([1]);
    expect(next.verticals.map((vertical) => [vertical.nature, vertical.number, vertical.shaft, vertical.runs.length])).toEqual([["EU", "1", 1, 1], ["EU", "2", null, 1]]);
    expect(() => addVertical(next, { nature: "EU", number: "2", shaft: null })).toThrow("La liaison EU.2 existe déjà.");
    expect(() => addVertical(next, { nature: "eaux usées", number: "", shaft: null })).toThrow(RangeError);
  });

  it("starts a new tronçon where the last one ends", () => {
    const vertical = { key: "v", id: null, nature: "EU", number: "1", shaft: null, note: "", runs: [run(end("RDC"), end("R+2"))] };
    const next = addRun(vertical);
    expect(next.runs[1]).toMatchObject({ bottom: end("R+2"), top: none, material: "PVC", diameter: "100", id: null });
    expect(setRunEnd(next.runs[1], "top", level("R+3")).top).toEqual(end("R+3"));
  });

  it("keeps the verticals of a gaine removed, out of any gaine", () => {
    const register = addVertical(empty, { nature: "EU", number: "", shaft: "new" });
    expect(removeShaft(register, 1)).toMatchObject({ shafts: [], verticals: [{ shaft: null }] });
  });

  it("groups by gaine, then out of any", () => {
    const register = addVertical(addVertical(addVertical(empty, { nature: "EP", number: "", shaft: null }), { nature: "EU", number: "", shaft: "new" }),
      { nature: "EU", number: "", shaft: "new" });
    expect(verticalGroups(register).map(({ shaft, verticals }) => [shaft?.number ?? null, verticals.map((vertical) => vertical.number + vertical.nature)]))
      .toEqual([[1, ["1EU"]], [2, ["2EU"]], [null, ["1EP"]]]);
  });

  it("says what the writer would refuse", () => {
    const register = addVertical(empty, { nature: "EU", number: "", shaft: null });
    const twice = { ...register, verticals: [...register.verticals, { ...register.verticals[0], key: "copy" }] };
    expect(verticalRegisterIssues(twice)).toEqual(["La liaison EU.1 apparaît deux fois."]);
  });

  it("reads metres with a comma, at most two decimals, within bounds", () => {
    expect(parseVerticalMetres("2,80", { min: 0, max: 999, exclusiveMin: true })).toBe(2.8);
    expect(parseVerticalMetres("0", { min: 0, max: 999, exclusiveMin: true })).toBeNull();
    expect(parseVerticalMetres("0", { min: 0, max: 999 })).toBe(0);
    expect(parseVerticalMetres("2,805", { min: 0, max: 999 })).toBeNull();
    expect(parseVerticalMetres("1000", { min: 0, max: 999 })).toBeNull();
  });
});

describe("adding in series and duplicating", () => {
  const empty: EditableRegister = { shafts: [], verticals: [] };
  const withEu = addVertical(addVertical(empty, { nature: "EU", number: "", shaft: null }), { nature: "EU", number: "3", shaft: null });

  it("names a series with the next free numbers, as the screen announces it", () => {
    expect(nextVerticalNumbers([{ nature: "EU", number: "1" }, { nature: "EU", number: "3" }, { nature: "EP", number: "7" }], "EU", 3)).toEqual(["4", "5", "6"]);
    const names = verticalSeriesNames(withEu, { nature: "eu", number: "", count: 6 });
    expect(seriesLabel(names)).toBe("EU.4 à EU.9");
    expect(seriesLabel(verticalSeriesNames(withEu, { nature: "EP", number: "", count: 1 }))).toBe("EP.1");
    expect(() => verticalSeriesNames(withEu, { nature: "EU", number: "", count: 31 })).toThrow("Ajoutez de 1 à 30 liaisons à la fois.");
    expect(() => verticalSeriesNames(withEu, { nature: "EU", number: "", count: 0 })).toThrow(RangeError);
  });

  it("adds a series in the same gaine with the same proposed tronçon, from the lowest to the highest level of the building", () => {
    const added = addVertical(withEu, { nature: "EU", number: "", shaft: "new", count: 3, levels, building: "" });
    const series = added.verticals.slice(2);
    expect(series.map((vertical) => [vertical.number, vertical.shaft])).toEqual([["4", 1], ["5", 1], ["6", 1]]);
    for (const vertical of series) expect(vertical.runs).toEqual([expect.objectContaining({ bottom: end("SS1"), top: end("TOITURE"), id: null })]);
    expect(new Set(series.flatMap((vertical) => [vertical.key, vertical.runs[0].key])).size).toBe(6);
    expect(added.shafts).toHaveLength(1);
  });

  it("proposes the tronçon in the building asked, and nothing when it has a single level", () => {
    expect(proposedRun(levels, "B")).toMatchObject({ bottom: none, top: none });
    const twoBuildings = [...levels, { id: id(8), building: "B", level: "R+1", rank: 1, altitude_m: 34.6, altitude_nature: "fini" as const, altitude_datum: "NGF" }];
    expect(proposedRun(twoBuildings, "B")).toMatchObject({ bottom: { level_id: id(7), label: "RDC" }, top: { level_id: id(8), label: "R+1" } });
  });

  it("duplicates a vertical right after it: same nature, gaine and tronçons, next free number, a removed level left to choose", () => {
    const source = { key: "src", id: id(50), nature: "EU", number: "2", shaft: 1, note: "Cuisine", runs: [
      { ...run(end("RDC"), end("R+2"), { diameter: "125" }), id: id(51) }, { ...run(end("R+2"), removed("R+4")), id: id(52) }] };
    const register = { shafts: [{ key: "s1", id: id(53), number: 1, label: "" }], verticals: [source,
      { key: "other", id: null, nature: "EU", number: "7", shaft: null, note: "", runs: [] }] };
    const { register: next, key } = duplicateVertical(register, "src");
    expect(next.verticals.map((vertical) => vertical.number)).toEqual(["2", "8", "7"]);
    const copy = next.verticals[1];
    expect(copy.key).toBe(key);
    expect(copy).toMatchObject({ id: null, nature: "EU", shaft: 1, note: "" });
    expect(copy.runs.map((entry) => [entry.id, entry.bottom, entry.top, entry.diameter])).toEqual([[null, end("RDC"), end("R+2"), "125"],
      [null, end("R+2"), none, "100"]]);
    expect(copy.runs[0].key).not.toBe(source.runs[0].key);
  });
});

describe("runCalculation", () => {
  const show = (entry: EditableRun) => runCalculation(entry, byId, runQuantities(entry, byId));

  it("shows the two levels with their altitudes, the difference, then the complement and its note", () => {
    expect(show(run(end("RDC"), end("R+2")))).toBe("R+2 (37,50) − RDC (31,20) = 6,30 m");
    expect(show(run(end("RDC"), end("R+2"), { extra_length_m: 0.5, extra_note: "Raccordement en pied" })))
      .toBe("R+2 (37,50) − RDC (31,20) = 6,30 + 0,50 (Raccordement en pied) = 6,80 m");
  });

  it("marks a typed height, and shows nothing while the height is to complete", () => {
    expect(show(run(none, none, { typed_height_m: 2.8, extra_length_m: 1.2 }))).toBe("2,80 saisie + 1,20 = 4,00 m");
    expect(show(run(end("R+2"), end("R+3")))).toBeNull();
  });
});

describe("registerTableText", () => {
  it("copies the totals, the subtotals per gaine, then the detail, tab-separated with French decimals", () => {
    const register: EditableRegister = { shafts: [{ key: "s1", id: null, number: 1, label: "" }], verticals: [
      { key: "eu1", id: null, nature: "EU", number: "1", shaft: 1, note: "", runs: [run(end("RDC"), end("R+2"), { extra_length_m: 0.5, extra_note: "pied\tde chute" })] },
      { key: "ep1", id: null, nature: "EP", number: "1", shaft: null, note: "", runs: [run(end("R+2"), removed("R+4"), { material: "=Fonte" })] },
    ] };
    expect(registerTableText(register, levels).split("\n")).toEqual([
      "Totaux de l’affaire",
      "Nature\tMatériau\tDiamètre\tLiaisons\tLongueur (m)\tDalles traversées\tTronçons hors longueur\tTronçons hors dalles",
      "EU\tPVC\t100\t1\t6,80\t2\t0\t0",
      "EP\t'=Fonte\t100\t1\t0,00\t0\t1\t1",
      "",
      "Sous-totaux par gaine",
      "Gaine\tNature\tMatériau\tDiamètre\tLiaisons\tLongueur (m)\tDalles traversées\tTronçons hors longueur\tTronçons hors dalles",
      "GT 1\tEU\tPVC\t100\t1\t6,80\t2\t0\t0",
      "Hors gaine\tEP\t'=Fonte\t100\t1\t0,00\t0\t1\t1",
      "",
      "Détail par liaison",
      "Gaine\tLiaison\tTronçon\tNiveau bas\tNiveau haut\tHauteur (m)\tHauteur\tComplément (m)\tMotif du complément\tMatériau\tDiamètre\tLongueur (m)\tDalles traversées\tÀ compléter",
      "GT 1\tEU.1\t1\tRDC\tR+2\t6,30\tcalculée\t0,50\tpied de chute\tPVC\t100\t6,80\t2\t",
      "Hors gaine\tEP.1\t1\tR+2\tR+4 (niveau retiré)\t\t\t0,00\t\t'=Fonte\t100\t\t\tniveau retiré : R+4",
    ]);
  });

  it("quotes a text a spreadsheet would compute, a minus followed by digits included, and leaves plain numbers", () => {
    const register: EditableRegister = { shafts: [], verticals: [
      { key: "eu1", id: null, nature: "EU", number: "1", shaft: null, note: "", runs: [
        run(end("RDC"), end("R+2"), { material: "-1+2", diameter: "-100", extra_length_m: 0.5, extra_note: "+SUM(A1)" }),
        run(end("R+2"), end("R+3"), { material: "@cmd", diameter: "-1,5*2" }),
        run(end("R+2"), end("R+3"), { material: "\u200b-Fonte", diameter: "\"100\" ext." })] },
    ] };
    const detail = registerTableText(register, levels).split("\n").filter((line) => line.startsWith("Hors gaine\tEU.1")).map((line) => line.split("\t"));
    expect(detail.map((cells) => [cells[8], cells[9], cells[10]])).toEqual([["'+SUM(A1)", "'-1+2", "-100"], ["", "'@cmd", "'-1,5*2"],
      ["", "'\u200b-Fonte", "\"\"\"100\"\" ext.\""]]);
  });
});

describe("toRegisterPayload", () => {
  const stored: StoredVerticalRegister = {
    revision: 3, stack_revision: 2, levels,
    shafts: [{ id: id(20), number: 2, label: "Noyau ouest" }, { id: id(21), number: 1, label: null }],
    verticals: [
      { id: id(30), nature: "EP", number: "1", shaft_id: null, rank: 0, note: null, set_by: id(9), set_at: "2026-12-01T00:00:00Z", runs: [
        { id: id(40), position: 0, bottom_level_id: null, bottom_level_label: "R+4", top_level_id: id(6), top_level_label: "TOITURE",
          crosses_top_slab: false, typed_height_m: 3.1, extra_length_m: 1.2, extra_note: "Sortie en toiture", material: null, diameter: null }] },
      { id: id(31), nature: "EU", number: "1", shaft_id: id(20), rank: 1, note: "Cuisine", set_by: id(9), set_at: "2026-12-01T00:00:00Z", runs: [] },
    ],
  };

  it("sends the stored rubric back as it was: ids, a removed end kept by its flag, the gaine by its number, by gaine first", () => {
    expect(toRegisterPayload(editableRegister(stored))).toEqual({
      shafts: [{ id: id(21), number: 1, label: null }, { id: id(20), number: 2, label: "Noyau ouest" }],
      verticals: [
        { id: id(31), nature: "EU", number: "1", shaft: 2, note: "Cuisine", runs: [] },
        { id: id(30), nature: "EP", number: "1", shaft: null, note: null, runs: [{ id: id(40), bottom_level_id: null, bottom_removed: true,
          top_level_id: id(6), crosses_top_slab: false, typed_height_m: 3.1, extra_length_m: 1.2, extra_note: "Sortie en toiture", material: null,
          diameter: null }] },
      ],
    });
  });

  it("clears a removed end when the member chooses none, and never sends a label", () => {
    const register = editableRegister(stored);
    const vertical = register.verticals.find((entry) => entry.nature === "EP")!;
    const cleared = { ...register, verticals: [{ ...vertical, runs: [setRunEnd(vertical.runs[0], "bottom", null)] }] };
    const payload = toRegisterPayload(cleared).verticals[0].runs[0];
    expect(payload).toMatchObject({ bottom_level_id: null });
    expect(payload).not.toHaveProperty("bottom_removed");
    expect(JSON.stringify(toRegisterPayload(register))).not.toContain("label\":\"R+4");
  });

  it("trims texts and sends an empty one as none", () => {
    const register = addVertical({ shafts: [], verticals: [] }, { nature: "EU", number: "", shaft: null });
    register.verticals[0].runs[0] = { ...register.verticals[0].runs[0], material: "  PVC  ", extra_note: " " };
    expect(toRegisterPayload(register).verticals[0].runs[0]).toMatchObject({ material: "PVC", extra_note: null, id: null });
  });
});

describe("registerPayloadBytes", () => {
  const rubric = (glyph: string) => ({ projectId: id(20), expectedRevision: 1, expectedStackRevision: 1, shafts: [],
    verticals: Array.from({ length: 100 }, (_, index) => ({ id: id(index), nature: "ABCDEFGH", number: String(100_001 + index), shaft: null,
      note: glyph.repeat(120), runs: Array.from({ length: 12 }, () => ({ id: id(1), bottom_level_id: id(2), top_level_id: id(3),
        crosses_top_slab: false, typed_height_m: 998.99, extra_length_m: 998.99, extra_note: glyph.repeat(120), material: glyph.repeat(60),
        diameter: glyph.repeat(20) })) })) });

  it("weighs the payload in UTF-8: an ASCII rubric at its bounds passes, one written in 3-byte characters does not", () => {
    expect(registerPayloadBytes(rubric("x"))).toBeLessThan(VERTICAL_PAYLOAD_MAX_BYTES);
    expect(registerPayloadBytes(rubric("€"))).toBeGreaterThan(VERTICAL_PAYLOAD_MAX_BYTES);
  });
});
