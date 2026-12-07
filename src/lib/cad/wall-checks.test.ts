import { expect, it } from "vitest";
import { checkHatchedWalls, netWallLength, wallType } from "./wall-checks";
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
