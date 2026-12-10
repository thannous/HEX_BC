import { describe, expect, it } from "vitest";

import { airDuctBand, DUCT_BAND_FALLBACK_PT, joinDuctEnds } from "@/lib/takeoff/vectors/air-ducts";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { BAND_MAX_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import type { Run } from "@/lib/takeoff/vectors/run-bundling";
import { classOfLayerName, isDuctSectionLabel, networkOfLegendText, parsePipeLabel, printedSize } from "@/lib/takeoff/vectors/vocabulary";

// Air ducts, lot 1 (docs/metier/regles-metre.md « Gaines d’air »): their codes, sections, band and joints, on fictional
// labels and runs. Ways it could fail, written before the change:
// - a plumbing label (« EF - cuivre DN 22 », « EU 100x50 ») reads differently, or a plumbing layer turns into a duct;
// - an air code alone (« AS » on a layer, « AR » as a label) names a duct without any word of the trade beside it;
// - a section printed in centimetres (« 40x20 ») is taken for millimetres, or a tag (« 2x3 ») for a section;
// - the band is set by a global width, or by a pipe's label, instead of the page's widest printed duct at its scale;
// - at an elbow a two-edge band keeps the half width it overshoots the corner by on each leg, or at a tee the main
//   loses length to the branch, or two networks are joined.

const label = (text: string) => ({ label: parsePipeLabel(text, { air: true }) }) as LabelBlock;
const air = (text: string) => parsePipeLabel(text, { air: true });

describe("air duct labels, legends and layers", () => {
  it("reads an air code with its section or diameter, and a section alone, never changing a plumbing label", () => {
    expect(air("AS - galva 400x200")).toMatchObject({ network: "AS", material: "acier-galvanise", dn: 400, notation: "x200" });
    expect(air("AEX - galva Ø 250")).toMatchObject({ network: "AEX", dn: 250, notation: "Ø" });
    expect(air("AEX - galva Ø 250").unlistedFluid).toBeUndefined();
    expect(air("VMC Ø 125")).toMatchObject({ network: "VMC", dn: 125, notation: "Ø" });
    for (const text of ["L400xH200", "400 x 200", "40x20"]) expect(parsePipeLabel(text, { air: true }), text).toMatchObject({ network: null, dn: 400, notation: "x200" });
    expect(air("Gaine 600×300")).toMatchObject({ network: null, dn: 600, notation: "x300" });
    expect(air("2x3")).toMatchObject({ network: null, dn: null, notation: null });
    expect(air("AR")).toMatchObject({ network: null, dn: null });
    // An air code is the head's first word, or follows a duct's word; a fixture's size is no section.
    expect(air("Gaine VMC Ø 160")).toMatchObject({ network: "VMC", dn: 160, notation: "Ø" });
    expect(air("SUPPLY AND RETURN Ø 50")).toMatchObject({ network: null, dn: 50, notation: "Ø" });
    for (const fixture of ["Receveur 90x90", "Regard 40x40", "Diffuseur 600x600"]) expect(air(fixture), fixture).toMatchObject({ dn: null, notation: null });
    // Every other reader of pipe labels reads them as before the air codes.
    expect(parsePipeLabel("VMC Ø 125")).toMatchObject({ network: null, dn: 125, notation: "Ø" });
    expect(parsePipeLabel("AEX - galva Ø 250")).toMatchObject({ unlistedFluid: "AEX", network: null });
    expect(parsePipeLabel("400x200")).toMatchObject({ network: null, dn: null, notation: null });
    // Plumbing labels as before the air codes: a section beside a pipe's code is no duct.
    expect(air("EF - cuivre DN 22")).toMatchObject({ network: "EF", dn: 22, notation: "DN" });
    expect(air("EU 100x50")).toMatchObject({ network: "EU", dn: null, notation: null });
    expect(air("Ø 200")).toMatchObject({ network: null, dn: 200, notation: "Ø" });
    expect(isDuctSectionLabel(air("40x20"))).toBe(true);
    expect(isDuctSectionLabel(air("Ø 200"))).toBe(false);
    expect([printedSize(400, "x200"), printedSize(250, "Ø"), printedSize(22, "DN")]).toEqual(["400x200", "Ø 250", "DN 22"]);
  });

  it("reads a legend's air row by its code or its name, and a layer's air network only beside a word of the trade", () => {
    expect(["Air extrait", "Gaine air neuf", "AEX", "Air repris (AR)"].map(networkOfLegendText)).toEqual(["AEX", "AN", "AEX", "AR"]);
    expect(networkOfLegendText("Eau froide (AS)")).not.toBe("AS");
    expect(["CVC_GAINE_SOUFFLAGE", "VENTILATION_VMC", "M-GAINES-AREJ", "CVC_AS", "VENT-EXTRACTION", "GAINES_AIR_NEUF"].map(classOfLayerName))
      .toEqual(["AS", "VMC", "AREJ", "AS", "AEX", "AN"]);
    expect(["SOUFFLAGE", "AS", "EF_NEUF"].map(classOfLayerName)).toEqual([null, null, "EF"]);
    expect(classOfLayerName("PLB_EF")).toBe("EF");
  });
});

describe("the band of an air duct (airDuctBand)", () => {
  it("is the page's widest printed duct at its scale, never a pipe's label, and a fixed band without a size or a scale", () => {
    const widest = airDuctBand([label("AS 400x200"), label("AR Ø 250"), label("EF - cuivre DN 100")], 100);
    // 400 mm at 1/100: 4 mm on paper, 11.34 pt, with its margin and pen.
    expect(widest.width).toBeCloseTo(4 * (72 / 25.4) * 1.15 + 2, 5);
    expect(widest.gap).toBe(widest.width);
    expect(airDuctBand([label("40x20")], 50).width).toBeCloseTo(8 * (72 / 25.4) * 1.15 + 2, 5);
    expect(airDuctBand([label("VMC Ø 80")], 200).width).toBe(BAND_MAX_PT);
    expect(airDuctBand([label("AN 2000x1000")], 20).width).toBe(72);
    expect(airDuctBand([label("EF - cuivre DN 100")], 100)).toEqual({ gap: DUCT_BAND_FALLBACK_PT, width: DUCT_BAND_FALLBACK_PT });
    expect(airDuctBand([label("AS 400x200")], null)).toEqual({ gap: DUCT_BAND_FALLBACK_PT, width: DUCT_BAND_FALLBACK_PT });
  });
});

/** A run along x at `y` (from a to b), or along y at `x`, as run-bundling.ts orients them. */
function run(network: Run["network"], axis: { y: number } | { x: number }, a: number, b: number, width: number): Run {
  const horizontal = "y" in axis;
  return {
    a, b, width, network, candidates: [], breaks: [], styles: [0], printed: [],
    u: horizontal ? { x: 1, y: 0 } : { x: 0, y: 1 }, n: horizontal ? { x: 0, y: 1 } : { x: -1, y: 0 },
    offset: horizontal ? axis.y : -axis.x,
  };
}

const ends = (runs: readonly Run[]) => runs.map(({ a, b }) => [a, b]);

describe("air ducts meeting at an elbow or a tee (joinDuctEnds)", () => {
  it("ends both legs of an elbow at the crossing of their axes, not at the outer corner of the band", () => {
    // A 20 pt band turning at (200, 100): its outer edge overshoots the corner by half a width on each leg.
    const joined = joinDuctEnds([run("AS", { y: 100 }, 0, 210, 20), run("AS", { x: 200 }, 90, 300, 20)]);
    expect(ends(joined)).toEqual([[0, 200], [100, 300]]);
  });

  it("extends a branch drawn from the main's edge to the main's axis, the main keeping its length", () => {
    const joined = joinDuctEnds([run("AS", { y: 100 }, 0, 400, 20), run("AS", { x: 200 }, 110, 300, 10)]);
    expect(ends(joined)).toEqual([[0, 400], [100, 300]]);
  });

  it("moves only the end nearer a crossing, and keeps a duct too short for its ends to move apart", () => {
    // A short stub between two mains: each crossing moves its own end only.
    const stub = joinDuctEnds([run("AS", { y: 100 }, 0, 400, 20), run("AS", { y: 140 }, 0, 400, 20), run("AS", { x: 200 }, 110, 130, 10)]);
    expect(ends(stub)[2]).toEqual([100, 140]);
  });

  it("joins neither two networks, nor pipes, nor a duct ending far from the other", () => {
    const pairs: Run[][] = [
      [run("AS", { y: 100 }, 0, 400, 20), run("AR", { x: 200 }, 110, 300, 10)],
      [run("EF", { y: 100 }, 0, 210, 2), run("EF", { x: 200 }, 99, 300, 2)],
      [run("AS", { y: 100 }, 0, 400, 20), run("AS", { x: 200 }, 140, 300, 10)],
    ];
    for (const pair of pairs) expect(ends(joinDuctEnds(pair))).toEqual(ends(pair));
  });
});
