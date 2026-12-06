import { preservesPhysicalScale } from "./revision-transfer";
import { expect, it } from "vitest";
import { IDENTITY } from "../cad/geometry";
import type { XY } from "../takeoff/measurement-shapes";
import { changedRegion, projectRevisionShape } from "./revision-transfer";

it("reports an unchanged pipe, sends changed rooms and off-sheet traces to review, honors room openings", () => {
  const raster = { width: 100, height: 100, changes: new Uint8Array(10000), older: IDENTITY };
  raster.changes[5050] = 1;
  const changed = changedRegion(raster);
  const square = (a: number, b: number): XY[] => [
    [a, a],
    [b, a],
    [b, b],
    [a, b],
    [a, a],
  ];
  const classify = (rings: XY[][]) =>
    projectRevisionShape({ lines: [], polygons: [rings] }, raster, raster, raster, IDENTITY, changed);
  expect(classify([square(0.1, 0.9)]).review).toContain("Modification");
  expect(classify([square(0.1, 0.9), square(0.4, 0.6)]).review).toBeNull();
  const pipe = {
    lines: [
      [
        [0.1, 0.1],
        [0.2, 0.1],
      ],
    ] as XY[][],
    polygons: [],
  };
  expect(projectRevisionShape(pipe, raster, raster, raster, IDENTITY, changed).review).toBeNull();
  expect(projectRevisionShape(pipe, raster, raster, raster, [1, 0, 0, 1, 100, 0], changed).review).toContain(
    "hors",
  );
});

it("requires the same physical dimensions after pixel registration", () => {
  const canvas = { width: 800, height: 500 },
    site = { width: 16, height: 10 };
  expect(preservesPhysicalScale(canvas, canvas, site, site, [1, 0, 0, 1, 18, 0])).toBe(true);
  expect(preservesPhysicalScale(canvas, canvas, site, { width: 32, height: 20 }, [1, 0, 0, 1, 0, 0])).toBe(
    false,
  );
  expect(preservesPhysicalScale(canvas, canvas, site, site, [2, 0, 0, 2, 0, 0])).toBe(false);
});
