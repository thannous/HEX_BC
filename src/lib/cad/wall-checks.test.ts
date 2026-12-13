import { expect, it, vi } from "vitest";
import { checkHatchedWalls, netWallLength, wallType } from "./wall-checks";
import * as geometry from "../takeoff/vectors/geometry";
import type { XY } from "../takeoff/measurement-shapes";
const rectangle = (a: number, b: number): XY[] => [
  [a, 0],
  [b, 0],
  [b, 0.2],
  [a, 0.2],
];
it("deducts the union of a counter and a cold room panel, preserves voids and detects a second wall", () => {
  expect(wallType("Panneau chambre froide")).toBe("panneau de chambre froide");
  expect(
    netWallLength(
      [
        [0, 0.1],
        [10, 0.1],
      ],
      [[rectangle(1, 6), rectangle(2, 3)], [rectangle(4, 8)]],
    ),
  ).toEqual({ gross: 10, deduction: 6, net: 4 });
  const wall = {
    id: 1,
    key: "w",
    swatch: false,
    label: "Cloisons",
    guess: wallType("Cloison"),
    rings: [rectangle(0, 10)],
  };
  const rows = checkHatchedWalls(
    [
      wall,
      { ...wall, id: 2, rings: [rectangle(4, 12)] },
      { ...wall, id: 3, key: "c", guess: wallType("comptoir"), rings: [rectangle(1, 3)] },
    ],
    {},
  );
  expect(rows[0].measurement?.net).toBeCloseTo(8);
  expect(rows[1].measurement?.net).toBeCloseTo(2);
});

function hatch(id: number, label: string, ...rings: XY[][]) {
  return { id, key: label, swatch: false, label, guess: wallType(label), rings };
}

it("does not walk every distant exclusion or previous wall for each new axis", () => {
  let visits = 0;
  const observed = (x: number) => {
    const ring = rectangle(x, x + 5);
    const first = ring[0];
    Object.defineProperty(ring, 0, { get: () => { visits++; return first; } });
    return ring;
  };
  const walls = Array.from({ length: 120 }, (_, i) => hatch(i, "Mur", observed(i * 20)));
  const counters = walls.map((_, i) => hatch(i + 120, "Comptoir", observed(i * 20 + 10)));
  const overlap = vi.spyOn(geometry, "boxesOverlap");
  try {
    const rows = checkHatchedWalls([...counters, ...walls], {});
    expect(rows.map((row) => row.measurement?.net)).toEqual(walls.map(() => 5));
    // Check both stages without relying on wall-clock time. An exhaustive
    // filter would compare 21,540 boxes even if it never walked their rings.
    expect(visits).toBeLessThan(5 * (walls.length + counters.length));
    expect(overlap.mock.calls.length).toBeLessThan(30 * walls.length);
  } finally {
    overlap.mockRestore();
  }
});

it("stops after the first obstacle fully covers the axis, but checks holes in that obstacle", () => {
  let next = 0;
  function* obstacles(hasVoid: boolean) {
    yield hasVoid ? [rectangle(0, 10), rectangle(2, 4)] : [rectangle(0, 10)];
    next++;
    yield [rectangle(2, 3)];
  }
  const axis: [XY, XY] = [[0, 0.1], [10, 0.1]];
  expect(netWallLength(axis, obstacles(false)).net).toBe(0);
  expect(next).toBe(0);
  expect(netWallLength(axis, obstacles(true)).net).toBeCloseTo(1);
  expect(next).toBe(1);
});

it("keeps all rings, drawing priority and perpendicular walls across strips and class changes", () => {
  const horizontal = hatch(51, "Mur", rectangle(0, 100), rectangle(20, 22));
  const vertical = hatch(5, "Cloison", [[30, -10], [30.2, -10], [30.2, 10], [30, 10]]);
  const next = hatch(1, "Cloison", rectangle(90, 110));
  // Irregular imported loop beyond its outer box still participates in parity.
  const odd = hatch(2, "Autre", rectangle(150, 152), rectangle(15, 18));
  const legend = { ...hatch(7, "Comptoir", rectangle(0, 100)), swatch: true };
  const shapes = [horizontal, vertical, next, odd, legend];
  const rows = checkHatchedWalls(shapes, { Autre: "comptoir" });
  expect(rows.map((row) => row.id)).toEqual([51, 5, 1]);
  expect(rows.map((row) => row.measurement?.net)).toEqual([95, 20, 10]);
  expect(checkHatchedWalls(shapes, {})[0].measurement?.net).toBe(98);
});

it("keeps the original intersection calculation for subnormal edges", () => {
  const wall = hatch(1, "Mur", [[10.1, -0.01], [10.3, -0.01], [10.3, 0.01], [10.1, 0.01]]);
  const counter = hatch(2, "Comptoir", [[10, 0], [9.4, Number.MIN_VALUE], [9.4, 2], [8, 2], [8, -1], [10, -1]]);
  const exact = netWallLength([[10.1, 0], [10.3, 0]], [counter.rings]);
  expect(checkHatchedWalls([wall, counter], {})[0].measurement).toEqual(exact);
});
