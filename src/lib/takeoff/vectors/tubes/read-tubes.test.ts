import { describe, expect, it } from "vitest";

import { bridgeSummary } from "@/lib/takeoff/vectors/pipe-gaps";
import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { sizesDrawn } from "@/lib/takeoff/vectors/tubes/drawn-sizes";

// Pipes drawn at their true width: two edges as far apart as the outer diameter, at the scale of the sheet. Every sheet,
// code and length is fictional. What each test guards against:
// - a pipe measured on one of its edges, twice, or short of its fittings; a size taken from another pipe's label;
// - a scale proven by walls, or by pipes that fit another scale as well;
// - an axis, an insulation or a symbol read as a pipe; a pipe named by the legend against its own printed name.

const SCALE = 50;
/** Sheet points of a site millimetre. */
const PT = 72 / 25.4 / SCALE;
const BLUE = "#0000ff", RED = "#ff0000", ORANGE = "#ff8000", GREEN = "#00a000", GREY = "#808080", BLACK = "#000000";

type Stroke = { color: string; points: readonly number[]; width?: number; dash?: string };
type Part = { strokes?: readonly Stroke[]; texts?: readonly VectorText[] };
type Site = readonly [x: number, y: number];

function text(str: string, x: number, y: number, height = 6, angle = 0): VectorText {
  return { str, x, y, width: Math.round(0.55 * height * str.length * 100) / 100, height, angle };
}

/** One A1 sheet without layers. `grid`: the step a printer driver rounds every coordinate to. */
function sheet(parts: readonly Part[], grid = 0): VectorPageExtraction {
  const groups: VectorGroupKey[] = [], paths: VectorPath[] = [], points: number[] = [];
  const round = (value: number) => (grid ? Math.round(value / grid) * grid : value);
  for (const { color, points: line, width = 0.25, dash = null } of parts.flatMap(({ strokes = [] }) => strokes)) {
    let group = groups.findIndex((key) => key.color === color && key.width === width && key.dash === dash);
    if (group < 0) group = groups.push({ layer: null, color, width, dash }) - 1;
    paths.push({ group, start: points.length / 2, count: line.length / 2, closed: false });
    points.push(...line.map(round));
  }
  return {
    page: 1, pages: 1, width: 2383.94, height: 1683.78, userUnit: 1, rotate: 0, layers: [], groups, paths,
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

  it("proves nothing by labels whose pipes are single lines", () => {
    const lines = LABELLED.map((part) => (part.texts ? part : { strokes: part.strokes?.slice(0, 1) }));
    const reading = read([titleBlock("1/50"), NETWORKS, ...lines]);
    expect(reading.scale).toMatchObject({ status: "unverified" });
    expect(reading.scale.pipes).toBeUndefined();
  });

  it("measures the fittings on the axis: an elbow to the crossing, a reducer to its middle, a branch to the main's face", () => {
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED,
      // An elbow: both tubes stop 60 mm short of the corner (15 000, 0).
      tube(BLUE, 54, [12_000, 0], [14_940, 0]), tube(BLUE, 54, [15_000, 60], [15_000, 2_000]),
      // A reducer of 80 mm between a 54 and a 28.
      tube(BLUE, 54, [12_000, 4_000], [14_000, 4_000]), tube(BLUE, 28, [14_080, 4_000], [16_000, 4_000]),
      // A tee: the branch stops 40 mm short of the face of the main.
      tube(BLUE, 54, [12_000, 6_000], [16_000, 6_000]), tube(BLUE, 22, [14_000, 6_067], [14_000, 7_000]),
    ]);
    expect(pipes(reading)).toEqual([...LABELLED_PIPES,
      "EF DN 54: 3", "EF DN 54: 2", "EF DN 54: 2.04", "EF DN 28: 1.96", "EF DN 54: 4", "EF DN 22: 0.97"].sort());
  });

  it("crosses a passage hidden by a wall in one pipe, and says so", () => {
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED, tube(ORANGE, 110, [0, 12_000], [3_000, 12_000]), tube(ORANGE, 110, [3_400, 12_000], [6_000, 12_000])]);
    expect(pipes(reading)).toEqual([...LABELLED_PIPES, "EU DN 100: 6"].sort());
    const hidden = reading.networks!.runs.find((run) => run.bridges?.length);
    expect(bridgeSummary(hidden!.bridges!)).toBe("1 passage masqué");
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
    const reading = read([titleBlock("1/50"), NETWORKS, ...LABELLED, tube(GREEN, 110, [12_000, 0], [20_000, 0]), label("EUR - Fonte DN 100", [16_000, 0])]);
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
