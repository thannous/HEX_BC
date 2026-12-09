import { describe, expect, it } from "vitest";

import { lengthInPoints } from "@/lib/takeoff/plan-traces/geometry";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";

import { checkTraceOverlaps, overlapCheckTooLarge, TRACE_OVERLAP, type OverlapAdd, type OverlapTrace } from "./trace-overlap";

// Whether a tracé about to be kept measures again what one kept on its page measures: fictional runs and rooms on a
// fictional A3 sheet (1190 × 842 points). A millimetre of paper is 1/MM_PER_POINT points; at 1/50, 5 cm is 1 mm of paper.

const SIZE = { width: 1190, height: 842 };
const at = (x: number, y: number) => ({ x: x / SIZE.width, y: y / SIZE.height });
const mm = (value: number) => value / MM_PER_POINT;
const POSTE = "d0000000-0000-4000-8000-000000000001";
const OTHER = "d0000000-0000-4000-8000-000000000002";
const kept = (id: number, points: Array<{ x: number; y: number }>, values: Partial<OverlapTrace> = {}): OverlapTrace => ({
  id: `f0000000-0000-4000-8000-${String(id).padStart(12, "0")}`, itemId: OTHER, kind: "length", points, ...values });
const adding = (points: Array<{ x: number; y: number }>, values: Partial<OverlapAdd> = {}): OverlapAdd => ({
  id: "e0000000-0000-4000-8000-000000000001", itemId: POSTE, kind: "length", origin: "hand", points, ...values });
const lengthOf = (pieces: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>) =>
  pieces.reduce((sum, points) => sum + lengthInPoints(points, SIZE), 0);
const room = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

describe("two runs", () => {
  const main = kept(1, [at(100, 400), at(700, 400)]);

  it("overlap where one runs over the other: the other poste named, the common length along the new run", () => {
    const [check] = checkTraceOverlaps([adding([at(300, 400), at(900, 400)])], [main], SIZE);
    expect(check).toMatchObject({ kind: "length", refused: false, with: [{ traceId: main.id, itemId: OTHER, samePoste: false }] });
    expect(check!.shared).toBeCloseTo(400, 6);
    expect(lengthOf(check!.with[0]!.pieces)).toBeCloseTo(400, 6);
  });

  it("do not overlap side by side 5 cm apart at 1/50 (1 mm of paper), and do at 2 cm (0,4 mm)", () => {
    expect(checkTraceOverlaps([adding([at(100, 400 + mm(1)), at(700, 400 + mm(1))])], [main], SIZE)).toEqual([]);
    expect(checkTraceOverlaps([adding([at(100, 400 + mm(0.4)), at(700, 400 + mm(0.4))])], [main], SIZE)).toHaveLength(1);
  });

  it("do not overlap where they cross, square on or askew, nor where a branch leaves the run", () => {
    expect(checkTraceOverlaps([adding([at(400, 100), at(400, 700)])], [main], SIZE)).toEqual([]);
    expect(checkTraceOverlaps([adding([at(200, 300), at(600, 500)])], [main], SIZE)).toEqual([]);
    expect(checkTraceOverlaps([adding([at(400, 400), at(400, 700)])], [main], SIZE)).toEqual([]);
  });

  it("do not overlap over less than the minimum common length (two runs traced end to end that met a little early)", () => {
    const short = mm(TRACE_OVERLAP.minCommonMm) - 1;
    expect(checkTraceOverlaps([adding([at(700 - short, 400), at(1000, 400)])], [main], SIZE)).toEqual([]);
    expect(checkTraceOverlaps([adding([at(700 - short - 2, 400), at(1000, 400)])], [main], SIZE)).toHaveLength(1);
  });

  it("follow a turn: the common part continues round a corner of both", () => {
    const corner = kept(2, [at(100, 100), at(400, 100), at(400, 300)]);
    const [check] = checkTraceOverlaps([adding([at(200, 100), at(400, 100), at(400, 250)])], [corner], SIZE);
    expect(check!.shared).toBeCloseTo(350, 6);
  });

  it("are cut to what they do not share, both ends kept, the fringe of the tolerance aside", () => {
    const inside = kept(3, [at(300, 400), at(500, 400)]);
    const [check] = checkTraceOverlaps([adding([at(100, 400), at(900, 400)])], [inside], SIZE);
    expect(check!.trimmed).toHaveLength(2);
    // 800 points less the 200 in common, cut where the other run ends.
    expect(lengthOf(check!.trimmed!)).toBeCloseTo(600, 6);
    expect(checkTraceOverlaps(check!.trimmed!.map((points, index) => adding(points, { id: `e0000000-0000-4000-8000-00000000001${index}` })),
      [inside], SIZE)).toEqual([]);
  });

  it("leave nothing to cut where the whole run is already kept", () => {
    const [check] = checkTraceOverlaps([adding([at(200, 400), at(600, 400)])], [main], SIZE);
    expect(check!.trimmed).toBeNull();
  });

  it("are counted once where two tracés cover the same stretch, each named", () => {
    const again = kept(4, [at(100, 400), at(700, 400)], { itemId: POSTE });
    const [check] = checkTraceOverlaps([adding([at(300, 400), at(900, 400)])], [main, again], SIZE);
    expect(check!.with.map((entry) => entry.samePoste)).toEqual([false, true]);
    expect(check!.shared).toBeCloseTo(400, 6);
  });

  it("compare the runs of one take with each other (a run taken twice in one selection)", () => {
    const first = adding([at(100, 600), at(700, 600)]);
    const second = adding([at(100, 600), at(700, 600)], { id: "e0000000-0000-4000-8000-000000000002" });
    const checks = checkTraceOverlaps([first, second], [], SIZE);
    expect(checks.map((check) => check.id)).toEqual([second.id]);
  });

  it("never overlap themselves: a tracé already kept under the add's own identity is the same command sent again", () => {
    const add = adding([at(100, 400), at(700, 400)], { id: main.id });
    expect(checkTraceOverlaps([add], [main], SIZE)).toEqual([]);
  });

  it("are found among hundreds of runs kept on the page, only the near one named", () => {
    const many = Array.from({ length: 300 }, (_, index) => kept(100 + index, [at(20 + (index % 30) * 38, 20 + Math.floor(index / 30) * 30),
      at(40 + (index % 30) * 38, 30 + Math.floor(index / 30) * 30)]));
    const [check] = checkTraceOverlaps([adding([at(300, 400), at(900, 400)])], [...many, main], SIZE);
    expect(check!.with.map((entry) => entry.traceId)).toEqual([main.id]);
  });

  it("are not compared on a page holding more points than it keeps", () => {
    const heavy = Array.from({ length: 20 }, (_, index) => kept(200 + index, Array.from({ length: 1000 }, (__, point) => at(point, index))));
    expect(overlapCheckTooLarge([adding([at(0, 0), at(10, 0)])], heavy)).toBe(true);
    expect(overlapCheckTooLarge([adding([at(0, 0), at(10, 0)])], heavy.slice(1))).toBe(false);
  });

  it("are never compared with a surface", () => {
    expect(checkTraceOverlaps([adding([at(100, 400), at(700, 400)])], [kept(5, room(100, 400, 700, 500), { kind: "surface" })], SIZE))
      .toEqual([]);
  });
});

describe("two surfaces", () => {
  it("allows half of a six-point square far from the page origin and refuses a little more", () => {
    const square = (x: number) => [[x, 800], [x + 6, 800], [x + 6, 806], [x, 806]]
      .map(([px, py]) => ({ x: px / 1000, y: py / 1000 }));
    const earlier = kept(1, square(700), { itemId: POSTE, kind: "surface" });
    const compare = (x: number) => checkTraceOverlaps([adding(square(x), { kind: "surface" })], [earlier], { width: 1000, height: 1000 });
    expect(compare(703)).toEqual([]);
    expect(compare(702.99)[0]?.refused).toBe(true);
  });

  it("counts exactly ten percent even when the normalised shoelace area rounds upward", () => {
    const square = (x: number) => [{ x, y: 0 }, { x: x + 0.1, y: 0 }, { x: x + 0.1, y: 0.1 }, { x, y: 0.1 }];
    const earlier = kept(1, square(0), { itemId: POSTE, kind: "surface" });
    const compare = (x: number) => checkTraceOverlaps([adding(square(x), { kind: "surface" })], [earlier], { width: 1000, height: 1000 });
    expect(compare(0.09)[0]?.refused).toBe(true);
    expect(compare(0.09001)).toEqual([]);
  });

  const theirs = kept(10, room(100, 100, 300, 300), { kind: "surface" });

  it("overlap by D88's rule, with what they share", () => {
    const [check] = checkTraceOverlaps([adding(room(200, 100, 400, 300), { kind: "surface" })], [theirs], SIZE);
    expect(check).toMatchObject({ kind: "surface", refused: false, with: [{ samePoste: false }] });
    expect(check!.shared).toBeCloseTo(100 * 200, 3);
  });

  it("do not overlap by a band along a shared wall (a neighbour traced a few points over it)", () => {
    expect(checkTraceOverlaps([adding(room(297, 100, 500, 300), { kind: "surface" })], [theirs], SIZE)).toEqual([]);
  });

  it("are cut to what they do not share", () => {
    const [check] = checkTraceOverlaps([adding(room(200, 100, 400, 300), { kind: "surface" })], [theirs], SIZE);
    expect(check!.trimmed).toHaveLength(1);
    expect(checkTraceOverlaps([adding(check!.trimmed![0]!, { kind: "surface" })], [theirs], SIZE)).toEqual([]);
  });

  it("are not cut where the new one surrounds the other (it would leave a hole)", () => {
    const [check] = checkTraceOverlaps([adding(room(50, 50, 400, 400), { kind: "surface" })], [theirs], SIZE);
    expect(check!.trimmed).toBeNull();
  });

  it("refuse a surface over its own poste's surface (D88), filled or traced by hand, and only that", () => {
    const own = { ...theirs, itemId: POSTE };
    const zone = room(200, 100, 400, 300);
    expect(checkTraceOverlaps([adding(zone, { kind: "surface", origin: "drawing" })], [own], SIZE)[0]!.refused).toBe(true);
    expect(checkTraceOverlaps([adding(zone, { kind: "surface", origin: "hand" })], [own], SIZE)[0]!.refused).toBe(true);
    expect(checkTraceOverlaps([adding(zone, { kind: "surface", origin: "drawing" })], [theirs], SIZE)[0]!.refused).toBe(false);
    expect(checkTraceOverlaps([adding(zone, { kind: "surface", origin: "hand" })], [theirs], SIZE)[0]!.refused).toBe(false);
    // Refused by its own poste's surfaces alone: half over another poste's and 4 % over its own is a warning (the
    // zone « Remplir une zone » lets be saved), both named.
    const edge = kept(12, room(392, 100, 600, 300), { kind: "surface", itemId: POSTE });
    const [mixed] = checkTraceOverlaps([adding(zone, { kind: "surface", origin: "drawing" })], [theirs, edge], SIZE);
    expect(mixed!.refused).toBe(false);
    expect(mixed!.with.map((entry) => entry.samePoste)).toEqual([false, true]);
    // A length traced twice for one poste stays a warning.
    const run = kept(11, [at(100, 600), at(700, 600)], { itemId: POSTE });
    expect(checkTraceOverlaps([adding([at(200, 600), at(600, 600)])], [run], SIZE)[0]!.refused).toBe(false);
  });
});
