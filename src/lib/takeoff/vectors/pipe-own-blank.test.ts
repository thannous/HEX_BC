import { describe, expect, it } from "vitest";

import type { VectorGroupKey, VectorPageExtraction, VectorPath } from "@/lib/takeoff/vectors/extraction";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// The blank a pen repeats all over a page (pipe-own-blank.ts), on an invented sheet whose layers name the networks; lengths
// in points of the sheet. Ways it could fail, written before the change:
// - long dashes, or a line that writes its word in shapes the extraction does not read, are measured without their blanks,
//   on a straight pipe, on a curve or on the last short branch;
// - a stop between two pipes in line, an appliance drawn on a pipe, or two pipes that merely face each other a few times,
//   are measured as pipe;
// - the letters a line writes in its blanks, stroke by stroke, are counted as pipe;
// - two networks are joined through one blank; the dashed edges of an insulation become two pipes, or a supply and its
//   return, both dashed, are taken for such edges.

type Stroke = { points: readonly number[]; layer?: string; /** In the other pen of that layer. */ other?: true };
const DASH = 60, BLANK = 16;
const line = (x0: number, y0: number, x1: number, y1: number, layer = "EF"): Stroke => ({ points: [x0, y0, x1, y1], layer });
/** `count` long dashes in a row with the same blank between them, from x = 100. */
const row = (count: number, y: number, blank = BLANK, layer = "EF") => Array.from({ length: count }, (_, k) => line(100 + k * (DASH + blank), y, 100 + k * (DASH + blank) + DASH, y, layer));
const spanOf = (count: number, blank = BLANK) => count * DASH + (count - 1) * blank;

/** What the page measures of each network, in points of the sheet. */
function read(strokes: readonly Stroke[]) {
  const names = ["EF", "ECS"], paths: VectorPath[] = [], points: number[] = [];
  for (const { points: xy, layer = "EF", other } of strokes) {
    paths.push({ group: names.indexOf(layer) + (other ? names.length : 0), start: points.length / 2, count: xy.length / 2, closed: false });
    points.push(...xy);
  }
  const extraction: VectorPageExtraction = {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0, layers: names.map((name) => ({ id: name, name: `PLB_${name}`, visible: true })),
    groups: ["#0000ff", "#ff0000", "#00aaff", "#ff6600"].map((color, k): VectorGroupKey => ({ layer: names[k % 2], color, width: 0.7, dash: null })), texts: [], paths, points: Float32Array.from(points),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
  const runs = readVectorPage(extraction, { calibration: { page: 1, denominator: 50, source: "test" }, clock: () => 0 }).networks?.runs ?? [];
  return Object.fromEntries(names.flatMap((name) => {
    const length = runs.filter(({ network }) => network === name).reduce((sum, { length_pt }) => sum + length_pt, 0);
    return length > 0 ? [[name, Math.round(length)]] : [];
  }));
}

describe("the blank a pen repeats", () => {
  it("is pipe, on a long line as on a short branch", () => {
    expect(read(row(10, 300))).toEqual({ EF: spanOf(10) });
    // The branch has two dashes, and no series of its own.
    expect(read([...row(10, 300), ...row(2, 500)])).toEqual({ EF: spanOf(10) + spanOf(2) });
  });

  it("is pipe on a curve, by its chord", () => {
    // Arcs of 11° on a circle of 400 pt, 8° of dash and 3° of blank.
    const at = (degrees: number) => [600 + 400 * Math.cos((degrees * Math.PI) / 180), 420 + 400 * Math.sin((degrees * Math.PI) / 180)];
    const curve = Array.from({ length: 12 }, (_, k): Stroke => ({ points: [...at(11 * k), ...at(11 * k + 8)] }));
    expect(read(curve).EF / ((11 * 11 + 8) * (Math.PI / 180) * 400)).toBeGreaterThan(0.98);
  });

  it("is no stop of another length, on the same line or in the same pen", () => {
    expect(read([...row(10, 300), line(100, 500, 300, 500), line(322, 500, 500, 500)])).toEqual({ EF: spanOf(10) + 200 + 178 });
  });

  it("is proved by a page of equal gaps, not by a few", () => {
    expect(read(row(7, 300))).toEqual({ EF: 7 * DASH });
    const uneven = [11, 13, 15, 17, 19, 21, 23, 25, 27].flatMap((blank, k) => row(2, 100 + 60 * k, blank));
    expect(read(uneven)).toEqual({ EF: 18 * DASH });
  });

  it("is found beside another its pen repeats more often", () => {
    // Twelve pipes in two pieces, 1.4 pt apart, in the pen of the dashes: the joints of its fittings.
    const joints = Array.from({ length: 12 }, (_, k) => [line(100, 340 + 30 * k, 200, 340 + 30 * k), line(201.4, 340 + 30 * k, 300, 340 + 30 * k)]).flat();
    expect(read([...row(10, 300), ...joints])).toEqual({ EF: spanOf(10) + 12 * 200 });
    // Or a second linetype.
    expect(read([...row(10, 300), ...row(14, 400, 9), ...row(3, 500, 9)])).toEqual({ EF: spanOf(10) + spanOf(14, 9) + spanOf(3, 9) });
  });

  it("is no appliance whose sides close the pipe at both ends", () => {
    const pipe = row(10, 300), sides = [160, 176].map((x) => line(x, 290, x, 310, "ECS"));
    expect(read([...pipe, ...sides]).EF).toBe(spanOf(10) - BLANK);
  });

  it("is no edge of an insulation, but two dashed lines side by side are a supply and its return", () => {
    const short = (y: number) => Array.from({ length: 20 }, (_, k) => line(100 + 14 * k, y, 110 + 14 * k, y)), whole = 19 * 14 + 10;
    expect(read([...short(300), ...short(305.7)])).toEqual({ EF: 2 * whole });
    expect(read([line(100, 300, 500, 300), ...short(296), ...short(304)])).toEqual({ EF: 400 });
  });

  it("joins no two networks", () => {
    const mixed = row(10, 300).map((stroke, k): Stroke => ({ ...stroke, layer: k < 9 ? "EF" : "ECS" }));
    expect(read(mixed)).toEqual({ EF: spanOf(9), ECS: DASH });
  });

  it("holds the letters of the line, which are no pipe", () => {
    // An E in four strokes in the middle of each blank.
    const letters = Array.from({ length: 9 }, (_, k) => 100 + DASH + k * (DASH + BLANK) + 5).flatMap((x) => [line(x, 296, x, 304), line(x, 296, x + 6, 296), line(x, 300, x + 5, 300), line(x, 304, x + 6, 304)]);
    expect(read([...row(10, 300), ...letters])).toEqual({ EF: spanOf(10) });
    // Nor is one short branch in each of them.
    const branches = Array.from({ length: 9 }, (_, k) => 100 + DASH + k * (DASH + BLANK) + BLANK / 2).map((x) => line(x, 300, x, 307));
    expect(read([...row(10, 300), ...branches]).EF).toBe(spanOf(10) + 9 * 7);
    // Nor are two of them side by side.
    const pairs = branches.flatMap(({ points: [x, y0, , y1] }) => [line(x - 3, y0, x - 3, y1), line(x + 3, y0, x + 3, y1)]);
    expect(read([...row(10, 300), ...pairs]).EF).toBe(spanOf(10) + 18 * 7);
    // Nor are two short pipes of another pen, on both sides of the line.
    const pipes = [294, 306].map((y): Stroke => ({ ...line(166, y, 174, y), other: true }));
    expect(read([...row(9, 300, 24), ...pipes])).toEqual({ EF: spanOf(9, 24) + 16 });
    // A branch that leaves the dash next to the blank is no letter.
    expect(read([...row(10, 300), line(158, 300, 158, 360)]).EF).toBe(spanOf(10) + 60);
  });
});
