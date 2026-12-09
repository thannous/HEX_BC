import { describe, expect, it } from "vitest";

import {
  bandOutlineProblem,
  clipByConvexOutline,
  isConvexOutline,
  pointInOutline,
  polylineInside,
  polylinePiecesInside,
  rectangleOutline,
  SURFACE_BANDS_EXACT_LIMIT,
  surfaceInside,
} from "./geometry";

// A fictional A1-like sheet, wider than tall: lengths in page points must follow each axis's own size.
const SIZE = { width: 2000, height: 1000 };
const BAND = rectangleOutline({ x: 0.4, y: 0 }, { x: 0.6, y: 1 });

describe("rectangleOutline", () => {
  it("orders the corners from the top-left, whatever the corners given", () => {
    expect(rectangleOutline({ x: 0.6, y: 0.8 }, { x: 0.2, y: 0.1 })).toEqual([
      { x: 0.2, y: 0.1 }, { x: 0.6, y: 0.1 }, { x: 0.6, y: 0.8 }, { x: 0.2, y: 0.8 },
    ]);
  });
});

describe("bandOutlineProblem", () => {
  it("refuses a band without area or whose outline crosses itself", () => {
    expect(bandOutlineProblem(rectangleOutline({ x: 0.1, y: 0.1 }, { x: 0.1005, y: 0.1005 }), SIZE)).toMatch(/pas de surface/);
    expect(bandOutlineProblem([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 0 }, { x: 0, y: 1 }], SIZE)).toMatch(/se croise/);
    expect(bandOutlineProblem(BAND, SIZE)).toBeNull();
  });
});

describe("polylineInside", () => {
  it("cuts a run where it crosses the band and measures each part in page points", () => {
    // From x = 0.2 to x = 0.8 at mid-height: 1,200 points long, 400 of them between x = 0.4 and x = 0.6.
    const measured = polylineInside([{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }], [BAND], SIZE);
    expect(measured.total).toBeCloseTo(1200);
    expect(measured.inside).toBeCloseTo(400);
  });

  it("follows a polyline that leaves the band and comes back", () => {
    const points = [{ x: 0.45, y: 0.1 }, { x: 0.45, y: 0.3 }, { x: 0.7, y: 0.3 }, { x: 0.7, y: 0.5 }, { x: 0.5, y: 0.5 }];
    const measured = polylineInside(points, [BAND], SIZE);
    // Inside: the vertical 200 pt, 300 of the 500 pt across (to x = 0.6), and 200 of the 400 pt coming back.
    expect(measured.inside).toBeCloseTo(200 + 300 + 200);
    expect(measured.total).toBeCloseTo(200 + 500 + 200 + 400);
  });

  it("never counts twice the part inside two overlapping bands", () => {
    const other = rectangleOutline({ x: 0.5, y: 0 }, { x: 0.7, y: 1 });
    const measured = polylineInside([{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }], [BAND, other], SIZE);
    expect(measured.inside).toBeCloseTo(600);
  });

  it("gives nothing inside for a run away from the band", () => {
    expect(polylineInside([{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.9 }], [BAND], SIZE).inside).toBe(0);
  });

  it("returns the pieces inside, to draw them as excluded", () => {
    const pieces = polylinePiecesInside([{ x: 0.2, y: 0.5 }, { x: 0.5, y: 0.5 }, { x: 0.5, y: 0.9 }, { x: 0.8, y: 0.9 }], [BAND]);
    expect(pieces).toHaveLength(1);
    expect(pieces[0]![0]!.x).toBeCloseTo(0.4);
    expect(pieces[0]!.at(-1)!.x).toBeCloseTo(0.6);
  });
});

describe("surfaces", () => {
  it("tells convex outlines from those with a re-entrant corner", () => {
    expect(isConvexOutline(BAND)).toBe(true);
    expect(isConvexOutline([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0.5, y: 0.4 }, { x: 0, y: 1 }])).toBe(false);
  });

  it("clips a concave room by a rectangular band and measures the common area", () => {
    // An L-shaped room: 0.2–0.6 wide on top, 0.2–0.3 below.
    const room = [{ x: 0.2, y: 0.2 }, { x: 0.6, y: 0.2 }, { x: 0.6, y: 0.4 }, { x: 0.3, y: 0.4 }, { x: 0.3, y: 0.8 }, { x: 0.2, y: 0.8 }];
    expect(clipByConvexOutline(room, BAND).length).toBeGreaterThanOrEqual(3);
    const measured = surfaceInside(room, [BAND], SIZE);
    // Only the top arm reaches the band: 0.2 × 0.2 of the page = 400 × 200 points.
    expect(measured.inside).toBeCloseTo(400 * 200);
    expect(measured.exact).toBe(true);
    expect(measured.meets).toBe(true);
  });

  it("measures the union of overlapping bands over a surface, their common part once", () => {
    // A concave room and three bands: two that overlap over its top arm, one apart that overlaps neither.
    const room = [{ x: 0.2, y: 0.2 }, { x: 0.6, y: 0.2 }, { x: 0.6, y: 0.4 }, { x: 0.3, y: 0.4 }, { x: 0.3, y: 0.8 }, { x: 0.2, y: 0.8 }];
    const left = rectangleOutline({ x: 0.4, y: 0 }, { x: 0.5, y: 1 });
    const right = rectangleOutline({ x: 0.45, y: 0 }, { x: 0.55, y: 1 });
    const low = rectangleOutline({ x: 0, y: 0.7 }, { x: 1, y: 0.9 });
    // Top arm, 0.4 to 0.55 across 0.2 tall: 300 × 200 points; lower arm, 0.2 to 0.3 across 0.7 to 0.8: 200 × 100 points.
    expect(surfaceInside(room, [left, right, low], SIZE)).toMatchObject({ exact: true, meets: true });
    expect(surfaceInside(room, [left, right, low], SIZE).inside).toBeCloseTo(300 * 200 + 200 * 100);
    // The same band twice is still one band.
    expect(surfaceInside(room, [left, left], SIZE).inside).toBeCloseTo(200 * 200);
  });

  it("is not exact over more bands than it unites", () => {
    const room = rectangleOutline({ x: 0, y: 0 }, { x: 1, y: 1 });
    const many = Array.from({ length: SURFACE_BANDS_EXACT_LIMIT + 1 }, (_, index) =>
      rectangleOutline({ x: index * 0.05, y: 0 }, { x: index * 0.05 + 0.1, y: 1 }));
    expect(surfaceInside(room, many, SIZE)).toMatchObject({ exact: false, meets: true });
  });

  it("only says that a surface meets a band whose outline has a re-entrant corner", () => {
    const concave = [{ x: 0.4, y: 0 }, { x: 0.6, y: 0 }, { x: 0.6, y: 1 }, { x: 0.5, y: 0.5 }, { x: 0.4, y: 1 }];
    const room = rectangleOutline({ x: 0.45, y: 0.1 }, { x: 0.55, y: 0.2 });
    expect(surfaceInside(room, [concave], SIZE)).toMatchObject({ exact: false, meets: true });
  });

  it("knows a point inside", () => {
    expect(pointInOutline({ x: 0.5, y: 0.5 }, BAND)).toBe(true);
    expect(pointInOutline({ x: 0.3, y: 0.5 }, BAND)).toBe(false);
  });
});
