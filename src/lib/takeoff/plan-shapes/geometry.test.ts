import { describe, expect, it } from "vitest";

import {
  PLAN_SHAPE_DEFAULT_SIDE_PT, planShapeBoxAround, planShapeBoxContains, planShapeBoxFromDrag, planShapeContains, planShapeOutline, roundPlanShapeBox,
} from "./geometry";

// A fictional page of 1000 × 500 points: a point across is 0.001 of its width, a point down 0.002 of its height.
const SIZE = { width: 1000, height: 500 };

it("selects only the interior of the drawn figure, even on a non-square page", () => {
  const box: [number, number, number, number] = [0.1, 0.1, 0.3, 0.5];
  for (const kind of ["circle", "diamond", "rectangle"] as const) {
    expect(planShapeContains(kind, box, { x: 0.2, y: 0.3 })).toBe(true);
    expect(planShapeContains(kind, box, { x: 0.4, y: 0.3 })).toBe(false);
    expect(planShapeContains(kind, box, { x: 0.11, y: 0.12 })).toBe(kind === "rectangle");
    expect(planShapeContains(kind, box, { x: 0.14, y: 0.18 })).toBe(kind !== "diamond");
  }
});

describe("the box a drag gives", () => {
  it("keeps a rectangle or a diamond as dragged, from whichever corner", () => {
    expect(planShapeBoxFromDrag({ x: 0.3, y: 0.4 }, { x: 0.1, y: 0.2 }, "rectangle", SIZE)).toEqual([0.1, 0.2, 0.3, 0.4]);
    expect(planShapeBoxFromDrag({ x: 0.1, y: 0.4 }, { x: 0.3, y: 0.2 }, "diamond", SIZE)).toEqual([0.1, 0.2, 0.3, 0.4]);
  });

  it("makes a circle round on paper, on the side of the larger move", () => {
    // 200 points across, 50 down: a square of 200 points, 0.2 of the width and 0.4 of the height.
    expect(planShapeBoxFromDrag({ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.2 }, "circle", SIZE)).toEqual([0.1, 0.1, 0.3, 0.5]);
    // Up and to the left as well.
    expect(planShapeBoxFromDrag({ x: 0.3, y: 0.5 }, { x: 0.1, y: 0.4 }, "circle", SIZE)).toEqual([0.1, 0.1, 0.3, 0.5]);
  });

  it("cuts a circle at the page's edge on both sides alike, so that it stays round", () => {
    // 50 points of room to the right edge: a square of 50 points, whatever the move down.
    const box = planShapeBoxFromDrag({ x: 0.95, y: 0.2 }, { x: 1.4, y: 0.9 }, "circle", SIZE);
    expect(box).toEqual([0.95, 0.2, 1, 0.3]);
    const [x0, y0, x1, y1] = box!;
    expect((x1 - x0) * SIZE.width).toBeCloseTo((y1 - y0) * SIZE.height, 6);
  });

  it("gives nothing for a move too short on paper on either side: a tap or a slip", () => {
    expect(planShapeBoxFromDrag({ x: 0.5, y: 0.5 }, { x: 0.503, y: 0.7 }, "rectangle", SIZE)).toBeNull();
    expect(planShapeBoxFromDrag({ x: 0.5, y: 0.5 }, { x: 0.7, y: 0.502 }, "diamond", SIZE)).toBeNull();
    // The preview shows any move (no smallest side).
    expect(planShapeBoxFromDrag({ x: 0.5, y: 0.5 }, { x: 0.503, y: 0.7 }, "rectangle", SIZE, 0)).toEqual([0.5, 0.5, 0.503, 0.7]);
  });

  it("keeps what is dragged past the page on the page", () => {
    expect(planShapeBoxFromDrag({ x: 0.8, y: 0.5 }, { x: 1.3, y: -0.2 }, "rectangle", SIZE)).toEqual([0.8, 0, 1, 0.5]);
  });
});

describe("the box of a shape posed at a point", () => {
  it("is a square of about two centimetres on paper around the point", () => {
    // 56 points: 0.056 of the width, 0.112 of the height.
    expect(PLAN_SHAPE_DEFAULT_SIDE_PT).toBe(56);
    expect(planShapeBoxAround({ x: 0.5, y: 0.5 }, SIZE)).toEqual([0.472, 0.444, 0.528, 0.556]);
  });

  it("moves inside the page when it would overflow it", () => {
    expect(planShapeBoxAround({ x: 0, y: 1 }, SIZE)).toEqual([0, 0.888, 0.056, 1]);
  });

  it("never grows past the page on a page smaller than its side", () => {
    expect(planShapeBoxAround({ x: 0.2, y: 0.9 }, { width: 40, height: 30 })).toEqual([0, 0, 1, 1]);
  });
});

describe("a box's rounding, its taps and its outline", () => {
  it("rounds a box to a millionth of the page", () => {
    expect(roundPlanShapeBox([0.1234564, 0.30000000000000004, 0.5000006, 0.9999999])).toEqual([0.123456, 0.3, 0.500001, 1]);
  });

  it("takes a point within the box, or within its margin around it", () => {
    expect(planShapeBoxContains([0.1, 0.1, 0.2, 0.2], { x: 0.15, y: 0.2 })).toBe(true);
    expect(planShapeBoxContains([0.1, 0.1, 0.2, 0.2], { x: 0.21, y: 0.15 })).toBe(false);
    expect(planShapeBoxContains([0.1, 0.1, 0.2, 0.2], { x: 0.21, y: 0.15 }, 0.02)).toBe(true);
  });

  it("draws a circle as an ellipse, a diamond through the middles of the box's sides, a rectangle as the box", () => {
    expect(planShapeOutline("circle", [0.1, 0.2, 0.3, 0.6], 1000, 500)).toEqual({ element: "ellipse", cx: 200, cy: 200, rx: 100, ry: 100 });
    expect(planShapeOutline("diamond", [0.1, 0.2, 0.3, 0.6], 1000, 500)).toEqual({ element: "polygon", points: "200,100 300,200 200,300 100,200" });
    expect(planShapeOutline("rectangle", [0.1, 0.2, 0.3, 0.6], 1000, 500)).toEqual({ element: "rect", x: 100, y: 100, width: 200, height: 200 });
  });
});
