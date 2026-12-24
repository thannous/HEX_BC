import { describe, expect, it } from "vitest";

import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { groupId } from "@/lib/takeoff/vectors/page-model";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// One pipe, one length: ways a plan draws a pipe more than once, and what a network's pen draws that is no pipe. Every
// page, colour and label is fictional; lengths are read at 1/50, in points of the sheet.
// Written before the fixes:
// - a pipe drawn by its two edges, further apart than the strokes of a band, is measured along both; with its axis drawn
//   between them, three times once a member has given the edges their network;
// - a pipe drawn in two layers, or a piece of it drawn again in another pen, is measured twice where the two overlap, the
//   longer one sticking out at one end;
// - a circle, an arrow head, a floor drain, a filled surface or the samples of a legend without a frame count as pipe, or
//   an arrow drawn along a pipe, the dots of a line and the branches of a riser diagram are lost with them;
// - the outline of a building is taken for the frame of a diagram, and every pipe in it is lost; or the pen of its rooms
//   and furniture for that of the pipe whose size is printed beside them;
// - two pipes of a network side by side, or on either side of another network's pipe, are taken for the edges of one: half
//   of their length goes without a word, where their gap is that of a printed size or a partition stands between them;
// - the stubs of a storey, one under the other and each named by its room, are taken for the samples of a legend;
// - a wide line printed as filled triangles is measured along both its sides and across its ends;
// - the radiators of a sheet, long thin boxes in the pen of their pipe, are pipes, or a pipe drawn as closed boxes at its
//   width, or in wide dashes, is lost with them;
// - the cross of a floor drain is pipe.

const BLUE = "#0000ff", ORANGE = "#ff8000", BROWN = "#804000", MAGENTA = "#ff00ff";
type Stroke = { points: readonly number[]; color?: string; width?: number; layer?: string; closed?: boolean; filled?: boolean };
const line = (x0: number, y0: number, x1: number, y1: number, style: Omit<Stroke, "points"> = {}): Stroke => ({ points: [x0, y0, x1, y1], ...style });
const text = (str: string, x: number, y: number, height = 6): VectorText => ({ str, x, y, width: 0.55 * height * str.length, height, angle: 0 });

/** One A3 page with a legend: EF in blue, EU in orange. A layer is one of EF. */
function page(strokes: readonly Stroke[], texts: readonly VectorText[] = []): VectorPageExtraction {
  const legend = [["EF", 60, BLUE], ["EU", 84, ORANGE]] as const, groups: VectorGroupKey[] = [], paths: VectorPath[] = [], points: number[] = [];
  for (const stroke of [...legend.map(([, y, color]) => line(70, y - 4, 110, y - 4, { color })), ...strokes]) {
    const key: VectorGroupKey = { layer: stroke.layer ?? null, color: stroke.color ?? BLUE, width: stroke.width ?? 0.5, dash: null };
    let group = groups.findIndex((known) => JSON.stringify(known) === JSON.stringify(key));
    if (group < 0) group = groups.push(key) - 1;
    paths.push({ group, start: points.length / 2, count: stroke.points.length / 2, closed: stroke.closed ?? false, ...(stroke.filled && { filled: true }) });
    points.push(...stroke.points);
  }
  return { page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0, layers: [...new Set(strokes.flatMap(({ layer }) => layer ?? []))].map((id) => ({ id, name: `EF ${id}`, visible: true })), groups, paths, points: Float32Array.from(points),
    texts: [...legend.map(([code, y]) => text(code, 40, y, 8)), ...texts],
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 } };
}
/** The runs of a page; `answers`: the network a member gives a colour. */
function read(strokes: readonly Stroke[], texts?: readonly VectorText[], answers: Readonly<Record<string, NetworkCode>> = {}, denominator = 50) {
  const extraction = page(strokes, texts);
  const correspondences = new Map(extraction.groups.flatMap((group) => (group.color in answers ? [[groupId(group), answers[group.color]] as const] : [])));
  return readVectorPage(extraction, { calibration: { page: 1, denominator, source: "test" }, correspondences, correspondenceSource: "user", clock: () => 0 }).networks?.runs ?? [];
}
const lengths = (runs: ReturnType<typeof read>) => runs.map(({ length_pt }) => Math.round(length_pt * 10) / 10).sort((a, b) => a - b);

describe("a pipe drawn by its two edges", () => {
  // Ø125 at 1/50.
  const GAP = 7.09;
  const edges = (x0: number, x1: number, y: number, style: Omit<Stroke, "points"> = {}) => [line(x0, y - GAP / 2, x1, y - GAP / 2, style), line(x0, y + GAP / 2, x1, y + GAP / 2, style)];
  const pipes = (runs: ReturnType<typeof read>) => runs.map(({ network, length_pt, segment }) => [network, Math.round(length_pt), Math.round(segment.y0)]);

  it("is one pipe on the axis drawn in another pen", () => {
    const axis = [0, 1, 2, 3, 4, 5].map((k) => line(100 + 50 * k, 300, 135 + 50 * k, 300, { color: MAGENTA, width: 0.1 }));
    const drawn = [...edges(100, 400, 300, { color: ORANGE }), ...axis], both = (runs: ReturnType<typeof read>) => runs.map(({ length_pt, reviewExtent = false }) => [Math.round(length_pt), reviewExtent]).sort();
    expect(pipes(read(drawn, [text("Ø125", 200, 293)]))).toEqual([["EU", 300, 300]]);
    // At the end of a leader too.
    expect(pipes(read([...drawn, line(290, 270, 280, 296, { color: "#000000" })], [text("EU Ø125", 292, 270)]))).toEqual([["EU", 300, 300]]);
    // Without its size, or with one printed elsewhere, the pen nobody has named may be a third pipe: both edges stay, the second to be checked.
    for (const texts of [[], [text("Ø125", 700, 600)]]) expect(both(read(drawn, texts))).toEqual([[300, false], [300, true]]);
    // So may a solid line of that pen, a tie across the three at each end.
    const ties = [98, 402].map((x) => line(x, 294, x, 306, { color: "#000000" }));
    expect(both(read([...edges(100, 400, 300, { color: ORANGE }), line(100, 300, 400, 300, { color: MAGENTA }), ...ties]))).toEqual([[300, false], [300, true]]);
  });

  it("is several pipes where the line between the two edges prints another size than theirs", () => {
    const leader = (x: number, y: number, tip: number) => line(x, y, x - 14, tip, { color: "#000000" });
    const three = [line(100, 290, 700, 290), line(100, 300, 700, 300, { color: MAGENTA }), line(100, 310, 700, 310), leader(300, 262, 289.5), leader(520, 340, 300.5)];
    const runs = read(three, [text("EF DN25", 302, 262), text("EF DN15", 522, 346)], { [MAGENTA]: "EF" });
    expect(runs.map(({ dn, length_pt, segment }) => [dn, Math.round(length_pt), Math.round(segment.y0)]).sort((one, other) => Number(one[2]) - Number(other[2]))).toEqual([[25, 600, 290], [15, 600, 300], [null, 600, 310]]);
    // Beside the axis of the two, it is no piece of theirs either.
    const inside = [line(100, 290, 700, 290), line(100, 300, 700, 300, { color: MAGENTA }), line(100, 310, 700, 310), line(120, 304, 680, 304), leader(300, 262, 289.5), leader(520, 340, 304.5)];
    expect(read(inside, [text("EF DN25", 302, 262), text("EF DN15", 522, 346)], { [MAGENTA]: "EF" }).filter(({ segment }) => Math.abs(segment.y0 - 304) < 1).map(({ dn, length_pt }) => [dn, Math.round(length_pt)])).toEqual([[15, 560]]);
  });

  it("changes size at the joint of its edges", () => {
    const strokes = [290, 310].flatMap((y) => [line(100, y, 300, y), line(300, y, 700, y)]);
    const runs = read([...strokes, line(100, 300, 700, 300, { color: MAGENTA })], [text("EF DN25", 170, 287), text("EF DN15", 540, 287)], { [MAGENTA]: "EF" });
    expect(runs.map(({ dn, length_pt }) => [dn, Math.round(length_pt)]).sort((one, other) => Number(one[1]) - Number(other[1]))).toEqual([[25, 200], [15, 400]]);
  });

  it("is one pipe where the page prints its width beside two such pipes", () => {
    const capped = (x1: number, y: number) => [...edges(100, x1, y, { color: ORANGE }), line(100, y - GAP / 2, 100, y + GAP / 2, { color: ORANGE })];
    const strokes = [...capped(400, 300), ...capped(400, 400), ...capped(250, 500)];
    expect(pipes(read(strokes, [text("Ø125", 200, 295), text("Ø125", 200, 395)]))).toEqual([["EU", 300, 300], ["EU", 300, 400], ["EU", 150, 500]]);
    // The size as its labels write it: a DN 150 in steel is 168.3 mm wide.
    const steel = (x1: number, y: number) => [...[y - 4.77, y + 4.77].map((edge) => line(100, edge, x1, edge)), ...[100, x1].map((x) => line(x, y - 4.77, x, y + 4.77))];
    const sizes = read([...steel(400, 300), ...steel(400, 400), ...steel(250, 500)], [text("EF acier DN150", 200, 292), text("EF acier DN150", 200, 392)]);
    expect(sizes.map(({ dn, notation, length_pt }) => [dn, notation, Math.round(length_pt)])).toEqual([[150, "DN", 300], [150, "DN", 300], [150, "DN", 150]]);
    // One size alone may be that of one of two pipes.
    expect(read(strokes, [text("Ø125", 200, 295)]).filter(({ length_pt }) => length_pt > 10)).toHaveLength(6);
  });

  it("is one pipe where a third stroke runs along its middle and its ends are closed", () => {
    const closed = [...edges(100, 400, 300), line(100, 300 - GAP / 2, 100, 300 + GAP / 2), line(400, 300 - GAP / 2, 400, 300 + GAP / 2)];
    const three = [...closed, line(100, 300, 400, 300)], below = three.map(({ points: [x0, y0, x1, y1] }) => line(x0, y0 + 200, x1, y1 + 200));
    // Its width is printed on it, or on another pipe drawn so.
    expect(pipes(read(three, [text("Ø125", 200, 293)]))).toEqual([["EF", 300, 300]]);
    expect(pipes(read([...three, ...below], [text("Ø125", 200, 293)]))).toEqual([["EF", 300, 300], ["EF", 300, 500]]);
    // Printed on a pipe drawn in one line, it says nothing of three pipes between two manifolds.
    for (const [name, color] of [["EF Ø125", BLUE], ["EU Ø125", ORANGE], ["Ø125", ORANGE]]) {
      expect(lengths(read([...three, line(600, 600, 1000, 600, { color })], [text(name, 700, 596)])).filter((length) => length === 300)).toHaveLength(3);
    }
    // Nor is one printed nowhere; without the third stroke, they are a loop of pipe.
    expect(read(three).filter(({ length_pt }) => length_pt === 300)).toHaveLength(3);
    expect(lengths(read(closed))).toEqual([7.1, 7.1, 300, 300]);
  });

  it("adds nothing to its axis once a member gives its edges the network", () => {
    // The axis goes on through a fitting that breaks both edges.
    const strokes = [line(100, 300, 400, 300, { color: ORANGE }), ...edges(100, 230, 300, { color: BROWN }), ...edges(250, 400, 300, { color: BROWN })];
    expect(pipes(read(strokes, [], { [BROWN]: "EU" }))).toEqual([["EU", 300, 300]]);
  });

  it("is told from pipes side by side", () => {
    expect(read(edges(100, 400, 300))).toHaveLength(2);
    // Three pipes at one distance, and a pipe between two of another network.
    expect(read([...edges(100, 400, 300), line(100, 300, 400, 300)])).toHaveLength(3);
    expect(read([...edges(100, 400, 300), line(100, 300, 400, 300, { color: ORANGE })])).toHaveLength(3);
    // A wall face along the middle of two pipes, in a page whose pipes are single lines.
    expect(read([...edges(100, 300, 300), line(100, 300, 300, 300, { color: "#999999" }), line(500, 100, 500, 700), line(600, 100, 600, 700)])).toHaveLength(4);
  });
});

describe("two pipes side by side, as far apart as one is wide", () => {
  const RED = "#d01020", GREY = "#808080", HEATING = { [RED]: "HW" } as const;
  /** The gap of two lines that draw a pipe of that outer diameter, in points. */
  const wide = (mm: number, denominator: number) => (mm * 72) / 25.4 / denominator;
  const pair = (color: string, y: number, gap: number, [x0, x1]: readonly [number, number] = [100, 700], [x2, x3]: readonly [number, number] = [x0, x1]) => [line(x0, y, x1, y, { color }), line(x2, y + gap, x3, y + gap, { color })];
  const box = (x0: number, y0: number, x1: number, y1: number, color: string): Stroke => ({ points: [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0], color, closed: true });
  /** The length read, and the length kept to be checked. */
  const said = (runs: ReturnType<typeof read>) => [false, true].map((review) => Math.round(runs.filter(({ reviewExtent = false }) => reviewExtent === review).reduce((sum, { length_pt }) => sum + length_pt, 0)));

  it.each([["at 1/50", 50], ["at 1/25", 25]])("are two where one goes on and the other turns off, %s", (_, denominator) => {
    const gap = wide(60.3, denominator);
    const supplies = [200, 500].flatMap((y) => [...pair(RED, y, gap, [100, 700], [100, 640]), line(640, y + gap, 640, y + 100, { color: RED })]);
    expect(said(read(supplies, [text("DN 50", 300, 196), text("DN 50", 300, 496)], HEATING, denominator))).toEqual([Math.round(2 * (600 + 540 + 100 - gap)), 0]);
  });

  it("are two drains that turn one inside the other, 1 mm apart on paper", () => {
    const gap = wide(100, 100), strokes = [200, 400].flatMap((y) => pair(ORANGE, y, gap, [100, 700], [130, 670]));
    expect(said(read(strokes, [text("Ø100", 300, 196), text("Ø100", 300, 396)], {}, 100))).toEqual([2280, 0]);
  });

  it("both stay where they end together and nothing holds them, the one without a size to be checked", () => {
    const gap = wide(100, 100), strokes = [200, 400].flatMap((y) => pair(ORANGE, y, gap)), wall = [100, 700].map((x) => line(x, 100, x, 600, { color: GREY }));
    const runs = read([...strokes, ...wall], [text("Ø100", 300, 196), text("Ø100", 300, 407 + gap)], {}, 100);
    expect(said(runs)).toEqual([1200, 1200]);
    expect(runs.map(({ dn, reviewExtent = false, segment }) => [Math.round(segment.y0 * 10) / 10, dn, reviewExtent]).sort((one, other) => Number(one[0]) - Number(other[0])))
      .toEqual([[200, 100, false], [202.8, null, true], [400, null, true], [402.8, 100, false]]);
  });

  it("both stay where a supply and its return reach the same appliances", () => {
    const gap = wide(60.3, 50), strokes = [200, 500].flatMap((y) => [...pair(RED, y, gap), box(80, y - 8, 100, y + 11, RED), box(700, y - 8, 720, y + 11, RED)]);
    expect(said(read(strokes, [text("DN 50", 300, 196), text("DN 50", 300, 496)], HEATING))[1]).toBe(1200);
  });

  it("are one drain where a chamber takes both of its edges, two cold waters where a manifold does", () => {
    const gap = wide(100, 50), drawn = (color: string) => [200, 400].flatMap((y) => [...pair(color, y, gap), box(694, y - 5, 706, y + gap + 5, color)]);
    const sizes = [text("Ø100", 300, 196), text("Ø100", 300, 396)], long = (runs: ReturnType<typeof read>) => runs.filter(({ length_pt }) => length_pt > 20);
    expect(said(long(read(drawn(ORANGE), sizes)))).toEqual([1200, 0]);
    expect(said(long(read(drawn(BLUE), sizes)))).toEqual([1200, 1200]);
  });

  it("are one cold water where a joint closes both ends", () => {
    const gap = wide(100, 50), strokes = [200, 400].flatMap((y) => [...pair(BLUE, y, gap), box(96, y - 1, 104, y + gap + 1, BLUE), box(696, y - 1, 704, y + gap + 1, BLUE)]);
    expect(said(read(strokes, [text("Ø100", 300, 196), text("Ø100", 300, 396)]).filter(({ length_pt }) => length_pt > 20))).toEqual([1200, 0]);
  });

  it("are two on either side of a partition, or of a grid line of the structure", () => {
    const partition = line(100, 303.25, 700, 303.25, { color: GREY });
    expect(said(read([...pair(ORANGE, 300, 6.5), partition]))).toEqual([1200, 0]);
    const grid = Array.from({ length: 50 }, (_, k) => line(20 * k, 303.25, 20 * k + 14, 303.25, { color: GREY }));
    expect(said(read([...pair(ORANGE, 300, 6.5, [300, 700]), ...grid]))).toEqual([800, 0]);
  });
});

describe("a pipe drawn again over itself", () => {
  it("counts once, with what each drawing has beyond the other", () => {
    // Two layers: 100 to 400 and 300 to 500; then a piece of 40 pt inside the first one.
    const strokes = [line(100, 300, 400, 300, { layer: "A" }), line(300, 300.2, 500, 300.2, { layer: "B" }), line(150, 300, 190, 300, { layer: "C" })];
    expect(lengths(read(strokes))).toEqual([100, 300]);
  });

  it("is told from the pipe beside it, and from one of another network over it", () => {
    expect(lengths(read([line(100, 300, 400, 300, { layer: "A" }), line(150, 302, 350, 302, { layer: "B" })]))).toEqual([200, 300]);
    expect(lengths(read([line(100, 300, 400, 300), line(150, 300, 350, 300, { color: ORANGE })]))).toEqual([200, 300]);
  });
});

/** A shape of four corners as a printer fills it, in two triangles; the third corner faces the first. */
const filled = (...[a, b, c, d]: ReadonlyArray<readonly [number, number]>): Stroke[] =>
  [[a, b, c], [c, d, a]].map((corners) => ({ points: [...corners, corners[0]].flat(), closed: true, filled: true, width: 0 }));
/** A line 5 pt wide, level, printed that way. */
const wideLine = (x0: number, x1: number, y: number) => filled([x0, y - 2.5], [x1, y - 2.5], [x1, y + 2.5], [x0, y + 2.5]);

describe("a wide line printed as filled triangles", () => {
  it("is one pipe on its axis, in one piece or in dashes", () => {
    const [run, ...others] = read(wideLine(100, 400, 300));
    expect([others.length, Math.round(run.length_pt), run.segment.y0]).toEqual([0, 300, 300]);
    const dashes = Array.from({ length: 10 }, (_, k) => wideLine(100 + 50 * k, 130 + 50 * k, 300)).flat();
    expect(read(dashes).every(({ segment }) => segment.y0 === 300 && segment.y1 === 300)).toBe(true);
    expect(read(dashes).reduce((sum, { length_pt }) => sum + length_pt, 0)).toBeGreaterThanOrEqual(300);
  });

  it("does not take for its own cap the dash of a pipe that comes out of it", () => {
    // A radiator filled in two triangles, upright, over the last dash of a dash-dot pipe: 9 pt, out on one side only.
    const radiator = filled([502, 100], [508, 100], [508, 142], [502, 142]);
    expect(lengths(read([line(522, 121, 700, 121), line(500.5, 121, 509.5, 121), ...radiator]))).toEqual([9, 42, 178]);
    // The mark drawn inside its ink is no pipe.
    expect(lengths(read([line(522, 121, 700, 121), line(502.5, 121, 507.5, 121), ...radiator]))).toEqual([42, 178]);
  });
});

describe("what the pen of a network draws that is no pipe", () => {
  const PIPE = line(100, 300, 400, 300);
  const shape = (corners: ReadonlyArray<readonly [number, number]>, style: Omit<Stroke, "points"> = {}): Stroke => ({ points: [...corners, corners[0]].flat(), closed: true, ...style });
  const round = (x: number, y: number, radius: number) => Array.from({ length: 16 }, (_, k): [number, number] => [x + radius * Math.cos((k * Math.PI) / 8), y + radius * Math.sin((k * Math.PI) / 8)]);
  const box = (x0: number, y0: number, x1: number, y1: number, style?: Omit<Stroke, "points">) => shape([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], style);

  it("is a circle, in one path or in filled triangles", () => {
    expect(lengths(read([PIPE, shape(round(410, 300, 10)), shape(round(500, 400, 25))]))).toEqual([300]);
    const rim = round(500, 400, 12), disc = rim.map((corner, k) => shape([[500, 400], corner, rim[(k + 1) % 16]], { filled: true, width: 0 }));
    expect(lengths(read([PIPE, ...disc]))).toEqual([300]);
  });

  it("is the head of an arrow, but not one that a pipe goes through", () => {
    expect(lengths(read([PIPE, shape([[400, 294], [400, 306], [418, 300]], { filled: true, width: 0 }), shape([[600, 400], [612, 400], [606, 420]])]))).toEqual([300]);
    // The flow of a pipe, drawn on it: nothing of the pipe goes.
    const runs = read([line(100, 300, 240, 300), shape([[240, 296], [240, 304], [256, 300]]), line(256, 300, 400, 300)]);
    expect(Math.min(...runs.map(({ segment }) => segment.x0))).toBeCloseTo(100, 1);
    expect(runs.reduce((sum, { length_pt }) => sum + length_pt, 0)).toBeGreaterThanOrEqual(284);
  });

  it("is the notched head of an arrow, filled in two halves on the pipe, not a wide dash in two halves", () => {
    const dart = (x: number, y: number) => [-3, 3].map((half) => shape([[x + 7, y], [x + 1, y], [x - 1, y + half]], { filled: true, width: 0 }));
    expect(lengths(read([PIPE, ...[140, 200, 260, 320].flatMap((x) => dart(x, 300))]))).toEqual([300]);
    expect(read([PIPE, ...wideLine(500, 520, 400)]).reduce((sum, { length_pt }) => sum + length_pt, 0)).toBe(320);
  });

  it("is a floor drain, not the dots of a dash-dot line", () => {
    expect(lengths(read([PIPE, box(410, 295, 420, 305), box(500, 500, 512, 512)]))).toEqual([300]);
    const dashes = [0, 1, 2, 3, 4, 5, 6].flatMap((k) => [box(100 + 20 * k, 499.2, 114 + 20 * k, 500.8, { filled: true, width: 0 }), box(116.2 + 20 * k, 499.2, 117.8 + 20 * k, 500.8, { filled: true, width: 0 })]);
    expect(lengths(read(dashes))).toEqual([137.8]);
  });

  it("is the cross drawn in a floor drain, not the pipe that ends in it", () => {
    const drain = (x: number, y: number) => [box(x, y, x + 12, y + 12), line(x, y, x + 12, y + 12), line(x, y + 12, x + 12, y)];
    expect(lengths(read([PIPE, ...drain(410, 294), ...drain(500, 500), line(506, 506, 506, 700)]))).toEqual([194, 300]);
    // A square turned by 45° holds its cross all the same; what another pen draws there is not its own.
    const turned = [shape([[600, 391], [609, 400], [600, 409], [591, 400]]), line(595.5, 395.5, 604.5, 404.5), line(604.5, 395.5, 595.5, 404.5)];
    expect(lengths(read([PIPE, ...turned]))).toEqual([300]);
    expect(lengths(read([PIPE, box(500, 500, 512, 512), line(500, 506, 512, 506, { color: ORANGE })]))).toEqual([12, 300]);
  });

  it("is the radiators a sheet repeats, not a pipe drawn in closed boxes", () => {
    const radiator = (x: number, y: number) => box(x, y, x + 42, y + 6, { filled: true, width: 0 });
    expect(lengths(read([PIPE, radiator(120, 100), radiator(220, 100), radiator(320, 100), radiator(500, 100)]))).toEqual([300]);
    // Two alike, boxes of three lengths, or three that a pipe goes on from, are pieces of pipe drawn at its width.
    expect(lengths(read([PIPE, radiator(120, 100), radiator(220, 100)]))).toEqual([42, 42, 300]);
    const pieces = [42, 34, 25].map((long, k) => box(120 + 100 * k, 100, 120 + 100 * k + long, 106, { filled: true, width: 0 }));
    expect(lengths(read([PIPE, ...pieces]))).toEqual([25, 34, 42, 300]);
    const branches = [120, 220, 320].flatMap((x) => [radiator(x, 100), box(x + 42, 100, x + 48, 180, { filled: true, width: 0 })]);
    expect(read([PIPE, ...branches]).reduce((sum, { length_pt }) => sum + length_pt, 0)).toBeGreaterThan(300 + 3 * (40 + 76));
  });

  it("is a row of grilles, not the wide dashes of a line that writes its name between them", () => {
    const row = (y: number) => Array.from({ length: 8 }, (_, k) => box(100 + 60 * k, y - 2, 140 + 60 * k, y + 2, { filled: true, width: 0 }));
    const names = (count: number, y: number, str = "EF") => Array.from({ length: count }, (_, k) => text(str, 150 + 60 * k - 1.65 * str.length, y, 6));
    const sum = (strokes: Stroke[], texts: VectorText[] = []) => Math.round(read([PIPE, ...strokes], texts).reduce((all, { length_pt }) => all + length_pt, 0));
    expect(sum(row(500), names(7, 502))).toBe(300 + 8 * 40);
    // The other rows of those boxes stay out, and so does a row without names, named once or beside it.
    expect(sum([...row(500), ...row(600)], names(7, 502))).toBe(300 + 8 * 40);
    for (const texts of [[], names(1, 502), names(7, 515)]) expect(sum(row(500), texts)).toBe(300);
    // The size may follow the name.
    expect(sum(row(500), names(7, 502, "EF Ø9"))).toBe(300 + 8 * 40);
  });

  it("is a surface filled piece by piece, not a loop of pipe", () => {
    const pieces = [0, 1, 2, 3].map((k) => box(500 + 30 * k, 400, 530 + 30 * k, 440, { filled: true, width: 0 }));
    expect(lengths(read([PIPE, ...pieces]))).toEqual([300]);
    expect(lengths(read([PIPE, box(500, 400, 620, 440)]))).toEqual([40, 40, 120, 120, 300]);
  });

  it("is the samples of a legend, whatever its language, not the branches of a riser diagram", () => {
    const names = ["Instalacja zimnej", "Instalacja cieplej", "Cyrkulacja"].map((name, k) => text(name, 700, 402 + 20 * k));
    const samples = [0, 1, 2].map((k) => line(620, 400 + 20 * k, 680, 400 + 20 * k, { width: 0.3 + 0.2 * k }));
    expect(lengths(read([PIPE, ...samples], names))).toEqual([300]);
    // One pen, each row in its own dashes.
    const dashed = [1, 3, 6].flatMap((pieces, row) => Array.from({ length: pieces }, (_, k) => {
      const step = 60 / (pieces - 0.3), end = 680 - k * step;
      return line(end - 0.7 * step, 400 + 20 * row, end, 400 + 20 * row);
    }));
    expect(lengths(read([PIPE, ...dashed], names))).toEqual([300]);
    // Two rows under a title, and the same two without one.
    expect(lengths(read([PIPE, ...samples.slice(0, 2)], [text("LEGENDA:", 620, 385, 8), ...names.slice(0, 2)]))).toEqual([300]);
    expect(lengths(read([PIPE, ...samples.slice(0, 2)], names.slice(0, 2)))).toEqual([60, 60, 300]);
    expect(lengths(read([PIPE, ...samples, line(620, 390, 620, 450)], names))).toEqual([60, 60, 60, 60, 300]);
  });

  it("is not three pipes side by side, each named at its end and longer than a sample", () => {
    const pens = [BLUE, ORANGE, BROWN], named = (names: readonly string[]) => names.map((name, k) => text(name, 690, 402 + 14 * k));
    const pipes = (long: number) => pens.map((color, k) => line(680 - long, 400 + 14 * k, 680, 400 + 14 * k, { color }));
    for (const names of [["Eau froide", "Eaux usées", "Eau chaude"], ["EF Ø32", "Vers EU", "Vers ECS"]]) expect(lengths(read(pipes(180), named(names), { [BROWN]: "ECS" }))).toEqual([180, 180, 180]);
    expect(lengths(read([PIPE, ...pipes(80)], named(["Eau froide", "Eaux usées", "Eau chaude"]), { [BROWN]: "ECS" }))).toEqual([300]);
  });

  it("is not the stubs of a storey, one under the other and named by their rooms", () => {
    const names = ["Cuisine", "Salle de bains", "WC", "Buanderie", "Garage"].map((name, k) => text(name, 430, 302 + 24 * k));
    const stubs = names.map((_, k) => line(300, 300 + 24 * k, 420, 300 + 24 * k));
    expect(lengths(read(stubs, names))).toEqual([120, 120, 120, 120, 120]);
    // Cold and hot in turn, and three networks that go on past the end no text names.
    expect(lengths(read([...stubs, line(300, 420, 420, 420)].map((stub, k) => (k % 2 ? { ...stub, color: ORANGE } : stub)), [...names, text("Cellier", 430, 422)]))).toEqual([120, 120, 120, 120, 120, 120]);
    const leaving = [BLUE, ORANGE, BROWN].map((color, k): Stroke => ({ points: [420, 300 + 24 * k, 300, 300 + 24 * k, 300, 700 + 10 * k], color }));
    expect(lengths(read(leaving, names, { [BROWN]: "ECS" }))).toEqual([120, 120, 120, 372, 386, 400]);
  });

  it("is not told by the outline of the building it stands in, which a drain leaves", () => {
    const outline = box(150, 200, 650, 600, { color: "#000000", width: 1 }), drain = line(120, 400, 500, 400, { color: BROWN });
    expect(lengths(read([outline, drain, line(400, 400, 400, 500, { color: BROWN })], [], { [BROWN]: "EU" }))).toEqual([100, 380]);
    // A diagram stays within its frame.
    expect(lengths(read([outline, line(200, 400, 500, 400), line(700, 300, 900, 300)]))).toEqual([200]);
  });

  it("is the pen of the rooms and their furniture, whose edges a pipe's name stands by", () => {
    const SLATE = "#5080b0", rooms = [0, 1, 2, 3, 4, 5].map((k) => box(500 + 70 * (k % 3), 300 + 90 * Math.floor(k / 3), 560 + 70 * (k % 3), 380 + 90 * Math.floor(k / 3), { color: SLATE }));
    const names = [text("EP Ø100", 505, 280), text("EP Ø100", 575, 280)], leaders = [510, 580].map((x) => line(x, 282, x, 300, { color: "#000000" }));
    expect(lengths(read([PIPE, ...rooms, ...leaders], names))).toEqual([300]);
    // A pen of lines takes the network its labels name.
    expect(read([line(500, 300, 640, 300, { color: SLATE }), ...leaders], names).map(({ network }) => network)).toEqual(["EP"]);
  });
});
