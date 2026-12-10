import { describe, expect, it } from "vitest";
import { fromFrame, onPage, overlayMatrix, registrationMatrix, toFrame, twoMarks } from "./frame";
import { pointsToMetres } from "../vectors/geometry";
import { projectSheetPoint } from "../sheet-assembly";

const id = { a: 1, b: 0, tx: 0, ty: 0 };
const turned = { a: 0, b: 2, tx: 400, ty: -40 },
  size = { width: 200, height: 100 };
const triangle = [
  { x: 0.1, y: 0.2 },
  { x: 0.6, y: 0.2 },
  { x: 0.2, y: 0.7 },
];
describe("cadre du bâtiment", () => {
  it("projette le bord d’une feuille tournée et rectangulaire à deux zooms et retrouve le point initial", () => {
    const pt = { x: 0.99, y: 0.1 },
      world = toFrame(pt, size, turned);
    expect(fromFrame(world, size, turned)).toEqual(pt);
    expect(projectSheetPoint(overlayMatrix(id, turned, 3, 2), { x: 396, y: 20 })).toEqual({
      x: world.x * 3,
      y: world.y * 3,
    });
    expect(onPage(fromFrame({ x: 1e4, y: -60 }, size, turned))).toBe(false);
  });
  it("convertit une translation métrique signée entre deux échelles", () => {
    for (const sign of [-1, 1]) {
      const k = pointsToMetres(1, 50);
      expect(registrationMatrix(id, 100, 50, sign * 10 * k, -sign * 20 * k)).toEqual([
        2,
        0,
        0,
        2,
        sign * 10,
        -sign * 20,
      ]);
    }
  });
  it("compose la même translation que le writer sur un appui déjà calé", () => {
    const support = { a: 2, b: 0, tx: 85.03937007874, ty: -56.69291338583 };
    const matrix = registrationMatrix(support, 50, 100, -0.75, 2);
    expect(matrix[0]).toBe(1);
    expect(matrix[4]).toBeCloseTo(42.51969, 5);
    expect(matrix[5]).toBeCloseTo(56.69291, 5);
  });
  it("utilise les dimensions propres des feuilles et le point C indépendant", () => {
    const s = triangle.map((p, i) => ({ ...p, y: p.y + (i === 2 ? 0.02 : 0) }));
    const result = twoMarks(triangle, size, s, { width: 400, height: 200 }, turned, 82, 50)!;
    expect(result.matrix).toEqual([0, 4, -4, 0, 400, -40]);
    expect(result.residual).toBeCloseTo(4);
    expect(result.centimetres).toBeCloseTo(pointsToMetres(4, 50) * 100);
    expect(result.implied).toBe(100);
    expect(result.scaleWarning).toBe(true);
    for (const other of [
      [triangle[0], triangle[0], triangle[2]],
      [triangle[0], triangle[1], triangle[0]],
      triangle.map((p) => ({ ...p, y: 1 - p.y })),
    ])
      expect(twoMarks(triangle, size, other, size, id, null, null)).toBeNull();
  });
});

it("reproduit le calage SQL et son contrôle indépendant", () => {
  const result = twoMarks(
    triangle,
    size,
    [
      { x: 0.2, y: 0.1 },
      { x: 0.7, y: 0.1 },
      { x: 0.3, y: 0.62 },
    ],
    size,
    id,
    null,
    null,
  )!;
  [1, 0, 0, 1, 20, -10].forEach((value, i) => expect(result.matrix[i]).toBeCloseTo(value));
  expect(result.residual).toBeCloseTo(2);
  expect(result.centimetres).toBeNull();
});
