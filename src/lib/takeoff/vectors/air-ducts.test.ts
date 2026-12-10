import { describe, expect, it } from "vitest";

import { airDuctBand, DUCT_BAND_FALLBACK_PT, joinDuctEnds } from "@/lib/takeoff/vectors/air-ducts";
import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { BAND_MAX_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import type { Run } from "@/lib/takeoff/vectors/run-bundling";
import { classOfLayerName, isDuctSectionLabel, networkOfLegendText, parsePipeLabel, printedSize } from "@/lib/takeoff/vectors/vocabulary";

// Air ducts, lot 1 (docs/metier/regles-metre.md « Gaines d’air »): their codes, sections, band and joints, on fictional
// labels and runs. Ways it could fail, written before the change:
// - a plumbing label (« EF - cuivre DN 22 », « EU 100x50 ») reads differently, or a plumbing layer turns into a duct;
// - an air code alone (« AS » on a layer, « AR » as a label) names a duct without any word of the trade beside it;
// - a section printed in centimetres (« 40x20 ») is taken for millimetres, or a tag (« 2x3 ») for a section;
// - the band is set by a global width, or by a pipe's label, instead of the page's widest printed duct at its scale;
// - at an elbow a two-edge band keeps the half width it overshoots the corner by on each leg, or at a tee the main
//   loses length to the branch, or two networks are joined;
// - a duct classed by its legend and labelled with its size alone (« 400x200 ») keeps no size;
// - one legend colour for two air networks (AS and AR) refuses the air labels that tell its ducts apart, or bundles its
//   ducts' edges as pipes (each edge a run) and leaves their elbows unjoined, or its edges for a label printed beside;
// - a duct labelled with its diameter alone (« Ø 1000 ») keeps a pipe's band, while a diameter printed away from any
//   duct widens every duct's band;
// - a legend row naming one air network and coding another (« Air repris (AS) ») is taken for the code;
// - two ducts of a shared colour whose labels name two networks are joined at an elbow, and neither is measured;
// - a main continuing past a tee near its end is cut back to the branch, as an elbow's overshooting leg is;
// - a short duct crossing a wider one from beyond both its edges is dropped as a joint drawn across it;
// - in a shared colour, a section labelled with its size alone takes the size of the section its network is read on;
// - a pipe's or a fitting's callout without a network (« Cuivre Ø 22 », « Diffuseur Ø 600 ») sizes a duct, or its band;
// - a branch of a shared colour labelled AS never joins an AS main;
// - a section's printed unit (« 120x100 cm », « 80x50 mm ») is overruled by the size of its sides;
// - a duct sized by its diameter alone (« Ø 400 ») leaves a label incomplete, and its page's pipes unexploited;
// - an oblique branch drawn from a main's edge stops there, its reach to the main's axis taken square to the main.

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
    // A unit printed after the section is read as printed; only a section without one is read by its sides' size.
    expect(air("AS 120x100 cm")).toMatchObject({ network: "AS", dn: 1200, notation: "x1000" });
    expect(air("AS 400x200 mm")).toMatchObject({ network: "AS", dn: 400, notation: "x200" });
    expect(air("60x40 cm")).toMatchObject({ network: null, dn: 600, notation: "x400" });
    expect(air("AS 80x50 mm")).toMatchObject({ dn: null, notation: null });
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
    expect(["Air repris (AS)", "Air extrait (AS)", "Air soufflé (AS)", "Gaine (AS)"].map(networkOfLegendText)).toEqual([null, null, "AS", "AS"]);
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
    expect(airDuctBand([label("AS 40x20")], 50).width).toBeCloseTo(8 * (72 / 25.4) * 1.15 + 2, 5);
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

  it("keeps the tail of a main continuing past a tee near its end, cutting only an elbow's overshoot", () => {
    // 1000 mm ducts at 1/50 (57 pt): a branch 33.5 pt before the main's end leaves the main whole, the branch reaching
    // its axis; the same leg ending half a width past the other's axis is an elbow's outer corner, cut back.
    expect(ends(joinDuctEnds([run("AS", { y: 100 }, 0, 400, 57), run("AS", { x: 366.5 }, 128.5, 400, 57)]))).toEqual([[0, 400], [100, 400]]);
    expect(ends(joinDuctEnds([run("AS", { y: 100 }, 0, 395, 57), run("AS", { x: 366.5 }, 71.5, 400, 57)]))).toEqual([[0, 366.5], [100, 400]]);
  });

  it("moves only the end nearer a crossing, and keeps a duct too short for its ends to move apart", () => {
    // A short stub between two mains: each crossing moves its own end only.
    const stub = joinDuctEnds([run("AS", { y: 100 }, 0, 400, 20), run("AS", { y: 140 }, 0, 400, 20), run("AS", { x: 200 }, 110, 130, 10)]);
    expect(ends(stub)[2]).toEqual([100, 140]);
  });

  it("joins the elbow of a duct whose legend colour two air networks share, before its labels tell which", () => {
    const shared = (axis: { y: number } | { x: number }, a: number, b: number): Run => ({ ...run(null, axis, a, b, 20), candidates: ["AR", "AS"] });
    expect(ends(joinDuctEnds([shared({ y: 100 }, 0, 210), shared({ x: 200 }, 90, 300)]))).toEqual([[0, 200], [100, 300]]);
    // A colour a pipe shares stays a pipe's.
    const mixed = [{ ...run(null, { y: 100 }, 0, 210, 20), candidates: ["AS", "EF"] }, { ...run(null, { x: 200 }, 90, 300, 20), candidates: ["AS", "EF"] }] as Run[];
    expect(ends(joinDuctEnds(mixed))).toEqual(ends(mixed));
    // Their labels read before the join: one network named on each leg, or on one leg only, joins them; two do not.
    const elbow = [shared({ y: 100 }, 0, 210), shared({ x: 200 }, 90, 300)];
    expect(ends(joinDuctEnds(elbow, [["AS"], ["AS"]]))).toEqual([[0, 200], [100, 300]]);
    expect(ends(joinDuctEnds(elbow, [["AS"], []]))).toEqual([[0, 200], [100, 300]]);
    expect(ends(joinDuctEnds(elbow, [["AS"], ["AR"]]))).toEqual(ends(elbow));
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

const A3 = { width: 1190.55, height: 841.89 };
/** Sheet points that are 5 m on site at 1/50. */
const FIVE_M = 283.46;
const BLUE = "#0070c0";
const RED = "#c00000";

function text(str: string, x: number, y: number, height = 6): VectorText {
  return { str, x, y, width: Math.round(0.55 * height * str.length * 100) / 100, height, angle: 0 };
}

/**
 * One A3 page at 1/50 with a legend row per air code (its sample in the given colour; a column of two rows at least, as
 * a legend of air codes is read), the given strokes (5 m long, a duct drawn as its two edges `band` apart) and labels.
 */
function ductPage(rows: readonly { code: string; color: string }[], strokes: readonly { color: string; y: number; band?: number }[],
  labels: readonly VectorText[], verticals: readonly { color: string; x: number; from: number; band: number; length?: number }[] = [],
  others: readonly { color: string; points: number[] }[] = []): VectorPageExtraction {
  const colors = [...new Set([...rows, ...strokes, ...verticals, ...others].map(({ color }) => color))];
  const groups: VectorGroupKey[] = colors.map((color) => ({ layer: null, color, width: 0.5, dash: null }));
  const legend = rows.map(({ code }, index) => text(code, 40, 60 + index * 20, 8));
  const lines = [
    ...rows.map(({ color }, index) => ({ color, points: [legend[index].x + legend[index].width + 10, legend[index].y - 4,
      legend[index].x + legend[index].width + 50, legend[index].y - 4] })),
    ...strokes.flatMap(({ color, y, band }) => (band ? [y - band / 2, y + band / 2] : [y])
      .map((at) => ({ color, points: [100, at, 100 + FIVE_M, at] }))),
    ...verticals.flatMap(({ color, x, from, band, length = FIVE_M }) => (band ? [x - band / 2, x + band / 2] : [x])
      .map((at) => ({ color, points: [at, from, at, from + length] }))),
    ...others,
  ];
  const paths: VectorPath[] = [];
  const coordinates: number[] = [];
  for (const line of lines) {
    paths.push({ group: colors.indexOf(line.color), start: coordinates.length / 2, count: 2, closed: false });
    coordinates.push(...line.points);
  }
  return {
    page: 1, pages: 1, width: A3.width, height: A3.height, userUnit: 1, rotate: 0, layers: [], groups, texts: [...legend, ...labels], paths,
    points: Float32Array.from(coordinates),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

const readAt50 = (extraction: VectorPageExtraction) => readVectorPage(extraction, { calibration: { page: 1, denominator: 50, source: "test" }, clock: () => 0 });
const readDucts = (extraction: VectorPageExtraction) => (readAt50(extraction).networks?.totals ?? [])
  .map(({ network, dn, notation, length_m }) => ({ network, dn, notation, length_m: Math.round((length_m ?? 0) * 10) / 10 }));

describe("the size and network of an air duct on its label", () => {
  it("sizes a duct classed by its legend from a label printing its section alone", () => {
    const legend = [{ code: "AS", color: BLUE }, { code: "AR", color: RED }];
    expect(readDucts(ductPage(legend, [{ color: BLUE, y: 300 }], [text("400x200", 150, 297)])))
      .toEqual([{ network: "AS", dn: 400, notation: "x200", length_m: 5 }]);
  });

  it("tells apart two air networks of one legend colour by their labels", () => {
    const shared = ductPage([{ code: "AS", color: BLUE }, { code: "AR", color: BLUE }], [{ color: BLUE, y: 300 }, { color: BLUE, y: 500 }],
      [text("AS 400x200", 150, 297), text("AR 250x200", 150, 497)]);
    expect(readDucts(shared)).toEqual([
      { network: "AS", dn: 400, notation: "x200", length_m: 5 },
      { network: "AR", dn: 250, notation: "x200", length_m: 5 },
    ]);
    // Each duct drawn as its two edges (400 and 250 mm at 1/50: 22.7 and 14.2 pt apart) is one duct at its axis.
    const edges = ductPage([{ code: "AS", color: BLUE }, { code: "AR", color: BLUE }],
      [{ color: BLUE, y: 300, band: 22.68 }, { color: BLUE, y: 500, band: 14.17 }], [text("AS 400x200", 150, 302), text("AR 250x200", 150, 502)]);
    expect(readDucts(edges)).toEqual([
      { network: "AS", dn: 400, notation: "x200", length_m: 5 },
      { network: "AR", dn: 250, notation: "x200", length_m: 5 },
    ]);
    // One run per duct at its axis, its section wide: never each edge a run, one of them left without its network.
    expect((readAt50(edges).networks?.runs ?? []).map(({ network, width_pt, segment }) => [network, Math.round(width_pt), Math.round(segment.y0)]))
      .toEqual([["AS", 23, 300], ["AR", 14, 500]]);
  });
});

describe("the band of a duct sized by its diameter alone, and a wide duct of a shared colour", () => {
  const legend = [{ code: "AS", color: BLUE }, { code: "AR", color: RED }];
  /** 1000 mm at 1/50: 20 mm on paper. */
  const METRE_WIDE = 56.69;

  it("bundles a duct labelled « Ø 1000 » to its axis at its own width", () => {
    const page = ductPage(legend, [{ color: BLUE, y: 300, band: METRE_WIDE }], [text("Ø 1000", 150, 302)]);
    expect(readDucts(page)).toEqual([{ network: "AS", dn: 1000, notation: "Ø", length_m: 5 }]);
    expect((readAt50(page).networks?.runs ?? []).map(({ width_pt }) => Math.round(width_pt))).toEqual([57]);
  });

  it("never widens the ducts' band by a diameter printed away from them", () => {
    // Two 200 mm ducts 35 pt apart (axis to axis): a 1000 mm band would take their four edges as one.
    const page = ductPage(legend, [{ color: BLUE, y: 300, band: 11.34 }, { color: BLUE, y: 335, band: 11.34 }],
      [text("AS 200x200", 150, 302), text("AS 200x200", 150, 337), text("Ø 1000", 800, 700)]);
    expect((readAt50(page).networks?.runs ?? []).map(({ network, segment }) => [network, Math.round(segment.y0)])).toEqual([["AS", 300], ["AS", 335]]);
  });

  it("sizes each section of a shared-colour duct by its own label, a size printed alone included", () => {
    // AS and AR in one colour: a 400x200 leg labelled with its network, then a 200x200 leg labelled with its size alone.
    const elbow = (shared: boolean) => ductPage([{ code: "AS", color: BLUE }, { code: "AR", color: shared ? BLUE : RED }],
      [{ color: BLUE, y: 300, band: 22.68 }],
      [text("AS 400x200", 150, 302), { ...text("200x200", 100 + FIVE_M + 2, 420), angle: Math.PI / 2 }],
      [{ color: BLUE, x: 100 + FIVE_M, from: 300 + 22.68 / 2, band: 11.34 }]);
    const sections = (shared: boolean) => readDucts(elbow(shared)).map(({ network, dn, notation }) => [network, dn, notation]);
    expect(sections(false)).toEqual(expect.arrayContaining([["AS", 400, "x200"], ["AS", 200, "x200"]]));
    expect(sections(true)).toEqual(sections(false));
  });

  it("joins a branch of a shared colour to a main of the network its label names", () => {
    // Codex's case: a 1000 mm AS main, and a branch drawn from its edge in a colour AS and AR share, labelled AS.
    const GREEN = "#00a050";
    const tee = (branch: string) => (readAt50(ductPage([{ code: "AS", color: BLUE }, { code: "AS", color: GREEN }, { code: "AR", color: GREEN }],
      [{ color: BLUE, y: 300, band: METRE_WIDE }], [text("AS Ø 1000", 150, 302), { ...text("AS Ø 1000", 252, 450), angle: Math.PI / 2 }],
      [{ color: branch, x: 250, from: 300 + METRE_WIDE / 2, band: METRE_WIDE }])).networks?.runs ?? [])
      .map(({ network, length_pt }) => [network, Math.round(length_pt)]);
    const joined = [["AS", Math.round(FIVE_M)], ["AS", Math.round(FIVE_M + METRE_WIDE / 2)]];
    expect(tee(BLUE)).toEqual(expect.arrayContaining(joined));
    expect(tee(GREEN)).toEqual(expect.arrayContaining(joined));
  });

  it("keeps apart two ducts of a shared colour ending near each other, their labels naming two networks", () => {
    // A 20 pt AS duct ending 15 pt before the axis of an AR duct starting 10 pt below its own: joined at the crossing of
    // their axes, one component would carry both labels and neither would be measured.
    const elbow = (arColor: string, arLabel: boolean) => ductPage([{ code: "AS", color: BLUE }, { code: "AR", color: arColor }],
      [{ color: BLUE, y: 300, band: 20 }],
      [text("AS 350x200", 150, 302), ...(arLabel ? [{ ...text("AR 350x200", 396, 400), angle: Math.PI / 2 }] : [])],
      [{ color: arColor, x: 100 + FIVE_M + 15, from: 310, band: 20 }]);
    const apart = [{ network: "AS", dn: 350, notation: "x200", length_m: 5 }, { network: "AR", dn: 350, notation: "x200", length_m: 5 }];
    expect(readDucts(elbow(RED, true))).toEqual(expect.arrayContaining(apart));
    expect(readDucts(elbow(BLUE, true))).toEqual(expect.arrayContaining(apart));
    expect(readDucts(elbow(BLUE, true))).toHaveLength(2);
    // Its leg without a label is the labelled leg's, joined at their elbow.
    expect(readDucts(elbow(BLUE, false))).toEqual([{ network: "AS", dn: 350, notation: "x200", length_m: 10.4 }]);
  });

  it("measures the whole main of a tee printed near its end, the branch from the main's axis", () => {
    // Codex's case: a 5 m main 1000 mm wide, its branch's axis 33.46 pt before its end, drawn from its edge.
    const page = ductPage(legend, [{ color: BLUE, y: 300, band: METRE_WIDE }], [text("AS Ø 1000", 150, 302)],
      [{ color: BLUE, x: 100 + FIVE_M - 33.46, from: 300 + METRE_WIDE / 2, band: METRE_WIDE }]);
    const runs = (readAt50(page).networks?.runs ?? []).map(({ network, length_pt }) => [network, Math.round(length_pt)]);
    expect(runs).toEqual(expect.arrayContaining([["AS", Math.round(FIVE_M)], ["AS", Math.round(FIVE_M + METRE_WIDE / 2)]]));
    expect(runs).toHaveLength(2);
  });

  it("extends an oblique branch drawn from a main's edge to the main's axis", () => {
    // Codex's case: a 200 mm branch leaving a 1000 mm main at 31°, its edges drawn from the main's lower edge, its axis
    // 300 pt long from the crossing of the axes at (250, 300).
    const c = Math.cos((31 * Math.PI) / 180), s = Math.sin((31 * Math.PI) / 180), half = 11.34 / 2, edge = 300 + METRE_WIDE / 2;
    const branch = [half, -half].map((k) => {
      const at = (t: number) => [250 + t * c - k * s, 300 + t * s + k * c];
      return { color: BLUE, points: [...at((edge - 300 - k * c) / s), ...at(300)] };
    });
    const runs = (readAt50(ductPage(legend, [{ color: BLUE, y: 300, band: METRE_WIDE }], [text("AS Ø 1000", 150, 302)], [], branch))
      .networks?.runs ?? []).map(({ network, length_pt }) => [network, Math.round(length_pt)]);
    expect(runs).toEqual(expect.arrayContaining([["AS", 283], ["AS", 300]]));
  });

  it("keeps a short duct crossing a wider one from beyond both its edges, dropping a joint drawn across it", () => {
    // Codex's case: a 20 pt duct 100 pt long (1.76 m) across a 1000 mm main; a joint is one stroke from edge to edge.
    const across = (verticals: Parameters<typeof ductPage>[3]) => (readAt50(ductPage(legend, [{ color: BLUE, y: 300, band: METRE_WIDE }],
      [text("AS Ø 1000", 150, 302)], verticals)).networks?.runs ?? []).map(({ network, length_pt }) => [network, Math.round(length_pt)]);
    expect(across([{ color: BLUE, x: 250, from: 250, band: 20, length: 100 }])).toEqual(expect.arrayContaining([["AS", 283], ["AS", 100]]));
    expect(across([{ color: BLUE, x: 250, from: 300 - METRE_WIDE / 2 - 2, band: 0, length: METRE_WIDE + 4 }])).toEqual([["AS", 283]]);
  });

  it("never takes a pipe's or a fitting's callout without a network for a duct's size", () => {
    // Codex's case: « Cuivre Ø 22 » or « Diffuseur Ø 600 » printed on a 400 mm AS duct sizes it, and widens its band.
    for (const callout of ["Cuivre Ø 22", "Diffuseur Ø 600"]) {
      const page = ductPage(legend, [{ color: BLUE, y: 300, band: 22.68 }], [text(callout, 150, 302)]);
      expect(readDucts(page)).toEqual([{ network: "AS", dn: null, notation: null, length_m: 5 }]);
    }
    expect(airDuctBand([{ ...label("Diffuseur Ø 600"), text: "Diffuseur Ø 600", centre: { x: 150, y: 302 } } as LabelBlock], 50,
      { segments: [{ x0: 100, y0: 300, x1: 400, y1: 300 }], width: A3.width, tips: () => [] })).toEqual({ gap: DUCT_BAND_FALLBACK_PT, width: DUCT_BAND_FALLBACK_PT });
    expect(airDuctBand([{ ...label("Ø 600"), text: "Ø 600", centre: { x: 150, y: 302 } } as LabelBlock], 50,
      { segments: [{ x0: 100, y0: 300, x1: 400, y1: 300 }], width: A3.width, tips: () => [] }).width).toBeGreaterThan(DUCT_BAND_FALLBACK_PT);
  });

  it("leaves no label incomplete for a duct sized by its diameter alone, a diameter away from the ducts still", () => {
    // Codex's case: « Ø 400 » on an AS duct is its size; the page's incomplete labels keep its pipes from being exploited.
    const at = (x: number, y: number) => readAt50(ductPage(legend, [{ color: BLUE, y: 300, band: 22.68 }], [text("Ø 400", x, y)])).networks?.labels.incomplete;
    expect(at(150, 302)).toBe(0);
    expect(at(800, 700)).toBe(1);
  });

  it("attaches a label printed beside a wide duct of a colour two air networks share", () => {
    const shared = ductPage([{ code: "AS", color: BLUE }, { code: "AR", color: BLUE }], [{ color: BLUE, y: 300, band: METRE_WIDE }],
      [text("AS Ø 1000", 150, 300 - METRE_WIDE / 2 - 2)]);
    expect(readDucts(shared)).toEqual([{ network: "AS", dn: 1000, notation: "Ø", length_m: 5 }]);
  });
});
