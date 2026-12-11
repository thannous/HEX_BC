import { describe, expect, it } from "vitest";

import type { PlanTraceShape } from "@/lib/takeoff/plan-traces/contracts";
import {
  areaInSquarePoints, distanceToPlanTrace, fromPagePoint, halfwayAlong, lengthInPoints, outlineCrossesItself, planTraceShapeProblem,
  surfaceCentre, toPagePoint, tracePointToSheet,
} from "@/lib/takeoff/plan-traces/geometry";
import { pdfPointToVisible, type PdfPageRotation } from "@/lib/takeoff/pdf-page-geometry";

// A fictional A3 sheet in landscape, in points (its view box from the origin).
const size = { width: 1190, height: 842 };

describe("one place of the plan, whatever shows it", () => {
  it("measures the same length in points under either rotation", () => {
    const viewBox = [0, 0, 842, 1190] as const;
    const run = [{ x: 100, y: 100 }, { x: 400, y: 100 }, { x: 400, y: 500 }];
    const lengths = ([0, 90] as PdfPageRotation[]).map((rotation) => {
      const pageSize = rotation === 90 ? { width: 1190, height: 842 } : { width: 842, height: 1190 };
      return lengthInPoints(run.map((point) => pdfPointToVisible(point, { viewBox, rotation })), pageSize);
    });
    expect(lengths[0]).toBeCloseTo(700, 9);
    expect(lengths[1]).toBeCloseTo(700, 9);
  });

  it("draws a tracé on the same spot of the sheet at two zooms and two page rotations", () => {
    // A valve drawn at (300, 500) in the PDF's user space of a page whose view box is 842 × 1190, shown upright
    // (/Rotate 90) or as stored (/Rotate 0).
    const viewBox = [0, 0, 842, 1190] as const;
    for (const rotation of [0, 90] as PdfPageRotation[]) {
      const visible = pdfPointToVisible({ x: 300, y: 500 }, { viewBox, rotation });
      const pageSize = rotation === 90 ? { width: 1190, height: 842 } : { width: 842, height: 1190 };
      const onPage = toPagePoint(visible, pageSize);
      for (const zoom of [0.5, 2.75]) {
        const drawn = tracePointToSheet(visible, { width: pageSize.width * zoom, height: pageSize.height * zoom });
        expect(drawn.x / zoom).toBeCloseTo(onPage.x, 9);
        expect(drawn.y / zoom).toBeCloseTo(onPage.y, 9);
      }
    }
  });

  it("goes between normalised and page points", () => {
    expect(toPagePoint({ x: 0.5, y: 0.25 }, size)).toEqual({ x: 595, y: 210.5 });
    expect(fromPagePoint({ x: 595, y: 210.5 }, size)).toEqual({ x: 0.5, y: 0.25 });
  });
});

describe("the geometry of a tracé in page points", () => {
  const rectangle = [{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.1 }, { x: 0.3, y: 0.2 }, { x: 0.1, y: 0.2 }];

  it("measures a polyline and the area of an outline", () => {
    expect(lengthInPoints(rectangle.slice(0, 3), size)).toBeCloseTo(0.2 * 1190 + 0.1 * 842, 9);
    expect(areaInSquarePoints(rectangle, size)).toBeCloseTo(0.2 * 1190 * 0.1 * 842, 6);
  });

  it("puts a surface's value at its centre and a length's halfway along it", () => {
    const centre = surfaceCentre(rectangle);
    expect(centre.x).toBeCloseTo(0.2, 12);
    expect(centre.y).toBeCloseTo(0.15, 12);
    const half = halfwayAlong([{ x: 0, y: 0 }, { x: 100 / 1190, y: 0 }, { x: 100 / 1190, y: 300 / 842 }], size);
    expect(toPagePoint(half.point, size).x).toBeCloseTo(100, 9);
    expect(toPagePoint(half.point, size).y).toBeCloseTo(100, 9);
    expect(half.direction).toEqual({ x: 0, y: 1 });
  });

  it("finds an outline that crosses or touches itself, not one that does not", () => {
    expect(outlineCrossesItself(rectangle)).toBe(false);
    expect(outlineCrossesItself([{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.2 }, { x: 0.3, y: 0.1 }, { x: 0.1, y: 0.2 }])).toBe(true);
    // A figure of eight pinched at one vertex.
    expect(outlineCrossesItself([{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }, { x: 0.3, y: 0.1 }, { x: 0.3, y: 0.3 }, { x: 0.2, y: 0.2 }, { x: 0.1, y: 0.3 }])).toBe(true);
  });

  it("says what is wrong with a shape that means nothing", () => {
    expect(planTraceShapeProblem({ kind: "length", points: [{ x: 0.4, y: 0.4 }, { x: 0.4, y: 0.4 }] })).toBe("Ce tracé ne mesure rien : tracez d’un point à un autre.");
    expect(planTraceShapeProblem({ kind: "surface", points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }, { x: 0.3, y: 0.3 }] }))
      .toBe("Cette surface n’a pas d’aire : tracez un contour fermé autour d’elle.");
    expect(planTraceShapeProblem({ kind: "surface", points: [{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.2 }, { x: 0.3, y: 0.1 }, { x: 0.1, y: 0.2 }] }))
      .toBe("Le contour de cette surface se croise : redessinez-le sans le recouper.");
    expect(planTraceShapeProblem({ kind: "surface", points: rectangle })).toBeNull();
  });
});

describe("the distance from a point to a tracé", () => {
  const room: PlanTraceShape = { kind: "surface", points: [{ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.1 }, { x: 0.5, y: 0.5 }, { x: 0.1, y: 0.5 }] };
  const run: PlanTraceShape = { kind: "length", points: [{ x: 0.2, y: 0.3 }, { x: 0.4, y: 0.3 }] };

  it("measures the distance in page points", () => {
    expect(distanceToPlanTrace(run, toPagePoint({ x: 0.3, y: 0.3 }, size), size)).toBe(0);
    expect(distanceToPlanTrace(run, { x: 0.3 * 1190, y: 0.3 * 842 + 10 }, size)).toBeCloseTo(10, 9);
    expect(distanceToPlanTrace(room, toPagePoint({ x: 0.3, y: 0.3 }, size), size)).toBe(0);
  });
});
