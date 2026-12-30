import { describe, expect, it } from "vitest";

import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { counted, m, page, type Stroke } from "./check.test-utils";
import { numberDrawing, type CountedLine } from "./pieces";
import { DRAWING_CHECK } from "./reader";

// The numbers of a counted drawing, on invented lines. Ways to ask a question nobody can answer, or about the wrong strokes:
// - one pipe cut in ten numbers at its elbows, its tees or its dashes; two networks, or two pipes far apart, under one number;
// - the two edges of a pipe under two numbers, neither of which says it is counted twice;
// - other numbers for the same drawing because its lines came in another order;
// - a detail at its own scale lit somewhere else on the sheet;
// - a duct, an insulation or a line with a size asked about, or a crumb nobody could recognise;
// - a measured pipe said counted twice because a card proposes the same one, or two numbers each said to repeat the other.

const numbers = (lines: CountedLine[], zones?: number[]) => numberDrawing(page(zones), lines).pieces;
/** What each number holds: its line, and its strokes by their place in it. */
const held = (lines: CountedLine[], zones?: number[]) => numbers(lines, zones).map(({ n, strokes }) => [n, [...new Set(strokes.map(({ line }) => line.id))].sort().join(" "), strokes.map(({ index }) => index).sort()]);

describe("one number", () => {
  it.each<[string, Stroke[]]>([
    ["an elbow", [[100, 100, 200, 100], [200.8, 100.6, 200, 180]]], ["a tee", [[100, 100, 200, 100], [200, 100, 300, 100], [200, 100, 200, 160]]],
    ["dashes", [[100, 100, 130, 100], [138, 100.4, 170, 100.4], [178, 100, 210, 100]]], ["the two edges of a pipe", [[100, 100, 300, 100], [104, 105, 296, 105]]],
    ["two dashed edges", [[100, 100, 150, 100], [158, 100, 210, 100], [100, 103, 150, 103], [158, 103, 210, 103]]],
    ["an oblique pipe and its axis", [[100, 100, 200, 200], [103, 100, 203, 200]]],
  ])("holds %s", (_, strokes) => {
    expect(held([counted("a", "EF", strokes)])).toEqual([[1, "a", strokes.map((_stroke, index) => index)]]);
  });

  it.each<[string, Stroke[]]>([
    ["two parallel pipes", [[100, 100, 300, 100], [100, 110, 290, 110]]], ["two pipes in line, far apart", [[100, 100, 200, 100], [215, 100, 300, 100]]],
    ["a stroke that turns across a gap", [[100, 100, 200, 100], [206, 100, 206, 180]]], ["two pipes that cross", [[100, 100, 200, 100], [150, 60, 150, 140]]],
    ["a pipe that begins beside the end of another", [[100, 100, 200, 100], [190, 104, 280, 104]]],
  ])("does not hold %s", (_, strokes) => {
    expect(held([counted("a", "EF", strokes)])).toHaveLength(2);
  });

  it("follows a pipe from one line of the takeoff to the next, and never into another network, a size or a proposal", () => {
    const next = (network: NetworkCode, geometry?: Partial<CountedLine["geometry"]>) => held([counted("a", "HW", [[100, 100, 200, 100]]), counted("b", network, [[200, 100, 290, 100]], geometry)]);
    expect(next("HW", { sub_network: "HW-Nord" })).toEqual([[1, "a b", [0, 0]]]);
    expect(next("ECS")).toEqual([[1, "a", [0]], [2, "b", [0]]]);
    expect(next("HW", { proposed: true })).toEqual([[1, "a", [0]], [2, "b", [0]]]);
    expect(next("HW", { dn: 20 })).toEqual([[1, "a", [0]]]);
    // Nor through a stretch that has a size, whichever comes first.
    const sized = counted("s", "HW", [[200, 100, 290, 100]], { dn: 20 });
    expect(held([counted("a", "HW", [[100, 100, 200, 100], [290, 100, 360, 100]]), sized])).toEqual([[1, "a", [0]], [2, "a", [1]]]);
    expect(held([counted("a", "HW", [[200, 190, 200, 100], [290, 180, 290, 100]]), sized])).toEqual([[1, "a", [0]], [2, "a", [1]]]);
  });
});

it("numbers the longest first, and the same way whatever the order of the lines and of their strokes", () => {
  const strokes: Stroke[] = [[100, 400, 160, 400], [100, 100, 200, 100], [200, 100, 200, 190], [500, 100, 560, 100]], other: Stroke[] = [[100, 200, 160, 200], [100, 300, 420, 300]];
  const places = (lines: CountedLine[]): Array<[number, string, number[][]]> => numbers(lines).map(({ n, network, strokes: own }) => [n, network, own.map(({ segment }) => [Math.round(segment.x0), Math.round(segment.y0)])]);
  const told = places([counted("a", "EF", strokes), counted("b", "ECS", other)]);
  expect(told.map(([n, network, [first]]) => [n, network, first])).toEqual([[1, "ECS", [100, 300]], [2, "EF", [100, 100]], [3, "ECS", [100, 200]], [4, "EF", [100, 400]], [5, "EF", [500, 100]]]);
  expect(places([counted("z", "ECS", [...other].reverse()), counted("y", "EF", [...strokes].reverse())])).toEqual(told);
  // The same stroke in two lines: which is first is told by the lines, not by their place in the list.
  const twice = [counted("a", "EF", [[100, 100, 200, 100]]), counted("b", "HW", [[100, 100, 200, 100]])];
  expect(places([...twice].reverse())).toEqual(places(twice));
});

it("asks only about pipes without a size, long enough to be recognised, and still knows the others", () => {
  const long: Stroke[] = [[100, 100, 300, 100]], short: Stroke[] = [[100, 500, 109, 500]];
  const lines = [counted("sized", "EF", [[100, 200, 300, 200]], { dn: 20 }), counted("duct", "AN", long), counted("insulation", "EF", long, { kind: "insulation" }), counted("room", null, [], { kind: "surface" }),
    counted("asked", "EF", [...long, ...short])];
  expect(held(lines)).toEqual([[1, "asked", [0]]]);
  expect(numberDrawing(page(), lines).strokes.map(({ line, index }) => [line.id, index]).sort()).toEqual([["asked", 0], ["asked", 1], ["sized", 0]]);
});

it("stops at the most numbers a sheet may have, the shortest left out", () => {
  const strokes = Array.from({ length: DRAWING_CHECK.maxPieces + 2 }, (_, at): Stroke => [20 + 90 * (at % 12), 20 + 20 * Math.floor(at / 12), 40 + 90 * (at % 12) + 0.1 * at, 20 + 20 * Math.floor(at / 12)]);
  const all = numbers([counted("a", "EF", strokes)]);
  expect(all).toHaveLength(DRAWING_CHECK.maxPieces);
  expect(all.flatMap(({ strokes: own }) => own.map(({ index }) => index))).not.toEqual(expect.arrayContaining([0]));
});

it("puts back on the sheet a detail drawn at its own scale", () => {
  const [first, second] = numbers([counted("plan", "EF", [[100, 100, 300, 100]], { scale_zone: 0 }, 100), counted("detail", "EF", [[600, 500, 700, 500]], { scale_zone: 1 }, 20)], [100, 20]);
  expect(first).toMatchObject({ metres: m(200, 100), strokes: [{ line: { id: "plan" }, segment: { x0: expect.closeTo(100, 1), y0: expect.closeTo(100, 1), x1: expect.closeTo(300, 1) } }] });
  expect(second).toMatchObject({ metres: m(100, 20), strokes: [{ line: { id: "detail" }, segment: { x0: expect.closeTo(600, 1), y0: expect.closeTo(500, 1), x1: expect.closeTo(700, 1) } }] });
  // Without a scale there is no place on the sheet.
  expect(numbers([counted("lost", "EF", [[100, 100, 300, 100]], { scale_zone: 4 })], [100, 20])).toEqual([]);
});

describe("what is counted again", () => {
  const repeated = (...lines: CountedLine[]) => numbers(lines).map(({ strokes: [{ line }], repeated_m }) => [line.id, repeated_m]);
  it("is the shorter of two strokes side by side, once however many run beside it", () => {
    expect(repeated(counted("a", "EF", [[100, 100, 300, 100], [100, 102, 290, 102], [100, 103.5, 280, 103.5]]))).toEqual([["a", m(190 + 180)]]);
    expect(repeated(counted("a", "EF", [[100, 100, 300, 100]]))).toEqual([["a", 0]]);
  });

  it("is what a line with a size counts already, or one of the same water, and nothing beside another network nor as far as a return", () => {
    const longer: Stroke[] = [[100, 100, 300, 100]], beside: Stroke[] = [[150, 103, 250, 103]];
    expect(repeated(counted("sized", "HW", beside, { dn: 20 }), counted("a", "HW-S", longer))).toEqual([["a", m(100)]]);
    expect(repeated(counted("a", "EF", longer), counted("b", "ECS", beside))).toEqual([["a", 0], ["b", 0]]);
    expect(repeated(counted("a", "HW-S", longer), counted("b", "HW-R", beside))).toEqual([["a", 0], ["b", 0]]);
    expect(repeated(counted("a", "EF", longer), counted("b", "EF", [[150, 105, 250, 105]]))).toEqual([["a", 0]]);
  });

  it("is told apart when it stands in the same number", () => {
    const within = (...lines: CountedLine[]) => numbers(lines).map(({ strokes: [{ line }], repeated_m, within_m }) => [line.id, repeated_m, within_m]);
    const back = counted("retour", "HW", [[156, 103, 256, 103]]);
    expect(within(counted("a", "HW", [[100, 100, 300, 100], [100, 102, 290, 102]]))).toEqual([["a", m(190), m(190)]]);
    expect(within(counted("aller", "HW", [[100, 100, 300, 100]], { dn: 20 }), back)).toEqual([["retour", m(100), 0]]);
    // Beside the two halves of its flow, in the number of neither.
    expect(within(counted("aller", "HW", [[40, 100, 200, 100], [212, 100, 372, 100]]), back)).toEqual([["aller", 0, 0], ["aller", 0, 0], ["retour", m(88), 0]]);
  });

  it("is what a card proposes beside a measured pipe, however long, never the measured pipe", () => {
    const proposed = counted("proposed", "EF", [[80, 102, 320, 102]], { proposed: true }), whole: Stroke[] = [[100, 100, 300, 100]];
    expect(repeated(counted("a", "EF", whole), proposed)).toEqual([["proposed", m(200)], ["a", 0]]);
    expect(repeated(counted("a", "EF", whole), counted("proposed", "EF", [[80, 102, 320, 102]], { proposed: true, dn: 20 }))).toEqual([["a", 0]]);
    expect(repeated(counted("sized", "EF", whole, { dn: 20 }), proposed)).toEqual([["proposed", m(200)]]);
  });

  it("is in neither of two numbers that name the network more or less closely: an answer could take both away", () => {
    expect(repeated(counted("a", "EUV", [[100, 100, 300, 100]]), counted("b", "EU", [[120, 103, 280, 103]]))).toEqual([["a", 0], ["b", 0]]);
    expect(repeated(counted("sized", "EUV", [[100, 100, 300, 100]], { dn: 100 }), counted("b", "EU", [[120, 103, 280, 103]]))).toEqual([["b", m(160)]]);
  });
});
