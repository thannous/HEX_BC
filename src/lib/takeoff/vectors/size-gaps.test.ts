import { describe, expect, it } from "vitest";

import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// A size goes on past the gaps of its pipe's line (size-gaps.ts), on an invented storey at 1/50. Ways it could go wrong,
// written before the change:
// - the size stops at the first name the line writes in its gaps, or at the blank of a dash the reading keeps apart;
// - it jumps to a pipe out of line, of another network, of another view, too far, or past the next printed size;
// - the length of the pipe changes with it;
// - the size of a circuit goes to the one of another pen its line touches, or stops where one pipe changes pen.

type Point = [number, number];
const COLD = "PLB_EF", HEAT = "CVC_HW", COLOR: Record<string, string> = { [COLD]: "#0070c0", [HEAT]: "#d01020" };
/** `clipped`: the ends the file cuts at the edge of a view, 1 the first, 2 the last. */
type Line = { points: Point[]; layer?: string; width?: number; color?: string; clipped?: number };
const pipe = (x0: number, x1: number, y = 300, layer = HEAT): Line => ({ layer, points: [[x0, y], [x1, y]] });
/** The two edges of a radiator drawn in the pen of the pipe, along it: its piece is then a band, not joined to the next one. */
const radiator = (x0: number, x1: number, y = 300): Line[] => [pipe(x0, x1, y - 2.4), pipe(x0, x1, y - 4.8)];
const text = (str: string, x: number, y: number, color?: string): VectorText => ({ ...(color && { color }), str, x: x - 1.65 * str.length, y, width: 3.3 * str.length, height: 6, angle: 0 });

function read(lines: readonly Line[], texts: readonly VectorText[]) {
  const groups: VectorGroupKey[] = [], paths: VectorPath[] = [], points: number[] = [];
  for (const { points: line, layer = HEAT, width = 0.5, color = COLOR[layer], clipped } of lines) {
    let group = groups.findIndex((key) => key.layer === layer && key.width === width && key.color === color);
    if (group < 0) group = groups.push({ layer, color, width, dash: null }) - 1;
    paths.push({ group, start: points.length / 2, count: line.length, closed: false, ...(clipped && { clipped }) });
    points.push(...line.flat());
  }
  const sheet: VectorPageExtraction = {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0,
    layers: Object.keys(COLOR).map((name) => ({ id: name, name, visible: true })), groups, texts: [...texts], paths, points: Float32Array.from(points),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
  return (readVectorPage(sheet, { calibration: { page: 1, denominator: 50, source: "test" }, clock: () => 0 }).networks?.runs ?? [])
    .map(({ network, dn, segment, length_pt }) => ({ network, dn, x: Math.round(Math.min(segment.x0, segment.x1)), length: Math.round(length_pt) })).sort((left, right) => left.x - right.x || left.length - right.length);
}
const sizes = (runs: ReturnType<typeof read>) => runs.map(({ x, dn }) => [x, dn]);

describe("a size past the gaps of its pipe", () => {
  it("goes past a name written in the line, whatever the pieces are drawn with, and leaves the lengths as drawn", () => {
    const lines = [pipe(100, 300), ...radiator(100, 300), pipe(320, 500)], texts = [text("HW", 310, 302), text("HW DN 25", 400, 296)];
    const runs = read(lines, texts);
    expect(runs.every(({ dn }) => dn === 25)).toBe(true);
    expect(runs.reduce((sum, { length }) => sum + length, 0)).toBe(read(lines, [text("HW", 310, 302)]).reduce((sum, { length }) => sum + length, 0));
  });

  it("goes past the blank of a dash, never further, out of line nor to another network", () => {
    const label = text("HW DN 25", 200, 296);
    expect(sizes(read([pipe(100, 300), pipe(304, 500)], [label]))).toEqual([[100, 25], [304, 25]]);
    expect(sizes(read([pipe(100, 300), pipe(312, 500)], [label]))).toEqual([[100, 25], [312, null]]);
    expect(sizes(read([pipe(100, 300), pipe(304, 500, 303)], [label]))).toEqual([[100, 25], [304, null]]);
    expect(sizes(read([pipe(100, 300), pipe(304, 500, 300, COLD)], [label]))).toEqual([[100, 25], [304, null]]);
  });

  it("stops at the edge of a view, a name printed between the two views or not", () => {
    const views = [{ ...pipe(100, 290), clipped: 2 }, { ...pipe(310, 500), clipped: 1 }], label = text("HW DN 25", 200, 296);
    expect(sizes(read(views, [label, text("HW", 300, 302)]))).toEqual([[100, 25], [310, null]]);
    // Cut at its far end only, a pipe still goes on past its name.
    expect(read([{ ...pipe(100, 290), clipped: 1 }, { ...pipe(310, 500), clipped: 2 }], [label, text("HW", 300, 302)]).every(({ dn }) => dn === 25)).toBe(true);
  });

  it("stops at the next printed size", () => {
    expect(sizes(read([pipe(100, 300), pipe(304, 500), pipe(504, 700)], [text("HW DN 25", 200, 296), text("HW DN 32", 600, 296)])).filter(([x]) => x !== 304)).toEqual([[100, 25], [504, 32]]);
  });

  it("does not go onto the pipe of another pen, unless it goes straight on in it", () => {
    const RED = COLOR[HEAT], VIOLET = "#a010d0", second = (points: Point[]): Line => ({ points, color: VIOLET });
    const turning = [pipe(100, 300), second([[300, 302], [300, 500]])], straight = [pipe(100, 300), second([[300, 300], [500, 300]])];
    const labels = (red?: string, violet?: string) => [text("HW DN 25", 200, 296, red), { ...text("HW", 303, 400, violet), angle: Math.PI / 2 }];
    expect(sizes(read(turning, labels(RED, VIOLET)))).toEqual([[100, 25], [300, null]]);
    expect(sizes(read(turning, labels()))).toEqual([[100, 25], [300, 25]]);
    expect(read(straight, [text("HW DN 25", 200, 296, RED), text("HW", 400, 296, VIOLET)]).every(({ dn }) => dn === 25)).toBe(true);
  });
});
