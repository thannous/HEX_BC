import { describe, expect, it } from "vitest";

import { linesOf, wideLines } from "@/lib/takeoff/vectors/extraction-child/wide-lines.mjs";

// The filled quadrilaterals that draw lines (wide-lines.mjs), on invented pieces, in points. Ways it could fail, written
// before the change:
// - a radiator, alone, along a wall of windows or on pipes printed as fills too, or a manifold, is read as pipe;
// - a pipe printed in dashes, in pieces that turn or branch, or in one long piece, is lost, or its short branch is;
// - the same radiator printed several times adds up to a line;
// - two contours of one paint that cancel, so that nothing is printed, are read as pipe, or a pipe filled twice is not;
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

  it("reads what one paint fills, never two contours of it that cancel", () => {
    /** The contours of one paint, each a pipe 3 pt wide drawn one way or the other. */
    const paint = (even: boolean, ...pipes: { y: number; back?: boolean }[]) => {
      const xy: number[] = [], contours = pipes.map(({ y, back }) => {
        const corners = [[100, y], [500, y], [500, y + 3], [100, y + 3]], start = xy.length;
        for (const corner of back ? corners.toReversed() : corners) xy.push(...corner);
        return { start, end: xy.length, box: [100, y, 500, y + 3] };
      });
      return wideLines(xy, contours, even).map(({ axis }) => axis[1]);
    };
    const pipe = { y: 300 }, back = { y: 300, back: true }, other = { y: 400 };
    // Even-odd: twice is nothing, three times is once. Otherwise only opposite turns cancel.
    expect([paint(true, pipe), paint(true, pipe, pipe, other), paint(true, pipe, back), paint(true, pipe, pipe, pipe)]).toEqual([[301.5], [401.5], [], [301.5]]);
    expect([paint(false, pipe, back, other), paint(false, pipe, pipe), paint(false, back)]).toEqual([[401.5], [301.5], [301.5]]);
  });

  it("reads twenty thousand fills in a moment", () => {
    const hatch = Array.from({ length: 20_000 }, (_, k) => piece([100 + (k % 200), 100 + 2 * Math.floor(k / 200), 100.8 + (k % 200), 100.5 + 2 * Math.floor(k / 200)], 0.3));
    const start = performance.now();
    expect(read(hatch)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

describe("the fills of a real sheet (relecture 1699)", () => {
  const contours = (...shapes: number[][]) => {
    const xy = shapes.flat(), subpaths: { start: number; end: number; box: number[] }[] = [];
    let start = 0;
    for (const shape of shapes) {
      const xs = shape.filter((_, k) => k % 2 === 0), ys = shape.filter((_, k) => k % 2 === 1);
      subpaths.push({ start, end: start + shape.length, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
      start += shape.length;
    }
    return { xy, subpaths };
  };
  const linesIn = (even: boolean, ...shapes: number[][]) => { const { xy, subpaths } = contours(...shapes); return wideLines(xy, subpaths, even) as { axis: number[]; width: number }[]; };
  it("reads no long radiators in a row as a line", () => {
    expect(read(row(4, 113.4, 34, 5.7))).toEqual([]);
  });
  it("reads the dashes whose blank is half a dash", () => {
    for (const [long, blank, width] of [[12.7, 6.35, 0.85], [6.35, 3.175, 0.7], [14.17, 7.086, 0.85]]) expect(read(row(20, long, blank, width))).toHaveLength(20);
  });
  it("reads a piece whose ends are cut in a mitre, at its width across", () => {
    expect(linesIn(false, [100, 100, 200, 100, 197, 103, 103, 103])).toMatchObject([{ width: 3 }]);
  });
  it("reads no slot of an even-odd panel, but its pieces alone", () => {
    const slot = (y: number) => [110, y, 190, y, 190, y + 2, 110, y + 2];
    expect(linesIn(true, [100, 100, 200, 100, 200, 160, 100, 160], slot(110), slot(120), slot(130))).toEqual([]);
    expect(linesIn(true, slot(110), slot(120))).toHaveLength(2);
  });
  it("gives one pen one width, whichever way each piece was rounded", () => {
    const pieces = Array.from({ length: 8 }, (_, k) => piece([100, 100 + 20 * k, 500, 100 + 20 * k], k % 2 ? 0.8 : 0.9));
    expect(new Set(read(pieces).map(({ width }) => width)).size).toBe(1);
  });
  it("reads no lawn, however many blades it has", () => {
    const lawn = Array.from({ length: 60_000 }, (_, k) => piece([(k % 1000) * 1.1, Math.floor(k / 1000) * 3, (k % 1000) * 1.1 + 2, Math.floor(k / 1000) * 3 + 2], 0.5, "#00a000"));
    expect(read(lawn).length).toBe(0);
  });
});
