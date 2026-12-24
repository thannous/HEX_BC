import { describe, expect, it } from "vitest";

import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// The line a complete label is written on, in a pen the page does not decide (labelled-lines.ts), on an invented sheet
// without layers nor legend, at 1/50. Ways it could go wrong, written before the change:
// - the labelled line stays « à revoir » because the rest of its black pen draws the building;
// - the whole pen is taken with it, or a branch, or a line of the pen that only crosses it;
// - a column, a cupboard or a wall takes the label printed by it, although the page writes in the pen of its walls;
// - a label written in another ink, one without a size, or one that points at the line from afar, names it;
// - the line goes on past the label of another network, or stops at its elbow or in its own gaps;
// - the coloured edge of a ditch, along the pipe, takes the network of the labels written on the pipe.

type Point = [number, number];
type Line = { points: Point[]; color?: string; width?: number };
const BLACK = "#000000", GREY = "#989898", GREEN = "#10a040";
const HEAVY = 2.8, THIN = 0.3;
/** A 6 pt text whose middle is at x, its baseline at y. */
const text = (str: string, x: number, y: number, color = BLACK): VectorText =>
  ({ str, x: x - 1.65 * str.length, y, width: 3.3 * str.length, height: 6, angle: 0, color });
/** The building: thin walls of the ink that writes everything. */
const walls = (color = BLACK, width = THIN): Line[] => Array.from({ length: 30 }, (_, k) => ({ color, width, points: [[50, 420 + 11 * k], [1100, 420 + 11 * k]] }));

function read(lines: readonly Line[], texts: readonly VectorText[]) {
  const groups: VectorGroupKey[] = [], paths: VectorPath[] = [], points: number[] = [];
  for (const { points: line, color = BLACK, width = HEAVY } of lines) {
    let group = groups.findIndex((key) => key.width === width && key.color === color);
    if (group < 0) group = groups.push({ layer: null, color, width, dash: null }) - 1;
    paths.push({ group, start: points.length / 2, count: line.length, closed: false });
    points.push(...line.flat());
  }
  const sheet: VectorPageExtraction = {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0, layers: [], groups, texts: [...texts], paths, points: Float32Array.from(points),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
  const reading = readVectorPage(sheet, { calibration: { page: 1, denominator: 50, source: "test" }, clock: () => 0 });
  return { runs: (reading.networks?.runs ?? []).map(({ network, dn, length_pt }) => [network, dn, Math.round(length_pt)]).sort((left, right) => Number(right[2]) - Number(left[2])),
    open: reading.groups.filter((group) => group.class === null).length };
}

describe("the line a complete label is written on", () => {
  const main: Line = { points: [[100, 200], [500, 200]] };

  it("is read in a black pen heavier than the building's, and leaves the rest of the pen « à revoir »", () => {
    const { runs, open } = read([main, { points: [[700, 100], [700, 300]] }, ...walls()], [text("EU PVC Ø200", 300, 196)]);
    expect(runs).toEqual([["EU", 200, 400]]);
    expect(open).toBe(2);
  });

  it("goes round an elbow, and not into the branches of a tee", () => {
    const elbow: Line = { points: [[500, 200], [500, 350]] };
    expect(read([main, elbow, ...walls()], [text("EU Ø200", 300, 196)]).runs).toEqual([["EU", 200, 400], ["EU", 200, 150]]);
    const tee: Line[] = [{ points: [[500, 200], [500, 350]] }, { points: [[500, 200], [500, 80]] }];
    expect(read([main, ...tee, ...walls()], [text("EU Ø200", 300, 196)]).runs).toEqual([["EU", 200, 400]]);
  });

  it("is read across the gaps it writes its name in, whatever its grey", () => {
    const label = text("EU Ø200", 300, 202, GREY), dash = (from: number): Line => ({ color: GREY, width: THIN, points: [[from, 200], [from + 16, 200]] });
    const dashes = Array.from({ length: 5 }, (_, k) => [dash(182 + 20 * k), dash(314 + 20 * k)]).flat();
    expect(read([...dashes, ...walls(GREY)], [label]).runs).toEqual([["EU", 200, 228]]);
  });

  it.each(["EU Ø200 existant", "EU existant Ø200", "EU Ø200 ex.", "EU Ø200 à déposer", "EU Ø200 à conserver", "EU Ø200 hors lot"])("is no pipe to lay where it says « %s »", (words) => {
    const label = text(words, 300, 196), named = text(words, 300, 202, GREY), gap = named.width / 2 + 6;
    const grey = [[100, 300 - gap], [300 + gap, 500]].map(([from, to]): Line => ({ color: GREY, width: THIN, points: [[from, 200], [to, 200]] }));
    expect(read([main, ...walls()], [label])).toEqual({ runs: [], open: 2 });
    expect(read([...grey, ...walls(GREY)], [named]).runs).toEqual([]);
    // Nor is the line that goes on from it, whatever label it carries further on.
    expect(read([main, ...walls()], [text(words, 200, 196), text("EU Ø200", 420, 196)]).runs).toEqual([]);
  });

  it("is no pipe to lay in the ink a note of the sheet gives to the existing networks", () => {
    const named = text("EU Ø200", 300, 202, GREY), grey = [[100, 280], [320, 500]].map(([from, to]): Line => ({ color: GREY, width: THIN, points: [[from, 200], [to, 200]] }));
    const note = (ink: string) => text(`Nota : les réseaux existants sont représentés en ${ink}`, 600, 780);
    expect(read([...grey, ...walls(GREY)], [named]).runs).toEqual([["EU", 200, 400]]);
    expect(read([...grey, ...walls(GREY)], [named, note("gris")]).runs).toEqual([]);
    expect(read([main, ...walls()], [text("EU Ø200", 300, 196), note("noir")]).runs).toEqual([]);
    // The note on the greys says nothing of a black line.
    expect(read([main, ...walls()], [text("EU Ø200", 300, 196), note("gris")]).runs).toEqual([["EU", 200, 400]]);
  });

  it("is no wall, nor the edge of a column, beside a label of the same ink", () => {
    const wall: Line = { width: THIN, points: [[200, 200], [400, 200]] };
    expect(read([wall, ...walls()], [text("EU Ø100", 300, 196)]).runs).toEqual([]);
    expect(read([{ points: [[290, 200], [310, 200]] }, ...walls()], [text("EU Ø100", 300, 196)]).runs).toEqual([]);
  });

  it("is no outline of a room, in one stroke or in four", () => {
    const corners: Point[] = [[100, 200], [500, 200], [500, 380], [100, 380], [100, 200]];
    for (const room of [[{ points: corners }], corners.slice(1).map((to, k): Line => ({ points: [corners[k], to] }))]) {
      expect(read([...room, ...walls()], [text("EU PVC Ø100", 300, 196)])).toEqual({ runs: [], open: 2 });
    }
    // Three sides are a pipe that goes round.
    expect(read([{ points: corners.slice(0, 4) }, ...walls()], [text("EU PVC Ø100", 300, 196)]).runs).toEqual([["EU", 100, 400], ["EU", 100, 400], ["EU", 100, 180]]);
  });

  it("is named by its own ink, with its network and its size, along it", () => {
    for (const label of [text("EU Ø200", 300, 196, GREEN), text("EU", 300, 196), text("EU Ø200", 300, 170), { ...text("EU Ø200", 300, 210), angle: Math.PI / 2 }]) {
      expect(read([main, ...walls()], [label]).runs).toEqual([]);
    }
  });

  it("is the nearest line of the page, and of one network", () => {
    const nearer: Line = { color: GREEN, points: [[100, 199], [500, 199]] };
    expect(read([{ points: [[100, 204], [500, 204]] }, nearer, ...walls()], [text("EU Ø200", 300, 196)]).runs).toEqual([]);
    expect(read([main, ...walls()], [text("EU Ø200", 200, 196), text("EP Ø200", 400, 196)]).runs).toEqual([]);
  });

  it("is not the next line of its ink when the nearest one is thinner, in short dashes", () => {
    const dots = Array.from({ length: 40 }, (_, k): Line => ({ width: 1.4, points: [[200 + 6 * k, 196], [204 + 6 * k, 196]] }));
    expect(read([{ points: [[100, 202], [500, 202]] }, ...dots, ...walls(BLACK, 0.8)], [text("EU Ø200", 300, 193)]).runs).toEqual([]);
    // Nor are those dashes a line that names itself: they go on under the text, a little aslant.
    const aslant = dots.map((dot): Line => ({ ...dot, points: dot.points.map(([x, y]): Point => [x, y + (x - 260) / 25]) }));
    expect(read([...aslant, ...walls(BLACK, 0.8)], [text("EU Ø200", 300, 193)]).runs).toEqual([]);
  });

  it("is still read beside another line, in a pen that two labels alone have shown to draw pipes", () => {
    const other: Line = { points: [[600, 200], [1000, 200]] }, kerb: Line = { color: GREEN, width: 1.7, points: [[600, 202], [1000, 202]] };
    const beside = text("EU Ø200", 800, 196);
    expect(read([main, other, kerb, ...walls()], [text("EU Ø200", 200, 196), beside]).runs).toEqual([["EU", 200, 400]]);
    expect(read([main, other, kerb, ...walls()], [text("EU Ø200", 200, 196), text("EU Ø200", 400, 196), beside]).runs).toEqual([["EU", 200, 400], ["EU", 200, 400]]);
  });

  it("is not a heavy wall beside the pipe of its network, nor one a leader leaves behind", () => {
    const wall: Line = { points: [[100, 200], [500, 200]] }, brown = "#b36b00";
    const legend: Line[] = [{ color: brown, width: 0.7, points: [[40, 57], [90, 57]] }, { color: GREEN, width: 0.7, points: [[40, 77], [90, 77]] }];
    const rows = [{ ...text("Eaux usées", 0, 60), x: 100 }, { ...text("Eaux pluviales", 0, 80), x: 100 }], label = text("EU Ø100", 300, 196);
    const near: Line = { color: brown, width: 0.7, points: [[100, 180], [500, 180]] }, far: Line = { color: brown, width: 0.7, points: [[100, 330], [500, 330]] };
    const leader: Line = { width: THIN, points: [[313, 194], [330, 330]] };
    expect(read([...legend, wall, near, ...walls()], [...rows, label]).runs).toEqual([["EU", 100, 400]]);
    expect(read([...legend, wall, far, leader, ...walls()], [...rows, label]).runs).toEqual([["EU", 100, 400]]);
  });

  it("keeps its labels from the coloured line that a black stroke leads to", () => {
    const at = [160, 300, 440], ditch: Line = { color: "#0000ff", width: 1.7, points: [[100, 240], [500, 240]] }, labels = at.map((x) => text("EU Ø200", x, 196));
    const strokes = at.map((x): Line => ({ width: THIN, points: [[x + 14, 196], [x + 16, 240]] }));
    expect(read([main, ditch, ...strokes, ...walls()], labels).runs).toEqual([["EU", 200, 400]]);
    // Without a line of their own ink, the labels name the coloured one as before.
    expect(read([ditch, ...strokes, ...walls()], labels).runs).toEqual([["EU", 200, 400]]);
  });
});
