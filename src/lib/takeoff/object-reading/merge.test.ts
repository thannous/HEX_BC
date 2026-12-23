import { describe, expect, it } from "vitest";

import type { TilePoint, TileReading } from "./answer";
import type { NormalBox, PageSize } from "./grid";
import { mergeTiles, newObjects, OBJECT_MERGE, type FoundObject, type KnownMark } from "./merge";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";

// The objects of a sheet from the answers of its zones. Ways to count wrong:
// - one object on a border counted twice, or two real valves on either side of it counted once;
// - two objects of one zone taken for one; a point merged with two neighbours at once;
// - an object a zone placed just outside its frame lost when its neighbour did not see it;
// - one place under two names counted twice without a question, or a heater under a sink always asked;
// - a distance measured on the paper, or between two parts of a sheet that never touch;
// - an object the person refused coming back at the next reading.

/** A page of 20 by 20 real metres at 1:50, cut in four zones of 10: positions below are in metres. */
const SIDE = 20;
const PAGE: PageSize = { width: SIDE * 1000 / 50 / MM_PER_POINT, height: SIDE * 1000 / 50 / MM_PER_POINT };
const FRAMES: readonly NormalBox[] = [[0, 0, 0.5, 0.5], [0.5, 0, 1, 0.5], [0, 0.5, 0.5, 1], [0.5, 0.5, 1, 1]];
const PX = 100;
type Said = [kind: string, x: number, y: number, confidence?: number];

function zone(tile: number, said: Said[], denominator = 50): TileReading {
  const frame = FRAMES[tile];
  const points = said.map(([kind, x, y, confidence = 0.9], rank): TilePoint =>
    ({ kind, x: (x - frame[0] * SIDE) * PX + PX, y: (y - frame[1] * SIDE) * PX + PX, confidence, rank }));
  return { tile, frame, denominator, framePx: [PX, PX, 11 * PX, 11 * PX], points };
}
const merge = (...zones: TileReading[]) => mergeTiles(zones, PAGE);
const seen = ({ objects }: { objects: FoundObject[] }) => objects.map(({ kind, point, doubt, tile }) =>
  [kind, Number((point.x * SIDE).toFixed(2)), Number((point.y * SIDE).toFixed(2)), doubt, tile]);

describe("one object seen by two zones", () => {
  it("counts once under 12 cm and keeps the surer point", () => {
    const merged = merge(zone(0, [["wc", 9.95, 4, 0.7]]), zone(1, [["wc", 10.05, 4, 0.9]]));
    expect(seen(merged)).toEqual([["wc", 10.05, 4, null, 1]]);
    expect(merged.dropped).toEqual({ outside: 0, duplicates: 1 });
  });

  it("asks between 12 and 25 cm, on the less sure one, and says nothing beyond", () => {
    expect(seen(merge(zone(0, [["vanne", 9.91, 4, 0.7]]), zone(1, [["vanne", 10.1, 4]])))).toEqual([
      ["vanne", 9.91, 4, "same_object", 0], ["vanne", 10.1, 4, null, 1]]);
    expect(seen(merge(zone(0, [["vanne", 9.86, 4, 0.7]]), zone(1, [["vanne", 10.13, 4]]))).map((object) => object[3])).toEqual([null, null]);
  });

  it("counts once on the corner of four zones", () => {
    const merged = merge(zone(0, [["wc", 9.97, 9.97]]), zone(1, [["wc", 10.02, 9.98]]), zone(2, [["wc", 9.98, 10.02, 0.95]]), zone(3, [["wc", 10.02, 10.02]]));
    expect(seen(merged)).toEqual([["wc", 9.98, 10.02, null, 2]]);
    expect(merged.dropped.duplicates).toBe(3);
  });

  it("never merges two points of one zone, nor one point with two", () => {
    // A hot and a cold valve 10 cm apart, and what the next zone saw of them.
    expect(seen(merge(zone(0, [["vanne", 9.96, 4], ["vanne", 9.96, 4.1]])))).toHaveLength(2);
    const merged = merge(zone(0, [["vanne", 9.96, 4], ["vanne", 9.96, 4.1]]), zone(1, [["vanne", 10, 4.01], ["vanne", 10, 4.11]]));
    expect(merged.objects).toHaveLength(2);
    expect(merged.dropped.duplicates).toBe(2);
  });

  it("does not compare two kinds, nor two scales of a sheet", () => {
    expect(merge(zone(0, [["wc", 9.9, 4]]), zone(1, [["lavabo", 10.05, 4]])).objects).toHaveLength(2);
    expect(seen(merge(zone(0, [["wc", 9.97, 4]]), zone(1, [["wc", 10.03, 4]], 20))).map((object) => object[3])).toEqual([null, null]);
  });
});

describe("a point outside its frame", () => {
  it("is left to the next zone, or asked when that zone did not see it", () => {
    const both = merge(zone(0, [["wc", 10.05, 4]]), zone(1, [["wc", 10.02, 4]]));
    expect(seen(both)).toEqual([["wc", 10.02, 4, null, 1]]);
    expect(both.dropped).toEqual({ outside: 0, duplicates: 1 });
    expect(seen(merge(zone(0, [["wc", 10.05, 4]]), zone(1, [])))).toEqual([["wc", 10.05, 4, "outside_frame", 0]]);
  });

  it("is dropped further than 10 cm out, and kept once when each zone places it at the other's", () => {
    const far = merge(zone(0, [["wc", 10.15, 4]]), zone(1, []));
    expect([far.objects, far.dropped]).toEqual([[], { outside: 1, duplicates: 0 }]);
    const crossed = merge(zone(0, [["wc", 10.03, 4, 0.8]]), zone(1, [["wc", 9.97, 4]]));
    expect(seen(crossed)).toEqual([["wc", 9.97, 4, "outside_frame", 1]]);
  });

  it("does not hide another object of the zone that gave it", () => {
    expect(merge(zone(0, [["vanne", 9.98, 4], ["vanne", 10.05, 4]]), zone(1, [])).objects).toHaveLength(2);
  });

  it("stands for one object of the next zone: of two that it saw, one is asked when that zone gave a single point", () => {
    // A hot and a cold valve 12 cm apart, both placed 2 cm out; the next zone gives the hot one only.
    const pair = merge(zone(0, [["vanne", 10.02, 4], ["vanne", 10.02, 4.12]]), zone(1, [["vanne", 10.02, 4.01, 0.6]]));
    expect(seen(pair)).toEqual([["vanne", 10.02, 4.12, "outside_frame", 0], ["vanne", 10.02, 4.01, null, 1]]);
    expect(pair.dropped).toEqual({ outside: 0, duplicates: 1 });
    // One inside, one just out, and a single point on the other side: it is the nearest one's double, not both's.
    expect(seen(merge(zone(0, [["vanne", 9.95, 4], ["vanne", 10.05, 4]]), zone(1, [["vanne", 10.02, 4]])))).toEqual([["vanne", 9.95, 4, null, 0], ["vanne", 10.02, 4, null, 1]]);
  });
});

describe("what is asked", () => {
  it("asks an object under the confidence, at the level given", () => {
    const reading = zone(0, [["wc", 2, 2, 0.49], ["wc", 4, 2, 0.5]]);
    expect(seen(merge(reading)).map((object) => object[3])).toEqual(["confidence", null]);
    expect(mergeTiles([reading], PAGE, 0.3).objects.map(({ doubt }) => doubt)).toEqual([null, null]);
  });

  it("asks an object its zone placed and did not count, however sure", () => {
    const reading = zone(0, [["wc", 2, 2]]);
    expect(seen(merge({ ...reading, points: reading.points.map((point) => ({ ...point, uncounted: true })) }))).toEqual([["wc", 2, 2, "confidence", 0]]);
  });

  it("asks the less sure of two names for one place, except kinds drawn one on the other", () => {
    expect(seen(merge(zone(0, [["wc", 2, 2, 0.8], ["lavabo", 2.05, 2]])))).toEqual([["wc", 2, 2, "other_kind", 0], ["lavabo", 2.05, 2, null, 0]]);
    expect(seen(merge(zone(0, [["evier", 2, 2], ["chauffe-eau", 2.05, 2, 0.8]]))).map((object) => object[3])).toEqual([null, null]);
    // A small stop valve stands on the urinal it feeds; a real valve there is another name for it, and asked.
    expect(seen(merge(zone(0, [["urinoir", 2, 2, 0.8], ["petit-robinet-arret", 2.02, 2]]))).map((object) => object[3])).toEqual([null, null]);
    expect(seen(merge(zone(0, [["vanne", 2, 2, 0.8], ["petit-robinet-arret", 2.02, 2]]))).map((object) => object[3])).toEqual(["other_kind", null]);
    expect(seen(merge(zone(0, [["wc", 2, 2, 0.8], ["lavabo", 2.12, 2]]))).map((object) => object[3])).toEqual([null, null]);
  });
});

it("gives the same objects whatever the order the zones answered in", () => {
  const zones = [zone(0, [["wc", 9.97, 9.97, 0.6], ["vanne", 9.9, 3]]), zone(1, [["wc", 10.02, 9.98], ["vanne", 10.09, 3, 0.8]]), zone(3, [["wc", 10.02, 10.02, 0.7]])];
  expect(merge(...zones.toReversed())).toEqual(merge(...zones));
  // One object near a corner, badly placed by three zones: compared as the answers came, they made one object or two.
  const [a, b, c] = [zone(0, [["wc", 9.93, 9.94, 0.59]]), zone(1, [["wc", 10.06, 9.98, 0.52]]), zone(3, [["wc", 10.01, 10.05, 0.7]])];
  for (const order of [[a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]]) expect(merge(...order)).toEqual(merge(a, b, c));
});

it("still asks an object that may be another's double once a third zone gave it again, surer", () => {
  const [near, other, again] = [zone(0, [["wc", 9.9, 9.95, 0.6]]), zone(1, [["wc", 10.05, 9.95, 0.8]]), zone(2, [["wc", 9.9, 10.03, 0.7]])];
  expect(seen(merge(near, other, again)).map((object) => object[3])).toEqual([null, "same_object"]);
});

describe("against the marks an item already has", () => {
  const { objects } = merge(zone(0, [["wc", 2, 2], ["wc", 2.4, 2], ["wc", 6, 2]]));
  const finds = objects.map((object) => ({ ...object, denominator: 50 }));
  const at = (x: number, y: number) => ({ x: x / SIDE, y: y / SIDE });
  const mark = (x: number, y: number, kind?: string) => ({ kinds: kind ? [kind] : null, places: [at(x, y)] });
  const left = (...marks: KnownMark[]) => newObjects(finds, marks, PAGE).map(({ point }) => Number((point.x * SIDE).toFixed(1)));

  it("does not propose again what is within 30 cm of one of them, unless it stands for another kind", () => {
    expect(left(mark(2.1, 2.1))).toEqual([2.4, 6]);
    expect(left(mark(2.1, 2.1, "wc"))).toEqual([2.4, 6]);
    expect(left(mark(2, 2, "lavabo"))).toEqual([2, 2.4, 6]);
    expect(left(mark(6 + OBJECT_MERGE.knownMarkM + 0.01, 2))).toEqual([2, 2.4, 6]);
  });

  it("lets one mark stand for one find only, and gives each find a mark when there is a way", () => {
    expect(left(mark(2.2, 2))).toHaveLength(2);
    // The first find's nearest mark is the only one in reach of the second.
    expect(left(mark(2.15, 2), mark(1.75, 2))).toEqual([6]);
    // The one left out is not the find the mark comes from.
    expect(left(mark(2.4, 2))).toEqual([2, 6]);
  });

  it("knows a mark that was moved where it was read, and measures at the scale of the find's zone", () => {
    expect(left({ kinds: null, places: [at(9, 9), at(6, 2)] })).toEqual([2, 2.4]);
    const detail = finds.map((find) => ({ ...find, denominator: 5 }));
    // Two metres apart at 1:50 are 20 cm apart in a detail at 1:5.
    expect(newObjects(detail, [mark(8, 2)], PAGE)).toHaveLength(2);
    // So does one that would come from another item.
    expect(newObjects([{ ...finds[0], places: [at(9, 9), at(6.1, 2)] }], [mark(6, 2)], PAGE)).toEqual([]);
  });
});
