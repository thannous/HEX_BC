import { expect, it } from "vitest";
import { MM_PER_POINT } from "./vectors/geometry";
import { assembleSheets, assemblyLength } from "./sheet-assembly";

it("joins three calibrated sheets and measures one network across both seams", () => {
  const page = { width: 200, height: 100, denominator: 100 },
    points = (x: number) => [
      { x, y: 5 },
      { x, y: 50 },
      { x: x + 10, y: 30 },
    ];
  const join = { before: points(150), after: points(0) };
  const drawing = assembleSheets([page, page, page], [join, join], 100, 0.02);
  expect(() => assembleSheets([page, { ...page, denominator: null }], [join], 50, 0.02)).toThrow(
    "première feuille",
  );
  expect(drawing.width).toBe(500);
  expect(drawing.residuals).toEqual([0, 0]);
  expect(
    assemblyLength(
      [
        { x: 0, y: 50 },
        { x: 200, y: 50 },
        { x: 400, y: 50 },
      ],
      100,
    ),
  ).toBeCloseTo(40 * MM_PER_POINT, 8);
  expect(() =>
    assembleSheets(
      [page, page],
      [{ before: [...points(150).slice(0, 2), { x: 190, y: 30 }], after: points(0) }],
      100,
      0.02,
    ),
  ).toThrow("Écart");
});
