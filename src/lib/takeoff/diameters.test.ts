import { describe, expect, it, vi } from "vitest";

import {
  DIAMETER_FAMILIES,
  DIAMETER_TABLE,
  dnKeysOf,
  entryId,
  findDiameterEntries,
  knownDnKeys,
} from "@/lib/takeoff/diameters";

// Ways the diameter correspondence could mislead the bench, written before the
// table: a French decimal comma read as two numbers ("22x1,2" -> 22x1 and 2);
// an ID/OD pair ("20/22", "20/27") or an inch size (3/4") not recognised; an
// outer diameter written without its decimal ("76x2" for 76.1) missed; one
// candidate silently chosen when a material has two series with different
// outer diameters for the same DN; a DN accepted for a material that has no
// such size (a typo in the truth passes).
// Then, from the real plans: a plan rounds an outer diameter to the millimetre
// ("DN 76" on press stainless 76.1x2, "DN 89" for 88.9) and the plan reading
// never reaches its truth key; that rounding leaks into a series printed by
// nominal DN (steel "DN 76" taken for the 76.1 tube, whose plans say DN 65);
// the rounded label accepted as a truth key, so one pipe gets two keys
// ("DN 76" and "DN 76.1"); a multilayer pair whose second number is no wall
// ("20x25", "15x20") read as outer diameter x wall, or falling back to "Ø 20",
// so an unmapped notation gets a size instead of going to the reviewer.

function keys(text: string, material: Parameters<typeof findDiameterEntries>[1]) {
  return [...new Set(findDiameterEntries(text, material).flatMap(dnKeysOf))].sort();
}

function outerDiameters(text: string, material: Parameters<typeof findDiameterEntries>[1]) {
  return [...new Set(findDiameterEntries(text, material).map((entry) => entry.od_mm))].sort((a, b) => a - b);
}

describe("diameter correspondence table", () => {
  it.each([
    ["22x1,2", "inox-316l", [22]],
    ["Tube 22 x 1,2 mm", "inox", [22]],
    ["20/22", "cuivre", [22]],
    ["Ø 76,1", "inox", [76.1]],
    ["76x2", "inox", [76.1]],
    ["26,9x2,6", "acier", [26.9]],
    ["20/27", "acier", [26.9]],
    ["3/4\"", "acier", [26.9]],
    ["1\"1/4", "acier-galvanise", [42.4]],
    ["DN 100", "fonte", [110]],
    ["PVC Ø100", "pvc", [100]],
  ] as const)("reads %s for %s", (text, material, expected) => {
    expect(outerDiameters(text, material)).toEqual(expected);
  });

  it("maps a press stainless size to the DN printed on plans and to its nominal DN", () => {
    expect(keys("22x1,2", "inox-316l")).toEqual(["DN 20", "DN 22"]);
    expect(keys("26,9x2,6", "acier")).toEqual(["DN 20"]);
  });

  it("returns every candidate when one DN covers two outer diameters", () => {
    expect(outerDiameters("DN 100", "inox")).toEqual([108, 114.3]);
  });

  it("finds nothing for a size the material does not have", () => {
    expect(findDiameterEntries("DN 22", "acier")).toEqual([]);
    expect(findDiameterEntries("Cuivre sans diametre", "cuivre")).toEqual([]);
  });

  it.each([
    ["DN 76", "inox-316l", [76.1]],
    ["Inox 316L DN 76", "inox", [76.1]],
    ["EG-A DN89", "inox-316l", [88.9]],
    ["DN 140", "inox-304l", [139.7]],
    ["Ø 140", "inox-304l", [139.7]],
    ["DN 76", "cuivre", [76.1]],
  ] as const)("resolves the rounded plan label %s for %s to its outer diameter", (text, material, expected) => {
    expect(outerDiameters(text, material)).toEqual(expected);
  });

  it("resolves the rounded plan label to the outer-diameter truth key, never a key of its own", () => {
    expect(keys("DN 76", "inox-316l")).toEqual(["DN 65", "DN 76.1"]);
    expect(knownDnKeys("inox-316l").has("DN 76.1")).toBe(true);
    expect(knownDnKeys("inox-316l").has("DN 76")).toBe(false);
  });

  it("keeps the rounding to series printed by their outer diameter", () => {
    expect(findDiameterEntries("DN 76", "acier")).toEqual([]);
    expect(outerDiameters("DN 65", "acier")).toEqual([76.1]);
    expect(outerDiameters("DN 100", "inox")).toEqual([108, 114.3]);
  });

  it.each([
    ["20x25", "multicouche"],
    ["Multicouche 15x20", "multicouche"],
    ["Ø 20x25", "multicouche"],
    ["16 x 20", "per"],
  ] as const)("leaves the unmapped pair %s for %s without a size (ambiguous, diameter_notation)", (text, material) => {
    expect(findDiameterEntries(text, material)).toEqual([]);
  });

  it("still reads a multilayer outer diameter x wall", () => {
    expect(outerDiameters("Multicouche 20x2", "multicouche")).toEqual([20]);
    expect(outerDiameters("26 x 3", "multicouche")).toEqual([26]);
  });

  it("knows DN keys by material", () => {
    expect(knownDnKeys("cuivre").has("DN 22")).toBe(true);
    expect(knownDnKeys("cuivre").has("DN 26")).toBe(false);
    expect(knownDnKeys(null).has("DN 26")).toBe(true);
    expect(knownDnKeys(null).has("DN 23")).toBe(false);
  });
});

describe("indexed readings of the diameter table", () => {
  it("preserves the full ordered set for each printed whole millimetre", () => {
    const standard = DIAMETER_TABLE.filter((entry) => entry.family !== "inox-evacuation");
    const sizes = new Set(standard.flatMap((entry) => [Math.round(entry.od_mm), entry.nominal_dn]));
    for (const n of sizes) {
      if (n === null) continue;
      const outer = standard.filter((e) => Math.round(e.od_mm) === n);
      const nominal = standard.filter((e) => e.nominal_dn === n ||
        (DIAMETER_FAMILIES[e.family].plan_label === "outer_diameter" && Math.round(e.od_mm) === n));
      expect(findDiameterEntries("DN " + n)).toEqual(nominal);
      expect(findDiameterEntries("Ø " + n)).toEqual(outer);
    }
  });

  it("keeps DN 70 before DN 75 for the same 78 mm cast iron pipe", () => {
    expect(findDiameterEntries("Ø 78", "fonte").map((entry) => entry.nominal_dn)).toEqual([70, 75]);
  });

  it("keeps aliases ahead of DN only within the given series and at word boundaries", () => {
    expect(findDiameterEntries("DN 22 · 1/2″", "acier").map(entryId)).toEqual(["acier:21.3"]);
    expect(findDiameterEntries("DN 22 · 1/2″", "cuivre").map(entryId)).toEqual(["cuivre:22"]);
    expect(findDiameterEntries("DN 28 · 120/22A", "cuivre").map(entryId)).toEqual(["cuivre:28"]);
    expect(findDiameterEntries("20/27 · 20/22 · 3/4″").map(entryId)).toEqual(["cuivre:22", "acier:26.9"]);
    expect(findDiameterEntries("1 pouce 1/4", "acier").map(entryId)).toEqual(["acier:42.4"]);
  });

  it("keeps provisional drainage opt-in and returns a fresh list", () => {
    const read = () => findDiameterEntries("Ø 110", "inox", ["inox-evacuation"]);
    expect(read().pop()?.family).toBe("inox-evacuation");
    expect(read().map(entryId)).toEqual(["inox-evacuation:110"]);
    expect(findDiameterEntries("Ø 110", "inox")).toEqual([]);
    expect(findDiameterEntries("Ø 110", null, [])).toEqual([]);
    expect(findDiameterEntries("Ø 110", "cuivre", ["inox-evacuation"])).toEqual([]);
    expect(findDiameterEntries("Ø 110", "calorifuge")).toEqual(findDiameterEntries("Ø 110"));
  });

  it("normalizes the designation without reprocessing every table alias", () => {
    const normalize = vi.spyOn(String.prototype, "normalize");
    try {
      for (let n = 1; n <= 16; n++) findDiameterEntries("Raccord " + n + " · 20/27");
      expect(normalize.mock.calls.length).toBeLessThanOrEqual(16);
    } finally {
      normalize.mockRestore();
    }
  });
});
