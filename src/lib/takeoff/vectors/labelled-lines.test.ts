import { describe, expect, it } from "vitest";

import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// The line a complete label is written on, in a pen the page does not decide (labelled-lines.ts), on an invented sheet
// without layers nor legend, at 1/50. Ways it could go wrong, written before the change:
// - the labelled line stays « à revoir » because the rest of its pen draws the building;
// - the whole pen is taken with it, or a branch, or a line of the pen that only crosses it;
// - a column, a cupboard or a wall takes the label printed by it, although the page writes in the pen of its walls;
// - a label written in another ink, one without a size, or one that points at the line from afar, names it;
// - the line goes on past the label of another network, or stops at its elbow or in its own gaps;
// - the coloured edge of a ditch, along the pipe, takes the network of the labels written on the pipe;
// - a black or grey line is counted to lay, although the sheet draws the existing networks so.

type Point = [number, number];
type Line = { points: Point[]; color?: string; width?: number };
const PEN = "#b03080", BLACK = "#000000", GREY = "#989898", GREEN = "#10a040";
const HEAVY = 2.8, THIN = 0.3;
/** A 6 pt text whose middle is at x, its baseline at y. */
const text = (str: string, x: number, y: number, color = PEN): VectorText =>
  ({ str, x: x - 1.65 * str.length, y, width: 3.3 * str.length, height: 6, angle: 0, color });
/** The building: thin walls of the ink that writes everything. */
const walls = (color = PEN, width = THIN): Line[] => Array.from({ length: 30 }, (_, k) => ({ color, width, points: [[50, 420 + 11 * k], [1100, 420 + 11 * k]] }));

function read(lines: readonly Line[], texts: readonly VectorText[]) {
  const groups: VectorGroupKey[] = [], paths: VectorPath[] = [], points: number[] = [];
  for (const { points: line, color = PEN, width = HEAVY } of lines) {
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

  it("is read in the pen that draws the building too, and leaves the rest of the pen « à revoir »", () => {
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

  it("is read across the gaps it writes its name in", () => {
    const label = text("EU Ø200", 300, 202), dash = (from: number): Line => ({ width: THIN, points: [[from, 200], [from + 16, 200]] });
    const dashes = Array.from({ length: 5 }, (_, k) => [dash(182 + 20 * k), dash(314 + 20 * k)]).flat();
    expect(read([...dashes, ...walls()], [label]).runs).toEqual([["EU", 200, 228]]);
  });

  it.each(["EU Ø200 existant", "EU existant Ø200", "EU Ø200 ex.", "EU Ø200 à déposer", "EU Ø200 à conserver", "EU Ø200 hors lot",
    "EU Ø200 non compris", "EU Ø200 (NC)", "EU Ø200 déjà posé", "EU Ø200 à reprendre", "EU Ø200 par autre lot", "EU Ø200 lot VRD"])("is no pipe to lay where it says « %s »", (words) => {
    const label = text(words, 300, 196), named = text(words, 300, 202), gap = named.width / 2 + 6;
    const parts = [[100, 300 - gap], [300 + gap, 500]].map(([from, to]): Line => ({ width: THIN, points: [[from, 200], [to, 200]] }));
    expect(read([main, ...walls()], [label])).toEqual({ runs: [], open: 2 });
    expect(read([...parts, ...walls()], [named]).runs).toEqual([]);
    // Nor is the line that goes on from it, whatever label it carries further on.
    expect(read([main, ...walls()], [text(words, 200, 196), text("EU Ø200", 420, 196)]).runs).toEqual([]);
  });

  it.each([["grey", GREY], ["black", BLACK]])("is not counted in %s: only the sheet's legend, a note or nobody tells the existing pipes from the new ones", (_, ink) => {
    const label = text("EU Ø200", 300, 196, ink), named = text("EU Ø200", 300, 202, ink), beside: Line = { ...main, color: ink };
    const parts = [[100, 280], [320, 500]].map(([from, to]): Line => ({ color: ink, points: [[from, 200], [to, 200]] }));
    const legend: Line = { color: ink, points: [[600, 58], [640, 58]] }, row = (str: string) => ({ ...text(str, 0, 60, BLACK), x: 650 });
    for (const words of [[], [row("Réseau EU existant")], [row("Existant")], [text("Les canalisations existantes sont représentées", 600, 780, BLACK), text("en gris ou en noir", 600, 790, BLACK)]]) {
      const sample = words.length === 1 ? [legend] : [];
      expect(read([beside, ...sample, ...walls(ink)], [label, ...words]).runs).toEqual([]);
      expect(read([...parts, ...sample, ...walls(ink)], [named, ...words]).runs).toEqual([]);
    }
  });

  it("is not the edge of a column beside a label of the same ink", () => {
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

  it("is the nearest line of its ink, even in short thin dashes, not the next one", () => {
    const dots = Array.from({ length: 40 }, (_, k): Line => ({ width: 1.4, points: [[200 + 6 * k, 196], [204 + 6 * k, 196]] }));
    expect(read([{ points: [[100, 202], [500, 202]] }, ...dots, ...walls(PEN, 0.8)], [text("EU Ø200", 300, 193)]).runs).toEqual([["EU", 200, 238]]);
  });

  it("is still read beside another line, in a pen that two labels alone have shown to draw pipes", () => {
    const other: Line = { points: [[600, 200], [1000, 200]] }, kerb: Line = { color: GREEN, width: 1.7, points: [[600, 202], [1000, 202]] };
    const beside = text("EU Ø200", 800, 196);
    expect(read([main, other, kerb, ...walls()], [text("EU Ø200", 200, 196), beside]).runs).toEqual([["EU", 200, 400]]);
    expect(read([main, other, kerb, ...walls()], [text("EU Ø200", 200, 196), text("EU Ø200", 400, 196), beside]).runs).toEqual([["EU", 200, 400], ["EU", 200, 400]]);
  });

  it("is not a heavy wall beside the pipe of its network, nor one a leader leaves behind", () => {
    const wall: Line = { color: BLACK, points: [[100, 200], [500, 200]] }, brown = "#b36b00";
    const legend: Line[] = [{ color: brown, width: 0.7, points: [[40, 57], [90, 57]] }, { color: GREEN, width: 0.7, points: [[40, 77], [90, 77]] }];
    const rows = [{ ...text("Eaux usées", 0, 60), x: 100 }, { ...text("Eaux pluviales", 0, 80), x: 100 }], label = text("EU Ø100", 300, 196, BLACK);
    const near: Line = { color: brown, width: 0.7, points: [[100, 180], [500, 180]] }, far: Line = { color: brown, width: 0.7, points: [[100, 330], [500, 330]] };
    const leader: Line = { color: BLACK, width: THIN, points: [[313, 194], [330, 330]] };
    expect(read([...legend, wall, near, ...walls(BLACK)], [...rows, label]).runs).toEqual([["EU", 100, 400]]);
    expect(read([...legend, wall, far, leader, ...walls(BLACK)], [...rows, label]).runs).toEqual([["EU", 100, 400]]);
  });

  it("keeps its labels from the coloured line that a black stroke leads to, black as it is", () => {
    const at = [160, 300, 440], ditch: Line = { color: "#0000ff", width: 1.7, points: [[100, 240], [500, 240]] }, labels = at.map((x) => text("EU Ø200", x, 196, BLACK));
    const strokes = at.map((x): Line => ({ color: BLACK, width: THIN, points: [[x + 14, 196], [x + 16, 240]] }));
    expect(read([{ ...main, color: BLACK }, ditch, ...strokes, ...walls(BLACK)], labels).runs).toEqual([]);
    // A line of their ink no heavier than the building is a wall as well: the labels name the coloured one, as without it.
    for (const wall of [[], [{ ...main, color: BLACK, width: THIN }]]) expect(read([...wall, ditch, ...strokes, ...walls(BLACK)], labels).runs).toEqual([["EU", 200, 400]]);
  });
});
