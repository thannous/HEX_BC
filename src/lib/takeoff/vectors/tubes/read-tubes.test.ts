import { describe, expect, it } from "vitest";

import { bridgeSummary } from "@/lib/takeoff/vectors/pipe-gaps";
import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import type { NetworkRun } from "@/lib/takeoff/vectors/measure";
import { buildPageModel } from "@/lib/takeoff/vectors/page-model";
import { readPageRisers, readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { scaleProvenByPipes } from "@/lib/takeoff/vectors/scale";
import { sizesDrawn } from "@/lib/takeoff/vectors/tubes/drawn-sizes";
import { runsBesideTubes } from "@/lib/takeoff/vectors/tubes/tube-runs";
import { cpuNow } from "@/test/cpu-time.test-utils";

// Pipes drawn at their true width: two edges as far apart as the outer diameter, at the scale of the sheet. Every sheet,
// code and length is fictional. What each test guards against:
// - a pipe measured on one of its edges, twice, or short of its fittings; a size taken from another pipe's label;
// - a scale proven by walls, or by pipes that fit another scale as well;
// - an axis, an insulation or a symbol read as a pipe; a pipe named by the legend against its own printed name.

const SCALE = 50;
/** Sheet points of a site millimetre. */
const PT = 72 / 25.4 / SCALE;
const BLUE = "#0000ff", RED = "#ff0000", ORANGE = "#ff8000", GREEN = "#00a000", GREY = "#808080", BLACK = "#000000";

type Stroke = { color: string; points: readonly number[]; width?: number; dash?: string; layer?: string };
type Part = { strokes?: readonly Stroke[]; texts?: readonly VectorText[] };
type Site = readonly [x: number, y: number];

function text(str: string, x: number, y: number, height = 6, angle = 0): VectorText {
  return { str, x, y, width: Math.round(0.55 * height * str.length * 100) / 100, height, angle };
}

/** One A1 sheet. `grid`: the step a printer driver rounds every coordinate to. */
function sheet(parts: readonly Part[], grid = 0): VectorPageExtraction {
  const groups: VectorGroupKey[] = [], paths: VectorPath[] = [], points: number[] = [];
  const round = (value: number) => (grid ? Math.round(value / grid) * grid : value);
  for (const { color, points: line, width = 0.25, dash = null, layer = null } of parts.flatMap(({ strokes = [] }) => strokes)) {
    let group = groups.findIndex((key) => key.color === color && key.width === width && key.dash === dash && key.layer === layer);
    if (group < 0) group = groups.push({ layer, color, width, dash }) - 1;
    paths.push({ group, start: points.length / 2, count: line.length / 2, closed: false });
    points.push(...line.map(round));
  }
  return {
    page: 1, pages: 1, width: 2383.94, height: 1683.78, userUnit: 1, rotate: 0, layers: [...new Set(groups.flatMap(({ layer }) => layer ?? []))].map((id) => ({ id, name: id, visible: true })), groups, paths,
    texts: parts.flatMap(({ texts = [] }) => texts), points: Float32Array.from(points),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

/** Site millimetres to sheet points, the drawing starting past the title block. */
const at = ([x, y]: Site): [number, number] => [100 + x * PT, 200 + y * PT];

/** The two edges of a straight tube, `aside` millimetres from its axis. */
function edges(color: string, aside: number, from: Site, to: Site, style: Pick<Stroke, "dash" | "width"> = {}): Stroke[] {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]), nx = (from[1] - to[1]) / length, ny = (to[0] - from[0]) / length;
  return [aside, -aside].map((by) => ({ color, ...style, points: [...at([from[0] + nx * by, from[1] + ny * by]), ...at([to[0] + nx * by, to[1] + ny * by])] }));
}
const axis = (color: string, from: Site, to: Site): Stroke => ({ color, points: [...at(from), ...at(to)] });
const tube = (color: string, outer: number, from: Site, to: Site, withAxis = false): Part =>
  ({ strokes: [...edges(color, outer / 2, from, to), ...(withAxis ? [axis(color, from, to)] : [])] });

/** A label above and left of a point of the drawing, its dark leader ending there. */
function label(str: string, tip: Site): Part {
  const [x, y] = at(tip), row = text(str, x - 60, y - 40);
  return { texts: [row], strokes: [{ color: BLACK, points: [row.x - 2, row.y + 1, row.x + row.width + 2, row.y + 1] }, { color: BLACK, points: [row.x - 2, row.y + 1, x, y] }] };
}

const legend = (...rows: readonly (readonly [code: string, color: string])[]): Part => ({
  texts: rows.map(([code], row) => text(code, 40, 40 + 16 * row, 8)),
  strokes: rows.map(([, color], row) => ({ color, points: [80, 36 + 16 * row, 120, 36 + 16 * row] })),
});
const titleBlock = (scale: string): Part => ({ texts: [text(`Échelle : ${scale}`, 2100, 1600, 8)] });
const NETWORKS = legend(["EF", BLUE], ["ECS", RED], ["EU", ORANGE]);

/** Copper and cast iron pipes 2 m apart, each with its label: what a page needs to prove how it draws. */
const labelled = (withAxis = false): readonly Part[] => [
  tube(BLUE, 22, [0, 0], [10_000, 0], withAxis), label("EF - Cuivre DN 22", [5_000, 0]),
  tube(BLUE, 28, [0, 2_000], [8_000, 2_000], withAxis), label("EF - Cuivre DN 28", [4_000, 2_000]),
  tube(BLUE, 54, [0, 4_000], [6_000, 4_000], withAxis), label("EF - Cuivre DN 54", [3_000, 4_000]),
  tube(RED, 22, [0, 6_000], [10_000, 6_000], withAxis), label("ECS - Cuivre DN 22", [5_000, 6_000]),
  tube(RED, 28, [0, 8_000], [8_000, 8_000], withAxis), label("ECS - Cuivre DN 28", [4_000, 8_000]),
  tube(ORANGE, 110, [0, 10_000], [12_000, 10_000], withAxis), label("EU - Fonte DN 100", [6_000, 10_000]),
];

const LABELLED = labelled();

const read = (parts: readonly Part[], grid = 0) => readVectorPage(sheet(parts, grid), { clock: () => 0 });
type Reading = ReturnType<typeof read>;
const metres = (length_pt: number) => Math.round((length_pt / PT / 1000) * 100) / 100;
/** The pipes a reading counts, as « network DN size: metres ». */
const pipes = (reading: Reading) => (reading.networks?.runs ?? []).filter((run) => run.network && !run.reviewExtent)
  .map((run) => `${run.network} ${run.notation} ${run.dn}: ${metres(run.length_pt)}`).sort();
const review = (reading: Reading) => (reading.networks?.runs ?? []).filter((run) => run.reviewExtent).map((run) => metres(run.length_pt));

const LABELLED_PIPES = ["ECS DN 22: 10", "ECS DN 28: 8", "EF DN 22: 10", "EF DN 28: 8", "EF DN 54: 6", "EU DN 100: 12"];

describe("pipes drawn at their true width", () => {
  it("measures each pipe once on its axis, sized by its width, whatever its label's way of printing a size", () => {
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED]);
    expect(pipes(reading)).toEqual(LABELLED_PIPES);
    expect(review(reading)).toEqual([]);
    expect(reading.networks?.totals.find(({ network, dn }) => network === "EU" && dn === 100)).toMatchObject({ material: "fonte", length_m: 12 });
  });

  it("sizes a pipe no label points at by its own width, never by the nearest label of its network", () => {
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED, tube(BLUE, 54, [0, 300], [5_000, 300]), tube(BLUE, 22, [7_000, 4_000], [10_000, 4_000])]);
    expect(pipes(reading)).toEqual([...LABELLED_PIPES, "EF DN 54: 5", "EF DN 22: 3"].sort());
  });

  it("proves the scale of the sheet by its pipes, and leaves unchecked a printed scale they contradict", () => {
    expect(read([titleBlock("1/50"), NETWORKS, ...LABELLED]).scale).toMatchObject({ status: "verified", denominator: 50, pipes: { matched: 6, labels: 6 } });
    const wrong = read([titleBlock("1/100"), NETWORKS, ...LABELLED]).scale;
    expect(wrong.status).toBe("unverified");
    expect(wrong.pipes).toBeUndefined();
    // Without a printed scale, six labels are too few; twelve are enough.
    expect(read([NETWORKS, ...LABELLED]).scale.status).toBe("unverified");
    const twice = LABELLED.flatMap((part): Part[] => [part, {
      texts: part.texts?.map((entry) => ({ ...entry, y: entry.y + 700 })),
      strokes: part.strokes?.map((stroke) => ({ ...stroke, points: stroke.points.map((value, index) => (index % 2 ? value + 700 : value)) })),
    }]);
    expect(read([NETWORKS, ...twice]).scale).toMatchObject({ status: "verified", denominator: 50, pipes: { matched: 12, labels: 12 } });
  });

  it("does not let a number without a size's sign deny a scale the pipes prove", () => {
    // Six lines in pairs, 60 mm apart: no pipe of 125 mm.
    const beside = (str: string) => [0, 1, 2, 3, 4, 5].flatMap((k): Part[] => [tube(ORANGE, 60, [14_000, 2_000 * k], [20_000, 2_000 * k]), label(str, [17_000, 2_000 * k])]);
    expect(read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...beside("PVC 125")]).scale).toMatchObject({ status: "verified", denominator: 50, pipes: { matched: 6, labels: 6 } });
    expect(read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...beside("PVC Ø125")]).scale.status).toBe("unverified");
  });

  it("proves the printed scale of a sheet where the views of its file deny it, and no other", () => {
    const denied = (scale: string) => readVectorPage({ ...sheet([titleBlock(scale), { texts: [text("Format : A1", 2100, 1625, 8)] }, NETWORKS, ...LABELLED]), viewScales: [] }, { clock: () => 0 }).scale;
    expect(denied("1/50")).toMatchObject({ status: "verified", denominator: 50, pipes: { matched: 6, labels: 6 } });
    expect(denied("1/100")).toMatchObject({ status: "unverified", denominator: null });
  });

  it("lets many pipes, never a few, overrule a number read as a dimension of another scale; several scales overrule them all", () => {
    const { scale } = read([titleBlock("1/50"), NETWORKS]);
    const cote = { text: "7", value_m: 7, measured_m: 3, consistent: false } as (typeof scale.cotes)[number];
    const mismatch = { ...scale, status: "unverified" as const, reason: "dimension_mismatch" as const, denominator: null, cotes: [cote, cote] };
    const by = (matched: number) => () => ({ denominator: SCALE, matched, labels: 40 });
    expect(scaleProvenByPipes(mismatch, by(20))).toMatchObject({ status: "verified", reason: null, denominator: SCALE, pipes: { matched: 20, labels: 40 } });
    expect(scaleProvenByPipes(mismatch, by(19))).toBe(mismatch);
    const several = { ...mismatch, reason: "ambiguous_scale" as const, cotes: [] };
    expect(scaleProvenByPipes(several, by(40))).toBe(several);
  });

  it("proves nothing by labels whose pipes are single lines", () => {
    const lines = LABELLED.map((part) => (part.texts ? part : { strokes: part.strokes?.slice(0, 1) }));
    const reading = read([titleBlock("1/50"), NETWORKS, ...lines]);
    expect(reading.scale).toMatchObject({ status: "unverified" });
    expect(reading.scale.pipes).toBeUndefined();
  });

  it("measures the fittings on the axis: an elbow to the crossing, a reducer to its middle, a branch to the main's axis", () => {
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED,
      // An elbow: both tubes stop 60 mm short of the corner (15 000, 0).
      tube(BLUE, 54, [12_000, 0], [14_940, 0]), tube(BLUE, 54, [15_000, 60], [15_000, 2_000]),
      // A reducer of 80 mm between a 54 and a 28.
      tube(BLUE, 54, [12_000, 4_000], [14_000, 4_000]), tube(BLUE, 28, [14_080, 4_000], [16_000, 4_000]),
      // A tee: the branch stops 40 mm short of the face of the main.
      tube(BLUE, 54, [12_000, 6_000], [16_000, 6_000]), tube(BLUE, 22, [14_000, 6_067], [14_000, 7_000]),
    ]);
    expect(pipes(reading)).toEqual([...LABELLED_PIPES,
      "EF DN 54: 3", "EF DN 54: 2", "EF DN 54: 2.04", "EF DN 28: 1.96", "EF DN 54: 4", "EF DN 22: 1"].sort());
  });

  it("measures a pipe to the centre of the riser it meets, never to a circle that is no riser", () => {
    const circle = (color: string, outer: number, [x, y]: Site): Part => ({ strokes: [{ color,
      points: Array.from({ length: 33 }, (_, step) => at([x + (outer / 2) * Math.cos((step * Math.PI) / 16), y + (outer / 2) * Math.sin((step * Math.PI) / 16)])).flat() }] });
    const measured = (...parts: readonly Part[]) => pipes(read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...parts])).filter((pipe) => !LABELLED_PIPES.includes(pipe));
    // Its own drop, whose elbow starts 40 mm short of the circle; a wider riser it enters.
    expect(measured(tube(BLUE, 54, [12_000, 0], [14_933, 0]), circle(BLUE, 54, [15_000, 0]))).toEqual(["EF DN 54: 3"]);
    expect(measured(tube(BLUE, 22, [12_000, 0], [14_950, 0]), circle(BLUE, 54, [15_000, 0]))).toEqual(["EF DN 22: 3"]);
    // Two pipes on one riser, each to its centre.
    expect(measured(tube(BLUE, 54, [12_000, 0], [14_933, 0]), circle(BLUE, 54, [15_000, 0]), tube(BLUE, 54, [15_000, 67], [15_000, 2_000]))).toEqual(["EF DN 54: 2", "EF DN 54: 3"]);
    // Another network's riser, one beside the pipe, one too far, the body of a valve, a hole smaller than the pipe.
    const alone = tube(BLUE, 54, [12_000, 0], [14_900, 0]);
    for (const other of [circle(RED, 54, [15_000, 0]), circle(BLUE, 54, [15_000, 60]), circle(BLUE, 54, [15_200, 0]), circle(BLUE, 120, [14_980, 0]), circle(BLUE, 22, [14_950, 0])]) {
      expect(measured(alone, other)).toEqual(["EF DN 54: 2.9"]);
    }
    // The same metres never twice: a fitting drawn over the pipe, or a piece set a little aside, lets the other one go on.
    const riser = circle(ORANGE, 110, [14_000, 13_000]), piece = (from: number, to: number, aside = 0) => tube(ORANGE, 110, [14_000 + from, 13_000 + aside], [14_000 + to, 13_000 + aside]);
    expect(measured(riser, piece(67, 3_000), piece(250, 330, 5))).toEqual(["EU DN 100: 0.08", "EU DN 100: 3"]);
    expect(measured(riser, piece(67, 240), piece(268, 3_000, 6))).toEqual(["EU DN 100: 0.24", "EU DN 100: 2.76"]);
    // An eccentric reducer, the bottoms of both pipes level: the smaller one starts where the larger one stops.
    for (const aside of [16, -16]) {
      expect(measured(circle(BLUE, 54, [15_000, 0]), tube(BLUE, 54, [14_920, 0], [14_967, 0]), tube(BLUE, 22, [12_000, aside], [14_900, aside]))).toEqual(["EF DN 22: 2.92", "EF DN 54: 0.08"]);
    }
  });

  it("crosses a passage something else covers in one pipe and says so, never an opening nor the foot of a loop", () => {
    const wall: Part = { strokes: [axis(GREY, [3_050, 11_000], [3_050, 13_000]), axis(GREY, [3_750, 11_000], [3_750, 13_000])] };
    const both = [tube(ORANGE, 110, [0, 12_000], [3_000, 12_000]), tube(ORANGE, 110, [3_800, 12_000], [6_000, 12_000])];
    const hidden = read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...both, wall]);
    expect(pipes(hidden)).toEqual([...LABELLED_PIPES, "EU DN 100: 6"].sort());
    expect(bridgeSummary(hidden.networks!.runs.find((run) => run.bridges?.length)!.bridges!)).toBe("1 passage masqué");
    expect(pipes(read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...both]))).toEqual([...LABELLED_PIPES, "EU DN 100: 3", "EU DN 100: 2.2"].sort());
    // A line across the opening, much thinner than it, hides none of it.
    const line: Part = { strokes: [axis(GREY, [3_400, 11_000], [3_400, 13_000])] };
    expect(pipes(read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...both, line]))).toEqual([...LABELLED_PIPES, "EU DN 100: 3", "EU DN 100: 2.2"].sort());
    // A pipe going around a column: its two ends face each other, each with an elbow of its own.
    const loop = [tube(BLUE, 54, [12_000, 0], [14_940, 0]), tube(BLUE, 54, [15_000, 60], [15_000, 740]), tube(BLUE, 54, [15_060, 800], [15_840, 800]),
      tube(BLUE, 54, [15_900, 740], [15_900, 60]), tube(BLUE, 54, [15_960, 0], [18_000, 0])];
    const column: Part = { strokes: [axis(GREY, [15_300, -200], [15_300, 200]), axis(GREY, [15_600, -200], [15_600, 200])] };
    expect(pipes(read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...loop, column])))
      .toEqual([...LABELLED_PIPES, "EF DN 54: 3", "EF DN 54: 0.8", "EF DN 54: 0.9", "EF DN 54: 0.8", "EF DN 54: 2.1"].sort());
  });

  it("reads two pipes side by side, not the space between them, even as wide as a pipe", () => {
    // 22 mm pipes, their edges 28 mm apart.
    const pair = [tube(BLUE, 22, [12_000, 0], [20_000, 0]), tube(BLUE, 22, [12_000, 50], [20_000, 50])];
    expect(pipes(read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...pair]))).toEqual([...LABELLED_PIPES, "EF DN 22: 8", "EF DN 22: 8"].sort());
  });

  // Second review of #1671: pipes in a row taken for the space between others, for half a pipe, or for a grating.
  it("reads every pipe of a row, whatever the space between two of them", () => {
    const row = (outer: number, step: number, count: number, jacket = 0) => Array.from({ length: count }, (_, id): Part => ({ strokes: [
      ...edges(BLUE, outer / 2, [12_000, step * id], [20_000, step * id]), ...(jacket ? edges(BLUE, outer / 2 + jacket, [12_000, step * id], [20_000, step * id]) : [])] }));
    const eight = (dn: number, count: number) => Array.from({ length: count }, () => `EF DN ${dn}: 8`);
    // Insulated: from the jacket of a pipe to that of the next but one, 54 mm; bare: as far apart as they are wide.
    expect(pipes(read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...row(22, 102, 5, 25)]))).toEqual([...LABELLED_PIPES, ...eight(22, 5)].sort());
    expect(pipes(read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...row(28, 56, 2)]))).toEqual([...LABELLED_PIPES, ...eight(28, 2)].sort());
    const mixed = [tube(BLUE, 54, [12_000, 0], [20_000, 0], true), tube(BLUE, 22, [12_000, 60], [20_000, 60], true)];
    expect(pipes(read([titleBlock("1/50"), NETWORKS, ...labelled(true), ...mixed]))).toEqual([...LABELLED_PIPES, "EF DN 54: 8", "EF DN 22: 8"].sort());
  });

  it("reads a row of short branches, all alike", () => {
    const branches = Array.from({ length: 8 }, (_, id) => tube(BLUE, 22, [12_000 + 400 * id, 27], [12_000 + 400 * id, 427]));
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED, tube(BLUE, 54, [11_800, 0], [15_200, 0]), ...branches]);
    expect(pipes(reading)).toEqual([...LABELLED_PIPES, "EF DN 54: 3.4", ...branches.map(() => "EF DN 22: 0.43")].sort());
    expect(review(reading)).toEqual([]);
  });

  it("leaves to a member a pipe drawn against another one, when its label alone says it is there", () => {
    // The strokes of its neighbours lie where those of a wider pipe around it would.
    const row = ([[28, 0], [54, 81], [42, 169]] as const).flatMap(([outer, y], id) => [tube(BLUE, outer, [12_000, y], [20_000, y], true), label(`EF - Cuivre DN ${outer}`, [13_000 + 1_200 * id, y])]);
    const reading = read([titleBlock("1/50"), NETWORKS, ...labelled(true), ...row]);
    expect(pipes(reading)).toEqual([...LABELLED_PIPES, "EF DN 28: 8", "EF DN 42: 8"].sort());
    expect(reading.networks!.runs.filter((run) => run.reviewExtent).map(({ dn, attached }) => [dn, attached])).toEqual([[54, "label"]]);
  });

  it("makes no pipe of a hatch drawn in the colour of a network", () => {
    // Some of its lines are always as far apart as a 22 or a 54 mm pipe is wide.
    for (const step of [5, 11, 22, 54]) {
      const hatch: Part = { strokes: Array.from({ length: 40 }, (_, row) => axis(BLUE, [12_000, step * row], [16_000, step * row])) };
      expect(pipes(read([titleBlock("1/50"), NETWORKS, ...LABELLED, hatch]))).toEqual(LABELLED_PIPES);
    }
  });

  it("gives each pipe the network its own labels print when several share one colour", () => {
    const drains = [
      tube(ORANGE, 110, [0, 0], [8_000, 0]), label("EU - PVC Ø 110", [2_000, 0]), tube(ORANGE, 110, [0, 2_000], [7_000, 2_000]), label("EU - PVC Ø 110", [2_000, 2_000]),
      tube(ORANGE, 110, [0, 4_000], [10_000, 4_000]), label("EP - PVC Ø 110", [2_000, 4_000]), tube(ORANGE, 110, [0, 6_000], [9_000, 6_000]), label("EP - PVC Ø 110", [2_000, 6_000]),
      tube(ORANGE, 50, [0, 8_000], [4_000, 8_000]), label("EU - PVC Ø 50", [2_000, 8_000]), tube(ORANGE, 50, [0, 10_000], [3_000, 10_000]), label("EU - PVC Ø 50", [2_000, 10_000]),
      tube(ORANGE, 160, [0, 12_000], [5_000, 12_000]), label("EP - PVC Ø 160", [2_000, 12_000])];
    // Without a label: a branch of the rainwater pipe, and a pipe nothing tells the network of.
    const branch = tube(ORANGE, 110, [9_000, 4_095], [9_000, 5_500]), alone = tube(ORANGE, 110, [14_000, 0], [17_000, 0]);
    const reading = read([titleBlock("1/50"), ...drains, branch, alone]);
    expect(pipes(reading)).toEqual(["EU Ø 110: 8", "EU Ø 110: 7", "EU Ø 50: 4", "EU Ø 50: 3", "EP Ø 110: 10", "EP Ø 110: 9", "EP Ø 110: 1.5", "EP Ø 160: 5"].sort());
    const unknown = reading.networks!.runs.filter((run) => !run.network && metres(run.length_pt) === 3);
    expect(unknown).toHaveLength(1);
    expect(unknown[0].candidates).toEqual(["EU", "EP"]);
  });

  it("gives what a member says of a shared colour to the pipe nothing else names, and to no other", () => {
    const pair = (code: string, y: number) => [tube(ORANGE, 110, [0, y], [8_000, y]), label(`${code} - PVC Ø 110`, [2_000, y]), tube(ORANGE, 110, [0, y + 2_000], [7_000, y + 2_000]), label(`${code} - PVC Ø 110`, [2_000, y + 2_000])];
    const drawing = sheet([titleBlock("1/50"), legend(["EU", ORANGE], ["EP", ORANGE]), ...pair("EU", 1_000), ...pair("EP", 6_000), tube(ORANGE, 50, [0, 12_000], [4_000, 12_000]), label("EU - PVC Ø 50", [2_000, 12_000]),
      tube(ORANGE, 160, [0, 14_000], [5_000, 14_000]), label("EP - PVC Ø 160", [2_000, 14_000]), tube(ORANGE, 110, [14_000, 0], [17_000, 0])]);
    const answered = (answer?: "EU" | "EV" | "autre") => readVectorPage(drawing, { clock: () => 0, ...(answer && { correspondences: new Map([[`c:${ORANGE}|w:0.25|d:`, answer]]), correspondenceSource: "user" }) });
    const unnamed = (reading: Reading) => reading.networks!.runs.filter((run) => !run.network).map((run) => metres(run.length_pt));
    const before = answered(), labels = pipes(before);
    expect(labels).toEqual(["EP Ø 110: 7", "EP Ø 110: 8", "EP Ø 160: 5", "EU Ø 110: 7", "EU Ø 110: 8", "EU Ø 50: 4"]);
    expect(unnamed(before)).toEqual([3]);
    for (const network of ["EU", "EV"] as const) {
      expect(pipes(answered(network))).toEqual([...labels, `${network} Ø 110: 3`].sort());
      expect(unnamed(answered(network))).toEqual([]);
    }
    expect(pipes(answered("autre"))).toEqual(labels);
    expect(unnamed(answered("autre"))).toEqual([]);
  });

  it("believes the label of a pipe before the colour's network, and before the other labels of its size", () => {
    const drain = (code: string, y: number) => [tube(ORANGE, 110, [0, y], [6_000, y]), label(`${code} - PVC Ø 110`, [3_000, y])];
    for (const [waste, soil] of [[2, 3], [3, 2]]) {
      const drains = [...Array.from({ length: waste }, (_, id) => drain("EU", 1_500 * id)), ...Array.from({ length: soil }, (_, id) => drain("EV", 6_000 + 1_500 * id))].flat();
      const small = [0, 1_500, 3_000].flatMap((y) => [tube(ORANGE, 50, [12_000, y], [18_000, y]), label("EU - PVC Ø 50", [15_000, y])]);
      // The legend gives the colour to waste water alone.
      expect(pipes(read([titleBlock("1/50"), NETWORKS, ...drains, ...small])))
        .toEqual([...Array.from({ length: waste }, () => "EU Ø 110: 6"), ...Array.from({ length: soil }, () => "EV Ø 110: 6"), ...small.slice(3).map(() => "EU Ø 50: 6")].sort());
    }
  });

  it("finds the nearest label of a long network at once", () => {
    // One pipe of 2 000 stretches joined by elbows, no label of its size on it.
    const turns: Site[] = [[0, 13_000]];
    for (let id = 0; id < 2_000; id += 1) { const [x, y] = turns[id]; turns.push(id % 2 ? [x, y + (id % 4 === 1 ? 600 : -600)] : [x + 600, y]); }
    const joints = turns.slice(1).map((to, id) => { const from = turns[id], along = to[0] > from[0]; return along ? [[from[0] + 14, from[1]], [to[0] - 14, to[1]]] as const
      : [[from[0], from[1] + 14 * Math.sign(to[1] - from[1])], [to[0], to[1] - 14 * Math.sign(to[1] - from[1])]] as const; });
    const page = sheet([titleBlock("1/50"), NETWORKS, ...LABELLED, ...joints.map(([from, to]) => tube(BLUE, 28, from, to))]);
    const started = cpuNow(), reading = readVectorPage(page);
    // 60 s when each stretch searched the whole network; well under one now.
    expect(cpuNow() - started).toBeLessThan(15_000);
    expect(reading.networks!.runs.length).toBeGreaterThan(1_900);
  });

  it("keeps the lines of the networks a mixed sheet draws in single line, and those of its rectangular ducts", () => {
    const drains = [[110, 0], [110, 2_000], [50, 4_000], [50, 6_000], [40, 8_000]].flatMap(([outer, y]) => [tube(ORANGE, outer, [0, y], [8_000, y]), label(`EU - PVC Ø ${outer}`, [4_000, y])]);
    const water = [{ strokes: [axis(BLUE, [12_000, 0], [22_000, 0]), axis(BLUE, [22_000, 0], [22_000, 1_500])] }, label("EF - Cuivre DN 22", [16_000, 0])];
    const reading = read([titleBlock("1/50"), NETWORKS, ...drains, ...water]);
    expect(pipes(reading)).toEqual(["EU Ø 110: 8", "EU Ø 110: 8", "EU Ø 50: 8", "EU Ø 50: 8", "EU Ø 40: 8", "EF DN 22: 10", "EF DN 22: 1.5"].sort());
    expect(review(reading)).toEqual([]);
  });

  it("leaves to a member, with its label, a single line of a network drawn as tubes, even along another network's pipe", () => {
    const line = [{ strokes: [axis(BLUE, [12_000, 0], [15_000, 0])] }, label("EF - Cuivre DN 22", [13_500, 0])];
    const along = [tube(ORANGE, 110, [12_000, 4_000], [20_000, 4_000]), { strokes: [axis(BLUE, [12_000, 4_030], [16_000, 4_030])] }];
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...line, ...along]);
    expect(pipes(reading)).toEqual([...LABELLED_PIPES, "EU DN 100: 8"].sort());
    expect(reading.networks!.runs.filter((run) => run.reviewExtent).map((run) => [metres(run.length_pt), run.network, run.dn]))
      .toEqual(expect.arrayContaining([[3, "EF", 22], [4, "EF", null]]));
  });

  it("insulates the pipe its label says insulated and what continues it, no other pipe of its size", () => {
    const main = [tube(BLUE, 28, [12_000, 0], [16_000, 0]), label("EF - Cuivre DN 28 + calo", [14_000, 0]), tube(BLUE, 28, [16_000, 54], [16_000, 3_000])];
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...main, tube(BLUE, 28, [20_000, 0], [25_000, 0])]);
    const insulated = reading.networks!.runs.filter((run) => run.insulated).map((run) => metres(run.length_pt));
    expect(insulated.sort()).toEqual([3, 4]);
    expect(pipes(reading)).toContain("EF DN 28: 5");
  });

  it("reads a size printed by its two diameters at the outer one", () => {
    const pairs = [[20, 22], [26, 28], [52, 54]].flatMap(([inner, outer], row) => [tube(BLUE, outer, [0, 2_000 * row], [8_000, 2_000 * row]), label(`EF - Cuivre Ø ${inner}/${outer}`, [4_000, 2_000 * row]),
      tube(RED, outer, [12_000, 2_000 * row], [18_000, 2_000 * row]), label(`ECS - Cuivre Ø ${inner}/${outer}`, [15_000, 2_000 * row])]);
    const reading = read([titleBlock("1/50"), NETWORKS, ...pairs]);
    expect(reading.scale).toMatchObject({ status: "verified", pipes: { matched: 6, labels: 6 } });
    expect(pipes(reading)).toEqual(["EF Ø 20: 8", "EF Ø 26: 8", "EF Ø 52: 8", "ECS Ø 20: 6", "ECS Ø 26: 6", "ECS Ø 52: 6"].sort());
  });

  it("proves no scale on a sheet printed to fit, nor by a few labels among many that disagree", () => {
    const shrunk = (by: number) => {
      const page = sheet(LABELLED), printed = titleBlock("1/50").texts!;
      const texts = page.texts.map((entry) => ({ ...entry, x: entry.x * by, y: entry.y * by }));
      return readVectorPage({ ...page, points: page.points.map((value) => value * by), texts: [...texts, ...printed] }, { clock: () => 0 }).scale.status;
    };
    expect([1, 0.97, 0.94].map(shrunk)).toEqual(["verified", "unverified", "unverified"]);
    const lines = Array.from({ length: 12 }, (_, row): readonly Part[] => [tube(BLUE, 75, [12_000, 1_000 * row], [20_000, 1_000 * row]), label("EF - Cuivre DN 22", [16_000, 1_000 * row])]).flat();
    expect(read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...lines]).scale.status).toBe("unverified");
  });

  it("counts the strokes too short to be reviewed among those left out", () => {
    const page = [titleBlock("1/50"), NETWORKS, ...LABELLED];
    const short: Part = { strokes: [axis(BLUE, [12_000, 0], [12_300, 0])] };
    expect(read([...page, short]).networks!.excluded.segments).toBe(read(page).networks!.excluded.segments + 1);
    // Joined to a longer one, it is reviewed with it.
    const row: Part = { strokes: [axis(BLUE, [12_000, 0], [12_300, 0]), axis(BLUE, [12_300, 0], [12_300, 600])] };
    expect(review(read([...page, row]))).toEqual([0.3, 0.6]);
  });

  it("takes neither an insulation, dashed or not, nor an axis for a pipe", () => {
    const insulated = (color: string, outer: number, y: number, dash?: string): Part[] => [
      tube(color, outer, [12_000, y], [20_000, y], true), { strokes: edges(color, outer / 2 + 25, [12_000, y], [20_000, y], dash ? { dash } : {}) }];
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...insulated(BLUE, 54, 0), ...insulated(BLUE, 28, 2_000, "3,2@0"), ...insulated(RED, 28, 4_000)]);
    expect(pipes(reading)).toEqual([...LABELLED_PIPES, "EF DN 54: 8", "EF DN 28: 8", "ECS DN 28: 8"].sort());
  });

  it("reads the sizes of a page printed to a file, its coordinates rounded to 600 dots an inch", () => {
    // Thin walls around, as many strokes as a plan has: the step shows in where they all fall.
    const walls: Part = { strokes: Array.from({ length: 60 }, (_, row) => axis(GREY, [25_000, 173 * row], [28_000, 173 * row])) };
    const page = [titleBlock("1/50"), NETWORKS, ...LABELLED, walls, tube(BLUE, 28, [12_000, 500], [17_000, 500])];
    expect(pipes(read(page, 72 / 600))).toEqual([...LABELLED_PIPES, "EF DN 28: 5"].sort());
  });

  it("reads grey pipes by two labels of their own, and no grey wall as wide as a pipe", () => {
    const wall = tube(GREY, 110, [12_000, 12_000], [20_000, 12_000]);
    expect(pipes(read([titleBlock("1/50"), NETWORKS, ...LABELLED, wall]))).toEqual(LABELLED_PIPES);
    const drains = [tube(GREY, 110, [12_000, 0], [20_000, 0]), label("EUG PVC Ø 110", [16_000, 0]), tube(GREY, 110, [12_000, 2_000], [18_000, 2_000]), label("EUG PVC Ø 110", [15_000, 2_000])];
    expect(pipes(read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...drains]))).toEqual([...LABELLED_PIPES, "EUG Ø 110: 8", "EUG Ø 110: 6"].sort());
  });

  it("makes no pipe of a wall as thick as a printed size, once its colour is said to draw walls", () => {
    const page = sheet([titleBlock("1/50"), NETWORKS, ...LABELLED, ...[0, 2_000, 4_000].flatMap((y) => [
      tube(GREEN, 110, [14_000, y], [20_000, y]), label("EU - Fonte DN 100", [17_000, y])])]);
    const walls = readVectorPage(page).groups.filter((group) => group.colors.includes(GREEN));
    expect(walls).toHaveLength(1);
    const said = new Map(walls.map(({ id }) => [id, "mur"] as const));
    expect(pipes(readVectorPage(page, { correspondences: said, correspondenceSource: "user" }))).toEqual(LABELLED_PIPES);
    // Nobody said so: the printed size is believed, even against a model's guess.
    const pipesToo = [...LABELLED_PIPES, ...Array.from({ length: 3 }, () => "EU DN 100: 6")].sort();
    expect(pipes(readVectorPage(page))).toEqual(pipesToo);
    expect(pipes(readVectorPage(page, { decisions: new Map(walls.map(({ id }) => [id, { class: "mur", confidence: 1 } as const])) }))).toEqual(pipesToo);
  });

  it("takes from the legend the material of a size only the legend prints it with", () => {
    const row = (specification: string): Part => ({ texts: [text(specification, 40, 100, 8)], strokes: [{ color: GREEN, points: [260, 96, 300, 96] }] });
    const bare = [0, 1_000].flatMap((y) => [tube(GREEN, 22, [14_000, y], [20_000, y], true), label("EF DN 22", [17_000, y])]);
    const materials = (specification: string) => read([titleBlock("1/50"), NETWORKS, row(specification), ...LABELLED, ...bare]).networks!.runs
      .filter((run) => run.label === "EF DN 22").map(({ material, materialLegend }) => [material, materialLegend]);
    expect(materials("EF · cuivre · DN 22")).toEqual([["cuivre", "EF · cuivre · DN 22"], ["cuivre", "EF · cuivre · DN 22"]]);
    expect(materials("EF · cuivre · DN 28")).toEqual([[null, undefined], [null, undefined]]);
  });

  it("names a pen by the code printed along its pipes, against a legend that says otherwise", () => {
    const mislabelled = legend(["EF", BLUE], ["ECS", RED], ["EU", ORANGE], ["EP", GREEN]);
    // No label points at the green pipes; the page draws the axis of each pipe.
    const pipe = tube(GREEN, 110, [12_000, 0], [22_000, 0], true), page = [titleBlock("1/50"), mislabelled, ...labelled(true), pipe];
    const code = (x: number): Part => { const [left, y] = at([x, 0]); return { texts: [text("EV", left, y + 2)] }; };
    expect(pipes(read(page))).toEqual([...LABELLED_PIPES, "EP Ø 110: 10"].sort());
    expect(pipes(read([...page, code(13_000), code(16_000), code(19_000)]))).toEqual([...LABELLED_PIPES, "EV DN 100: 10"].sort());
  });

  it("reads a label ending on the circle of a riser as one more proof, never as a length", () => {
    const [x, y] = at([14_000, 0]), radius = 27 * PT;
    const circle: Stroke = { color: BLUE, points: Array.from({ length: 33 }, (_, step) => [x + radius * Math.cos((step * Math.PI) / 16), y + radius * Math.sin((step * Math.PI) / 16)]).flat() };
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED, { strokes: [circle] }, label("EF - Cuivre DN 54", [14_000, 0])]);
    expect(reading.scale.pipes).toEqual({ matched: 7, labels: 7 });
    expect(pipes(reading)).toEqual(LABELLED_PIPES);
  });

  it("counts no fluid the estimate has no network for", () => {
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED, tube(GREEN, 110, [12_000, 0], [20_000, 0]), label("EUX - Fonte DN 100", [16_000, 0])]);
    expect(pipes(reading)).toEqual(LABELLED_PIPES);
  });

  it("keeps for review a long stroke of a network that no pipe accounts for, and drops the pieces of fittings", () => {
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED, { strokes: [axis(BLUE, [12_000, 0], [15_000, 0]), axis(BLUE, [12_000, 3_000], [12_300, 3_000])] }]);
    expect(pipes(reading)).toEqual(LABELLED_PIPES);
    expect(review(reading)).toEqual([3]);
  });

  it("reads a page printing no size by the axis it draws in each pipe and the series of their widths", () => {
    const steel = [26.9, 33.7, 48.3];
    const rows = Array.from({ length: 24 }, (_, row) => tube(row % 2 ? RED : BLUE, steel[row % 3], [0, 700 * row], [6_000, 700 * row], true));
    const page = [titleBlock("1/50"), legend(["HWS", RED], ["HWR", BLUE], ["EU", ORANGE]), ...rows];
    const reading = readVectorPage(sheet(page), { clock: () => 0, calibration: { page: 1, denominator: SCALE, source: "test" } });
    const counts = new Map<string, number>();
    for (const pipe of pipes(reading)) counts.set(pipe, (counts.get(pipe) ?? 0) + 1);
    expect(Object.fromEntries(counts)).toEqual({ "HW-R DN 20: 6": 4, "HW-R DN 25: 6": 4, "HW-R DN 40: 6": 4, "HW-S DN 20: 6": 4, "HW-S DN 25: 6": 4, "HW-S DN 40: 6": 4 });
    // The same page without axes says nothing of its pipes: its strokes are read as lines.
    const bare = readVectorPage(sheet(page.map((part) => (part.strokes?.length === 3 && !part.texts ? { strokes: part.strokes.slice(0, 2) } : part))), { clock: () => 0, calibration: { page: 1, denominator: SCALE, source: "test" } });
    expect(bare.networks?.runs.every(({ dn }) => dn === null)).toBe(true);
  });
});

// Site plans at 1/500: a hundred metres are 10 000 of the units above, a pipe 242 mm wide 24.2.
describe("sewers of a site plan drawn at their true width", () => {
  const BROWN = "#804000";
  /** A name written in a colour along a level pipe, just above it and centred on a point of it. */
  const named = (str: string, color: string, [x, y]: Site): Part => {
    const row = text(str, ...at([x, y]), 5);
    return { texts: [{ ...row, x: row.x - row.width / 2, y: row.y - 6, color }] };
  };
  /** A drain named twice in an ink. */
  const drain = (name: string, outer: number, y: number, ink = GREEN): readonly Part[] =>
    [tube(GREEN, outer, [0, y], [12_000, y]), ...[3_000, 9_000].map((x) => named(name, ink, [x, y]))];
  const drains = (ink = GREEN) => [titleBlock("1/500"), ...drain("EP - Grès Ø150", 18.6, 0, ink), ...drain("EP - Grès Ø200", 24.2, 2_000, ink), ...drain("EP - Grès Ø300", 35.5, 4_000, ink)];
  const DRAINS = ["EP Ø 150: 12", "EP Ø 200: 12", "EP Ø 300: 12"];

  it("reads clay at the diameter its maker gives, and looks for the pipe of a label in the ink of the label", () => {
    // Kerbs of another ink, as wide apart as the number the labels print, on the other side of them.
    const kerbs = [[15, 0], [20, 2_000], [30, 4_000]].map(([apart, y]) => tube(BROWN, apart, [0, y - 300], [10_000, y - 300]));
    const reading = read([...drains(), ...kerbs]);
    expect(reading.scale).toMatchObject({ status: "verified", denominator: 500 });
    expect(pipes(reading)).toEqual(DRAINS);
    expect(review(reading)).toEqual([]);
  });

  it("looks everywhere for the pipe of a label written in the ink of the annotations", () => {
    expect(pipes(read(drains(BLACK)))).toEqual(DRAINS);
  });

  it("still counts a pipe whose edges are black and whose axis alone has the ink of its label", () => {
    const pipe = (dn: number, y: number) => [{ strokes: [...edges(BLACK, dn / 20, [0, y], [12_000, y]), axis(GREEN, [0, y], [12_000, y])] }, ...[3_000, 9_000].map((x) => named(`EP - PVC Ø${dn}`, GREEN, [x, y]))];
    expect(pipes(read([titleBlock("1/500"), ...pipe(160, 0), ...pipe(200, 2_000), ...pipe(315, 4_000)]))).toEqual(["EP Ø 160: 12", "EP Ø 200: 12", "EP Ø 315: 12"]);
  });

  /** The same sheet in plastic, its pipes as wide as they print. */
  const PLASTIC = [titleBlock("1/500"), ...drain("EP - PVC Ø160", 16, 0), ...drain("EP - PVC Ø200", 20, 2_000), ...drain("EP - PVC Ø315", 31.5, 4_000)];
  const PLASTIC_DRAINS = ["EP Ø 160: 12", "EP Ø 200: 12", "EP Ø 315: 12"];
  /** What other parts add to it: the pipes counted, then the lengths for review. */
  const more = (...parts: readonly Part[]) => {
    const reading = read([...PLASTIC, ...parts]), counted = pipes(reading);
    return [counted.filter((run, id) => !PLASTIC_DRAINS.includes(run) || counted.indexOf(run) !== id), review(reading)];
  };
  /** A drain whose edges stop on both sides of its name. */
  const cut = (y: number, from: number, to: number): readonly Part[] => {
    const [x, middle] = at([(from + to) / 2, y]), name = text("EP - PVC Ø200", x, middle + 2, 5);
    return [tube(GREEN, 20, [0, y], [from, y]), tube(GREEN, 20, [to, y], [12_000, y]), { texts: [{ ...name, x: x - name.width / 2, color: GREEN }] }];
  };

  it("still counts the pipes drawn in black among those of the ink of their labels, answered or not", () => {
    const black = ([[160, 6_000], [250, 8_000]] as const).flatMap(([dn, y]): Part[] => [{ strokes: edges(BLACK, dn / 20, [0, y], [12_000, y]) }, ...[3_000, 9_000].map((x) => named(`EP - PVC Ø${dn}`, GREEN, [x, y]))]);
    // Gravel beside their labels, as wide apart as many a pipe.
    const gravel = { strokes: [6_000, 8_000].flatMap((y) => [0, 4, 9, 16, 25, 36].map((aside) => axis(BROWN, [2_000, y - 60 - aside], [4_000, y - 60 - aside]))) };
    const page = sheet([...PLASTIC, ...black, gravel]), pen = buildPageModel(page).groups.find(({ id }) => id.includes(BLACK))!.id;
    for (const answers of [{}, { correspondences: new Map([[pen, "EP" as const]]), correspondenceSource: "user" as const }]) {
      const reading = readVectorPage(page, { clock: () => 0, ...answers });
      expect(pipes(reading)).toEqual([...PLASTIC_DRAINS, "EP Ø 160: 12", "EP Ø 250: 12"].sort());
      expect(review(reading)).toEqual([]);
    }
  });

  /** The waste drains of the same site, in their own ink. */
  const PLASTIC_WASTE = [160, 200].flatMap((dn, row) => [tube(BROWN, dn / 10, [0, 12_000 + 2_000 * row], [12_000, 12_000 + 2_000 * row]), ...[3_000, 9_000].map((x) => named(`EU - PVC Ø${dn}`, BROWN, [x, 12_000 + 2_000 * row]))]);
  /** A pipe drawn in black, named in the ink of its network. */
  const black = (name: string, outer: number, y: number, xs: readonly number[] = [3_000, 9_000]): readonly Part[] =>
    [{ strokes: edges(BLACK, outer / 2, [0, y], [12_000, y]) }, ...xs.map((x) => named(name, GREEN, [x, y]))];
  const answered = (parts: readonly Part[]) => {
    const page = sheet([...PLASTIC, ...parts]), pen = buildPageModel(page).groups.find(({ id }) => id.includes(BLACK))!.id;
    const reading = readVectorPage(page, { clock: () => 0, correspondences: new Map([[pen, "EP" as const]]), correspondenceSource: "user" });
    return [pipes(reading).filter((run) => !PLASTIC_DRAINS.includes(run)), review(reading)];
  };

  it.each<[string, readonly Part[], readonly string[]]>([
    ["a pipe of the ink of their labels", [...drain("EP - PVC Ø200", 20, 5_850), ...drain("EP - PVC Ø200", 20, 7_850)], ["EP Ø 200: 12", "EP Ø 200: 12"]],
    ["another black one", [...black("EP - PVC Ø400", 40, 6_150, [5_000, 7_000]), ...black("EP - PVC Ø400", 40, 8_150, [5_000, 7_000])], ["EP Ø 400: 12", "EP Ø 400: 12"]],
    ["their axis and a black limit", [6_000, 8_000].map((y) => ({ strokes: [axis(BLACK, [0, y], [12_000, y]), axis(BLACK, [0, y + 60], [12_000, y + 60])] })), []],
  ])("counts the pipes drawn in black in the same trench as %s", (_, beside, others) => {
    const pair = [...black("EP - PVC Ø250", 25, 6_000), ...black("EP - PVC Ø125", 12.5, 8_000)];
    expect(more(...pair, ...beside)).toEqual([[...others, "EP Ø 125: 12", "EP Ø 250: 12"].sort(), []]);
  });

  it("counts each pen that draws pipes, however many labels the others have: one ink on several layers, or another ink", () => {
    const layers = ([["A", 160, 6_000], ["B", 250, 8_000], ["C", 400, 10_000]] as const).flatMap(([layer, dn, y]) =>
      black(`EP - PVC Ø${dn}`, dn / 10, y).map((part): Part => ({ ...part, strokes: part.strokes?.map((stroke) => ({ ...stroke, layer })) })));
    expect(more(...layers)).toEqual([["EP Ø 160: 12", "EP Ø 250: 12", "EP Ø 400: 12"], []]);
    const second = [tube(GREY, 12.5, [0, 8_000], [12_000, 8_000]), ...[3_000, 9_000].map((x) => named("EP - PVC Ø125", GREEN, [x, 8_000]))];
    expect(more(...black("EP - PVC Ø250", 25, 6_000, [1_000, 3_000, 5_000, 7_000, 9_000, 11_000]), ...second)).toEqual([["EP Ø 125: 12", "EP Ø 250: 12"], []]);
  });

  it.each<[string, readonly Part[], readonly string[]]>([
    ["a wall", [tube(GREY, 25, [0, 5_950], [12_000, 5_950])], ["EP Ø 250: 12"]],
    ["the pipe of another network, in its ink", [...PLASTIC_WASTE, tube(BROWN, 25, [0, 5_940], [12_000, 5_940]), ...[4_000, 8_000].map((x) => named("EU - PVC Ø250", BROWN, [x, 5_940]))], ["EU Ø 160: 12", "EU Ø 200: 12", "EU Ø 250: 12"]],
    ["a second pipe in another dark ink", [tube(GREY, 25, [0, 5_950], [12_000, 5_950]), ...[4_000, 8_000].map((x) => named("EP - PVC Ø250", GREEN, [x, 5_950]))], ["EP Ø 250: 12"]],
  ])("still counts a black pipe beside a drawing as wide as it: %s", (_, beside, others) => {
    // Drawn first, or last: neither takes the labels of the other.
    for (const parts of [[...black("EP - PVC Ø250", 25, 6_000), ...beside], [...beside, ...black("EP - PVC Ø250", 25, 6_000)]]) expect(more(...parts)).toEqual([[...others, "EP Ø 250: 12"].sort(), []]);
  });

  it("proves the scale of a sheet whose labels name as many pipes of another ink as of their own", () => {
    const own = ([[200, 0], [200, 80], [250, 2_000]] as const).flatMap(([dn, y], row) => [tube(GREEN, dn / 10, [0, y], [12_000, y]), named(`EP - PVC Ø${dn}`, GREEN, [3_000 + 3_000 * row, y])]);
    const reading = read([titleBlock("1/500"), ...own, ...black("EP - PVC Ø160", 16, 4_000), ...black("EP - PVC Ø315", 31.5, 6_000)]);
    expect(reading.scale).toMatchObject({ status: "verified", denominator: 500 });
    expect(pipes(reading)).toEqual(["EP Ø 160: 12", "EP Ø 200: 12", "EP Ø 200: 12", "EP Ø 250: 12", "EP Ø 315: 12"]);
  });

  it("proves no scale by the ground alone, even the printed one", () => {
    // Five kerbs of five inks, each as wide apart as the label beside it prints at the scale of the title block, where labels find no pipe of theirs.
    const kerbs = ["#111111", "#333333", "#555555", "#777777", "#999999"].map((color, row): Part =>
      ({ ...tube(color, 16 + 4 * (row % 2), [0, 2_000 * row], [12_000, 2_000 * row]), ...named(`EP - PVC Ø${160 + 40 * (row % 2)}`, GREEN, [6_000, 2_000 * row]) }));
    const own = kerbs.map((_, row) => tube(GREEN, 60, [5_000, 2_000 * row], [7_000, 2_000 * row]));
    expect(read([titleBlock("1/500"), ...kerbs, ...own]).scale).toMatchObject({ status: "unverified", denominator: null });
    // Nor do two of them give three pipes of one size the labels and the second size a proof needs.
    const pipesOf = [0, 1, 2].flatMap((row) => [tube(GREEN, 20, [0, 12_000 + 2_000 * row], [12_000, 12_000 + 2_000 * row]), named("EP - PVC Ø200", GREEN, [6_000, 12_000 + 2_000 * row])]);
    expect(read([titleBlock("1/500"), ...kerbs.filter((_, row) => row % 2 === 0).slice(0, 2), ...pipesOf]).scale).toMatchObject({ status: "unverified", denominator: null });
  });

  it("holds for review what too little proves in an ink that writes no label, until a member names it", () => {
    // One label alone, then a pipe beside another of its size in the ink of the label: it may speak of either.
    expect(more(...black("EP - PVC Ø250", 25, 6_000, [6_000]))).toEqual([[], [12]]);
    expect(more(...black("EP - PVC Ø200", 20, 6_000), ...drain("EP - PVC Ø200", 20, 5_850))).toEqual([["EP Ø 200: 12"], [12]]);
    // Two labels among many that find no pipe of their size, but kerbs.
    const few = [...black("EP - PVC Ø250", 25, 6_000), tube(GREY, 30, [0, 8_000], [12_000, 8_000]), ...[2_000, 4_000, 6_000, 8_000, 10_000].map((x) => named("EP - PVC Ø400", GREEN, [x, 8_000]))];
    expect(more(...few)).toEqual([[], [12]]);
    expect(answered(few)).toEqual([["EP Ø 250: 12"], []]);
    // A pipe drawn in the ink of another network's labels, at a size none of them prints.
    expect(more(...PLASTIC_WASTE, tube(BROWN, 25, [0, 10_000], [12_000, 10_000]), ...[3_000, 9_000].map((x) => named("EP - PVC Ø250", GREEN, [x, 10_000])))).toEqual([["EU Ø 160: 12", "EU Ø 200: 12"], [12]]);
    // A black pipe that no label names, on a sheet where labels name others.
    const branch = [...black("EP - PVC Ø250", 25, 6_000), ...black("EP - PVC Ø250", 25, 8_000, [])];
    expect(more(...branch)).toEqual([["EP Ø 250: 12"], [12]]);
    expect(answered(branch)).toEqual([["EP Ø 250: 12", "EP Ø 250: 12"], []]);
  });

  it("counts no kerb as wide apart as a label beside it prints, and holds that one alone", () => {
    const kerbs = [tube(BROWN, 16, [2_000, -150], [4_000, -150]), tube(BROWN, 16, [0, 9_000], [12_000, 9_000]), tube(BROWN, 20, [0, 10_000], [12_000, 10_000])];
    expect(more(...kerbs)).toEqual([[], [2]]);
  });

  it("either counts or holds the passage between two lengths of a wide pipe, never both", () => {
    const main = (gap: number): readonly Part[] => [tube(GREEN, 80, [0, 6_000], [5_000, 6_000]), tube(GREEN, 80, [5_000 + gap, 6_000], [12_000, 6_000]), ...[2_500, 9_000].map((x) => named("EP - PVC Ø800", GREEN, [x, 6_000])),
      { strokes: Array.from({ length: 11 }, (_, id) => axis(GREY, [5_000 + (gap * id) / 10, 5_900], [5_000 + (gap * id) / 10, 6_100])) }];
    expect(more(...main(250))).toEqual([["EP Ø 800: 5.12", "EP Ø 800: 6.87"], []]);
    expect(more(...main(400))).toEqual([["EP Ø 800: 5", "EP Ø 800: 6.6"], [0.4]]);
  });

  it("joins no two works of the site, unless the name of the pipe fills the space between them: held for review", () => {
    expect(more(...cut(6_000, 5_600, 6_400))).toEqual([["EP Ø 200: 12"], []]);
    // Two lengths of drain 6 m apart, on one line, the ground between them hatched.
    const works = [tube(GREEN, 20, [0, 6_000], [5_000, 6_000]), tube(GREEN, 20, [5_600, 6_000], [12_000, 6_000])];
    const ground: Part = { strokes: Array.from({ length: 21 }, (_, id) => axis(GREY, [4_990 + 31 * id, 5_900], [4_990 + 31 * id, 6_100])) };
    expect(more(...works, ground)).toEqual([["EP Ø 200: 5", "EP Ø 200: 6.4"], [0.6]]);
  });

  it("keeps for review every stretch of a drain its tubes leave", () => {
    // Its axis goes on under a name too long to be crossed.
    expect(more(...cut(6_000, 5_000, 7_000), { strokes: [axis(GREEN, [0, 6_000], [12_000, 6_000])] })).toEqual([["EP Ø 200: 5", "EP Ø 200: 5"], [1.96]]);
  });

  it("keeps for review what is drawn beside a tube without lying on it, never a lone piece of fitting", () => {
    const run = (width_pt: number, [x0, y0]: Site, [x1, y1]: Site): NetworkRun => ({ segment: { x0, y0, x1, y1 }, length_pt: Math.hypot(x1 - x0, y1 - y0),
      width_pt, network: "EP", candidates: [], dn: null, notation: null, material: null, insulated: false, label: null, attached: null });
    // On this sheet half a metre is 2.8 points, a pipe of 200 mm 1.1 points wide and one of 500 mm 2.8.
    const beside = (...strokes: readonly NetworkRun[]) => runsBesideTubes(strokes.map((stroke) => ({ run: stroke, styles: [0] })), { runs: [run(2.8, [0, 0], [60, 0]), run(1.1, [0, 40], [60, 40])], pens: [0, 0], penOfStyle: [0] }, 500)
      .runs.map(({ segment, reviewExtent }) => [segment.x0, segment.x1, reviewExtent]);
    expect(beside(run(0, [0, 1.5], [60, 1.5]), run(1.1, [0, 0.8], [60, 0.8]), run(0, [70, 0], [72, 0]))).toEqual([]);
    // The two edges of another pipe, one of them past the tube.
    expect(beside(run(1.1, [0, 1.5], [60, 1.5]))).toEqual([[0, 60, true]]);
    // The end of a branch at its manhole, its two edges as far apart as those of a tube.
    expect(beside(run(1.1, [70, 0], [72, 0]))).toEqual([[70, 72, true]]);
    // The flow arrows of a line, each smaller than half a metre, touch by their ink.
    expect(beside(run(0, [70, 0], [72, 0]), run(0, [72.8, 0], [74.8, 0]))).toEqual([[70, 72, true], [72.8, 74.8, true]]);
  });
});

// Clay is made wider than its number, concrete at no width its makers share.
describe("clay and concrete pipes", () => {
  const main = (name: string, outer: number, tips: readonly number[] = [6_000]) =>
    [tube(ORANGE, outer, [0, 13_000], [18_000, 13_000]), ...tips.map((x) => label(name, [x, 13_000]))];
  const added = (...parts: readonly Part[]) => {
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED, ...parts]);
    return [pipes(reading).filter((run) => !LABELLED_PIPES.includes(run)), review(reading).filter((length) => length > 10)];
  };

  it("counts clay at the diameter of its maker or at the number it prints, and leaves any other width to a member", () => {
    expect(added(...main("EU - Grès DN 200", 242))).toEqual([["EU DN 200: 18"], []]);
    expect(added(...main("EU - Grès DN 200", 200))).toEqual([["EU DN 200: 18"], []]);
    expect(added(...main("EU - Grès DN 200", 254))).toEqual([[], [18, 18]]);
  });

  it("counts concrete at the number its labels print, or at the width three labels of a size find on the sheet", () => {
    expect(added(...main("EU - Béton DN 300", 300))).toEqual([["EU DN 300: 18"], []]);
    expect(added(...main("EU - Béton DN 300", 303, [3_000, 8_000, 14_000]))).toEqual([["EU DN 300: 18"], []]);
    expect(added(...main("EU - Béton DN 300", 400, [3_000, 8_000, 14_000]))).toEqual([["EU DN 300: 18"], []]);
    expect(added(...main("EU Ø300 135A", 400, [3_000, 8_000, 14_000]))).toEqual([["EU Ø 300: 18"], []]);
    // One label alone may point at anything.
    expect(added(...main("EU - Béton DN 300", 400))).toEqual([[], [18, 18]]);
  });

  it("never takes a concrete pipe for the next size, as wide inside as this one is outside", () => {
    const next = [tube(ORANGE, 516, [0, 16_000], [18_000, 16_000]), label("EU - Béton DN 400", [6_000, 16_000])];
    expect(added(...main("EU - Béton DN 300", 400), ...next)).toEqual([[], [18, 18, 18, 18]]);
  });

  it.each(["sous dalle béton", "sous dallage béton", "sous dalle de béton", "enrobé béton", "dans fourreau béton", "sur massif en béton"])("does not take a pipe for a concrete one when it goes « %s »", (where) => {
    expect(added(tube(BLUE, 110, [0, 13_000], [18_000, 13_000]), label(`EF - DN 100 ${where}`, [6_000, 13_000]))).toEqual([["EF DN 100: 18"], []]);
  });

  it("takes « à poser » for no strength of concrete", () => {
    expect(added(tube(BLUE, 60, [0, 13_000], [12_000, 13_000]), label("EF Ø60 A POSER", [6_000, 13_000]))).toEqual([["EF Ø 60: 12"], []]);
  });
});

describe("the sizes a pen draws", () => {
  const drawn = (widths: readonly number[], length = 2_000) => widths.map((width) => ({ width, length }));

  it("recognises the series of the network, each width rounded by the printer's grid", () => {
    const rounded = [22, 22, 28, 28, 54, 54, 54].map((outer, index) => outer + (index % 2 ? 1.6 : -1.6));
    expect(sizesDrawn(drawn(rounded), 2.2, "EF").map(({ dn, notation }) => `${notation} ${dn}`)).toEqual(["Ø 22", "Ø 28", "Ø 54"]);
    expect(sizesDrawn(drawn([26.9, 26.9, 33.7, 33.7, 48.3, 48.3]), 0.1, "HW").map(({ dn, notation }) => `${notation} ${dn}`)).toEqual(["DN 20", "DN 25", "DN 40"]);
  });

  it("makes no size of a few short strokes, nor of a width no series has", () => {
    expect(sizesDrawn(drawn([22, 22], 300), 0.1, "EF")).toEqual([]);
    expect(sizesDrawn(drawn([200.7, 200.7, 200.7]), 0.1, "HW")).toEqual([]);
  });
});

describe("risers seen from their end", () => {
  const circle = (color: string, outer: number, centre: Site): Part => {
    const [x, y] = at(centre), radius = (outer / 2) * PT;
    return { strokes: [{ color, points: Array.from({ length: 33 }, (_, step) => [x + radius * Math.cos((step * Math.PI) / 16), y + radius * Math.sin((step * Math.PI) / 16)]).flat() }] };
  };
  /** A tag printed along a leader at 60°, its middle this many points from the circle where the leader ends: above it, or below. */
  const tag = (str: string, centre: Site, away: number, leader: string | null = BLACK): Part => {
    const angle = -Math.PI / 3, row = text(str, 0, 0, 6, angle), [x, y] = at(centre), along = away - row.width / 2;
    const beside = away - Math.sign(away) * (row.width / 2 + 6);
    return {
      texts: [{ ...row, x: x + along * Math.cos(angle) - 3 * Math.sin(angle), y: y + along * Math.sin(angle) + 3 * Math.cos(angle) }],
      strokes: leader ? [{ color: leader, points: [x, y, x + beside * Math.cos(angle), y + beside * Math.sin(angle)] }] : [],
    };
  };
  /** The circle this many points below another, along the slant of the tags. */
  const below = ([x, y]: Site, points: number): Site => [x - (points * Math.cos(Math.PI / 3)) / PT, y + (points * Math.sin(Math.PI / 3)) / PT];
  const risers = (...parts: readonly Part[]) =>
    readPageRisers(buildPageModel(sheet([titleBlock("1/50"), NETWORKS, ...LABELLED, ...parts])))
      .map(({ x, y, network, dn, up, down }) => `${network} ${dn} at ${Math.round((x - 100) / PT / 10) * 10}, ${Math.round((y - 200) / PT / 10) * 10}:${up ? " up" : ""}${down ? " down" : ""}`);

  it("reads the levels a circle crosses from the tags along its leader, above and below", () => {
    const [through, rising, falling]: Site[] = [[16_000, 0], [20_000, 0], [24_000, 0]];
    expect(risers(
      circle(ORANGE, 110, through), tag("EU - Fonte DN 100", through, 60), tag("EU - Fonte DN 100", through, -60),
      circle(BLUE, 54, rising), tag("EF - Cuivre DN 54", rising, 60),
      circle(BLUE, 28, falling), tag("EF - Cuivre DN 28", falling, -60),
      circle(RED, 22, [28_000, 0]),
    )).toEqual(["EU 100 at 16000, 0: up down", "EF 54 at 20000, 0: up", "EF 28 at 24000, 0: down", "ECS 22 at 28000, 0:"]);
  });

  it("leaves a circle the tag of another size, of another network, beside its leader or along the axes of the sheet", () => {
    const spots: Site[] = [[16_000, 0], [20_000, 0], [24_000, 0], [28_000, 0]];
    const flat = text("EF - Cuivre DN 54", ...at([28_000, -600]));
    expect(risers(
      ...spots.map((spot) => circle(BLUE, 54, spot)),
      tag("EF - Cuivre DN 28", spots[0], 60), tag("EU - Fonte DN 54", spots[1], 60), tag("EF - Cuivre DN 54", [24_300, 0], 60), { texts: [flat] },
    )).toEqual(spots.map(([x]) => `EF 54 at ${x}, 0:`));
  });

  it("gives a tag to the circle its leader ends at, not to the next fixture along the slant, nearer to the text", () => {
    const drain: Site = [16_000, 0], next = below(drain, 100);
    const found = risers(circle(ORANGE, 110, drain), tag("EU - Fonte DN 100", drain, -60), circle(ORANGE, 110, next), tag("EU - Fonte DN 100", next, -60));
    expect(found.map((riser) => riser.split(":")[1])).toEqual([" down", " down"]);
    // The leader of a drain drawn without a circle: its text says nothing of the fixture below.
    expect(risers(tag("EU - Fonte DN 100", drain, -60), circle(ORANGE, 110, next))).toEqual([expect.stringMatching(/:$/)]);
  });

  it("gives a tag whose leader cannot be read to the only circle of its line, to neither of two", () => {
    const spot: Site = [16_000, 0], next = below(spot, 100), pale = tag("EU - Fonte DN 100", spot, -60, null);
    expect(risers(circle(ORANGE, 110, spot), pale)).toEqual(["EU 100 at 16000, 0: down"]);
    expect(risers(circle(ORANGE, 110, spot), pale, circle(ORANGE, 110, next))).toEqual([expect.stringMatching(/:$/), expect.stringMatching(/:$/)]);
  });

  it("gives a riser the network its tag prints, though its pen draws another one of the same family", () => {
    const [spot, next]: Site[] = [[16_000, 0], [20_000, 0]], both = (printed: string, site: Site) => [circle(ORANGE, 110, site), ...[60, -60].map((away) => tag(printed + " - Fonte DN 100", site, away))];
    for (const [printed, network] of [["EV", "EV"], ["EU/EV", "EUV"], ["EU", "EU"]])
      expect(risers(...both("EU", next), ...both(printed, spot)).toSorted()).toEqual(["EU 100 at 20000, 0: up down", `${network} 100 at 16000, 0: up down`].toSorted());
  });

  it("gives a riser the material its tags print, though its pen draws another one at this size", () => {
    const spot: Site = [16_000, 0], pvc = tube(ORANGE, 110, [0, 14_000], [9_000, 14_000]);
    const page = (...tags: Part[]) => readPageRisers(buildPageModel(sheet([titleBlock("1/50"), NETWORKS, ...LABELLED, tube(ORANGE, 110, [0, 12_000], [9_000, 12_000]), label("EU - Fonte DN 100", [4_000, 12_000]),
      pvc, label("EU - PVC DN 100", [4_000, 14_000]), circle(ORANGE, 110, spot), ...tags]))).map(({ material, up, down }) => [material, up && "up", down && "down"].filter(Boolean).join(" "));
    const cast = page(tag("EU - Fonte DN 100", spot, 60)), plastic = page(tag("EU - PVC DN 100", spot, 60), tag("EU - PVC DN 100", spot, -60));
    expect([cast, plastic]).toEqual([["fonte up"], ["pvc up down"]]);
    // A tag that prints none leaves what the other one says.
    expect(page(tag("EU - PVC DN 100", spot, 60), tag("EU DN 100", spot, -60))).toEqual(["pvc up down"]);
  });

  it("names by its tag the circle of a pen no label names, when it is as wide as the tag prints", () => {
    const [grey, wider]: Site[] = [[16_000, 0], [20_000, 0]];
    expect(risers(circle(GREEN, 110, grey), tag("EU - Fonte DN 100", grey, 60), circle(GREEN, 160, wider), tag("EU - Fonte DN 100", wider, 60)))
      .toEqual(["EU 100 at 16000, 0: up"]);
  });

  it("reads none on a page whose pipes do not prove that they are drawn at their true width", () => {
    const spot: Site = [16_000, 0];
    expect(readPageRisers(buildPageModel(sheet([titleBlock("1/50"), NETWORKS, circle(ORANGE, 110, spot), tag("EU - Fonte DN 100", spot, 60)])))).toEqual([]);
  });
});
