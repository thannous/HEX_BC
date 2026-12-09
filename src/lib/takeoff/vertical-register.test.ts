import { describe, expect, it } from "vitest";

import {
  addRun, addVertical, editableRegister, nextVerticalNumber, normalizeVerticalNature, normalizeVerticalNumber, parseVerticalMetres,
  registerQuantities, removeShaft, runQuantities, setRunEnd, toRegisterPayload, verticalGroups, verticalNatureLabel, verticalRegisterIssues,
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
      height: { value: 6.3, typed: false, hint: null }, length: 6.8, slabs: 2, missing: [] });
  });

  it("computes across finished and raw levels, with a hint", () => {
    expect(runQuantities(run(end("SS1"), end("RDC")), byId).height).toEqual({ value: 2.8, typed: false,
      hint: "natures différentes (fini au-dessus, brut au-dessous)" });
  });

  it("never guesses: an unknown altitude or another datum leaves the height to complete", () => {
    expect(runQuantities(run(end("R+2"), end("R+3")), byId)).toMatchObject({ height: null, length: null, slabs: 1, missing: ["altitude inconnue"] });
    expect(runQuantities(run(end("R+2"), end("TOITURE")), byId)).toMatchObject({ height: null, slabs: 2, missing: ["référentiels différents"] });
    expect(runQuantities(run(none, end("R+1")), byId)).toMatchObject({ height: null, slabs: null, missing: ["niveau bas à choisir"] });
  });

  it("counts a typed height at once when the ends were never chosen, as typed", () => {
    expect(runQuantities(run(none, none, { typed_height_m: 2.8, extra_length_m: 1.2 }), byId)).toEqual({
      height: { value: 2.8, typed: true, hint: null }, length: 4, slabs: null, missing: [] });
  });

  it("keeps a typed height but leaves the length to complete once a linked end is removed", () => {
    const quantities = runQuantities(run(removed("R+1"), end("R+2"), { typed_height_m: 3.15 }), byId);
    expect(quantities).toEqual({ height: null, length: null, slabs: null, missing: ["niveau retiré : R+1"] });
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

  it("sums lengths per nature, material and diameter, and slabs per nature, stating what is left out", () => {
    const totals = registerQuantities(register, levels);
    expect(totals.lengths).toEqual([
      { nature: "EU", material: "PVC", diameter: "100", length_m: 5.95, counted: 2, left_out: 1 },
      { nature: "EU", material: "PVC", diameter: "125", length_m: 6.3, counted: 1, left_out: 0 },
      { nature: "EP", material: "PVC", diameter: "100", length_m: 0, counted: 0, left_out: 1 },
    ]);
    expect(totals.slabs).toEqual([{ nature: "EU", slabs: 5, counted: 4, left_out: 0 }, { nature: "EP", slabs: 0, counted: 0, left_out: 1 }]);
    expect([totals.left_out_of_lengths, totals.left_out_of_slabs]).toEqual([2, 1]);
  });

  it("leaves a route the stack made invalid out of every total, even with a typed height", () => {
    expect(registerQuantities(register, levels).verticals.get("ep1")).toMatchObject({ route: "tronçon descendant" });
  });

  it("names a material or diameter not given « non précisé »", () => {
    const totals = registerQuantities({ shafts: [], verticals: [{ key: "cs", id: null, nature: "CS", number: "B1", shaft: null, note: "",
      runs: [run(end("RDC"), end("R+1"), { material: "", diameter: " " })] }] }, levels);
    expect(totals.lengths).toEqual([{ nature: "CS", material: "non précisé", diameter: "non précisé", length_m: 3.15, counted: 1, left_out: 0 }]);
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
    expect(next.runs[1]).toMatchObject({ bottom: end("R+2"), top: none, material: "PVC", id: null });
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
