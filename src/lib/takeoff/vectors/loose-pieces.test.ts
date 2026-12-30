import { describe, expect, it } from "vitest";

import { loosePieces } from "@/lib/takeoff/vectors/loose-pieces";
import type { NetworkRun } from "@/lib/takeoff/vectors/measure";

// The small drawings a network's pen leaves away from its pipes (loose-pieces.ts), on an invented sheet, in points. Ways it
// could fail, written before the change:
// - a letter or an arrow alone is counted as pipe;
// - the end of a pipe past a valve or its name, a stub on its pipe or a short pipe with a size is held;
// - the branches of the flats of a storey, alike and joined to nothing, are held, whatever the scale of the sheet;
// - a short piece on the pipe of a sibling network, or on one that is there already, is held as if it touched nothing;
// - the short ends that make a good part of a network are held, on a sheet that draws little else, or the pen a member has just named;
// - a piece is joined to the pipe of another network it touches.

type Line = readonly [number, number, number, number];
const run = ([x0, y0, x1, y1]: Line, more: Partial<NetworkRun> = {}): NetworkRun => ({
  network: "EF", candidates: [], segment: { x0, y0, x1, y1 }, length_pt: Math.hypot(x1 - x0, y1 - y0), width_pt: 0,
  dn: null, notation: null, material: null, insulated: false, label: null, attached: null, ...more,
});
/** The same branch, a length then a drop, in each of twelve rooms, `metres` long in all. */
const rooms = (metres: number, denominator: number, more?: Partial<NetworkRun>) => Array.from({ length: 12 }, (_, k): NetworkRun[] => {
  const long = (metres * 1000 * 72) / 25.4 / denominator, x = 100 + 90 * (k % 6), y = 300 + 200 * Math.floor(k / 6);
  return [run([x, y, x + 0.7 * long, y], more), run([x + 0.7 * long, y, x + 0.7 * long, y + 0.3 * long], more)];
}).flat();
const held = (...runs: NetworkRun[]) => [...loosePieces(runs, 1190, null)].sort((left, right) => left - right);
const MAIN = run([100, 100, 800, 100]);

describe("the small pieces of a network's pen", () => {
  it("are to be checked when they touch no pipe and print no size", () => {
    expect(held(MAIN, run([300, 300, 308, 300]), run([308, 300, 304, 304]))).toEqual([1, 2]);
    // The pipe of another network beside them is none of theirs, that of their parent is.
    expect(held(run([100, 100, 800, 100], { network: "EU" }), run([300, 102, 310, 102]), run([100, 500, 800, 500]))).toEqual([1]);
    expect(held(run([100, 100, 800, 100], { network: "EUV" }), run([300, 102, 310, 102], { network: "EU" }))).toEqual([]);
  });

  it("are pipe on their pipe, past a valve or its name on its line, with a size or a name, or longer", () => {
    expect(held(MAIN, run([300, 100, 300, 110]))).toEqual([]);
    expect(held(MAIN, run([800 + 25, 100, 800 + 35, 100]))).toEqual([]);
    expect(held(MAIN, run([300, 300, 310, 300], { dn: 20, notation: "DN", attached: "label" }))).toEqual([]);
    expect(held(MAIN, run([300, 300, 310, 300], { label: "EF" }))).toEqual([]);
    expect(held(MAIN, run([300, 300, 316, 300]))).toEqual([]);
    // Beside the end of the pipe, not on its line.
    expect(held(MAIN, run([825, 108, 835, 108]))).toEqual([1]);
  });

  it("stay in the lengths of their network where they are less than half a metre in all, not worth a line to check", () => {
    // 8 pt are 0.14 m at 1/50.
    const marks = (count: number) => Array.from({ length: count }, (_, k) => run([300, 200 + 60 * k, 308, 200 + 60 * k]));
    expect(loosePieces([MAIN, ...marks(3)], 1190, 50).size).toBe(0);
    expect(loosePieces([MAIN, ...marks(4)], 1190, 50).size).toBe(4);
    expect(loosePieces([MAIN, ...marks(3)], 1190, 100).size).toBe(3);
  });

  it("are pipe where they are longer than a mark on site: the branches of every flat, a new connection to each house", () => {
    const collector = run([100, 100, 3100, 100]);
    for (const [metres, denominator] of [[2.8, 100], [1.4, 50], [1.25, 50], [13, 500], [6, 200]]) {
      expect(loosePieces([collector, ...rooms(metres, denominator)], 1190, denominator).size).toBe(0);
    }
    // 5 mm of a site plan are a connection to the sewer, 12 mm of a storey the branch of a radiator.
    expect(loosePieces([collector, ...rooms(0.6, 50)], 1190, 50).size).toBe(0);
    expect(loosePieces([collector, ...Array.from({ length: 6 }, (_, k) => run([100 + 90 * k, 300, 100 + 90 * k, 313]))], 1190, 500).size).toBe(0);
  });

  it("are pipe on the pipe of a sibling network, and on one that is there already", () => {
    const drains = [120, 220, 320, 420].map((x) => run([x, 102, x, 114], { network: "EU" })), pipe = run([100, 100, 800, 100], { network: "EV" }), collector = run([100, 500, 800, 500], { network: "EU" });
    expect(held(pipe, collector, ...drains)).toEqual([]);
    expect(held(run([100, 300, 800, 300], { network: "EV" }), collector, ...drains)).toHaveLength(4);
    expect([...loosePieces([collector, ...drains], 1190, 100, [pipe.segment])]).toEqual([]);
  });

  it("are pipe where they are more than a tenth of what the sheet draws of their network: a sheet repeats short ends, not marks", () => {
    // The ends of the drains of the WCs, against their shaft: all that a storey draws of that network, or a fifth of it on a sheet with its collector.
    const ends = Array.from({ length: 12 }, (_, k) => run([100 + 80 * k, 300, 112 + 80 * k, 300], { network: "EV" })), collector = (long: number) => run([100, 100, 100 + long, 100], { network: "EV" });
    for (const drawn of [[], [collector(600)], [collector(1200)]]) expect(loosePieces([MAIN, ...drawn, ...ends], 1190, 100).size).toBe(0);
    expect(loosePieces([MAIN, collector(1400), ...ends], 1190, 100).size).toBe(12);
  });

  it("are no duct's: its length is evidence only", () => {
    expect(held(run([100, 100, 800, 100], { network: "AS" }), run([300, 300, 308, 300], { network: "AS" }))).toEqual([]);
  });
});
