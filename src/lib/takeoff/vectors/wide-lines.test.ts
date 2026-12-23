import { describe, expect, it } from "vitest";

import { linesOf } from "@/lib/takeoff/vectors/extraction-child/wide-lines.mjs";

// The filled quadrilaterals that draw lines (wide-lines.mjs), on invented pieces, in points. Ways it could fail, written
// before the change:
// - a radiator, alone, along a wall of windows or on pipes printed as fills too, or a manifold, is read as pipe;
// - a pipe printed in dashes, in pieces that turn or branch, or in one long piece, is lost, or its short branch is;
// - the same radiator printed several times adds up to a line;
// - a sheet of twenty thousand fills takes seconds.

type Piece = { axis: [number, number, number, number]; width: number; layer: string | null; color: string };
const RED = "#ff0000";
const piece = (axis: Piece["axis"], width = 0.7, color = RED): Piece => ({ axis, width, layer: null, color });
/** `count` pieces in a row, of one length, with the same blank between them. */
const row = (count: number, long: number, blank: number, width: number) =>
  Array.from({ length: count }, (_, k) => piece([100 + k * (long + blank), 300, 100 + k * (long + blank) + long, 300], width));
const read = (pieces: Piece[]) => linesOf(pieces) as Piece[];

describe("the lines printed as fills", () => {
  // A radiator of 1 m by 0.10 m at 1/50.
  const radiator = (x: number, y: number) => piece([x, y, x + 56.7, y], 5.7);

  it("reads a long piece, dashes, and pieces that turn or branch as lines", () => {
    const long = [piece([100, 100, 500, 100])];
    const dashes = row(20, 18, 16, 3.4);
    const path = [piece([100, 200, 180, 200], 2), piece([180, 200, 180, 260], 2), piece([140, 200, 140, 170], 2)];
    expect([long, dashes, path].map(read)).toEqual([long, dashes, path]);
  });

  it("reads no radiator as a line, alone, along the windows of a wall, printed twice over or between two pipes", () => {
    expect(read([radiator(100, 100)])).toEqual([]);
    expect(read(row(8, 56.7, 34, 5.7))).toEqual([]);
    expect(read(Array.from({ length: 8 }, () => radiator(100, 100)))).toEqual([]);
    // The pipes of its colour are fills too: they are read without it.
    const pipes = [piece([20, 100, 100, 100]), piece([156.7, 100, 600, 100])];
    expect(read([...pipes, radiator(100, 100)])).toEqual(pipes);
  });

  it("reads the short pieces of a pen that draws lines, never those of a pen that seldom does", () => {
    const main = piece([100, 100, 500, 100]), sample = piece([700, 50, 712, 50]);
    expect(read([main, sample])).toEqual([main, sample]);
    // Another colour, layer or width is another pen.
    const others = [piece([700, 50, 712, 50], 0.7, "#0000ff"), { ...sample, layer: "1" }, piece([700, 50, 712, 50], 2)];
    expect(read([main, ...others])).toEqual([main]);
    // Symbols make up most of its ink: only its line is read.
    const symbols = Array.from({ length: 50 }, (_, k) => piece([100, 300 + 9 * k, 112, 300 + 9 * k]));
    expect(read([main, ...symbols])).toEqual([main]);
  });

  it("reads twenty thousand fills in a moment", () => {
    const hatch = Array.from({ length: 20_000 }, (_, k) => piece([100 + (k % 200), 100 + 2 * Math.floor(k / 200), 100.8 + (k % 200), 100.5 + 2 * Math.floor(k / 200)], 0.3));
    const start = performance.now();
    expect(read(hatch)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});
