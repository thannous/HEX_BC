import type { PlanShapeBox, PlanShapeKind } from "@/lib/takeoff/plan-shapes/contracts";
import { clamp01 } from "@/lib/takeoff/plan-traces/geometry";

/**
 * The geometry of a shape posed on a page: its box from a drag, or around a point, normalised to [0, 1] on the visible
 * page as the command carries it. A circle is round on paper: its box is square in page points, whatever the sheet's
 * proportions. Nothing here is a value.
 */

export type PlanShapePoint = { x: number; y: number };
export type PlanShapePageSize = { width: number; height: number };

/** The smallest side a shape keeps on paper, in points: under it, a drag was a tap or a slip, not a shape. */
export const PLAN_SHAPE_MIN_SIDE_PT = 6;
/** The side of a shape posed at a point (the keyboard, a tap): about two centimetres of paper. */
export const PLAN_SHAPE_DEFAULT_SIDE_PT = 56;

const round = (value: number) => Math.round(value * 1e6) / 1e6;

/** A box with coordinates rounded to a millionth of the page: the command never carries a float's noise. */
export function roundPlanShapeBox(box: PlanShapeBox): PlanShapeBox {
  return [round(box[0]), round(box[1]), round(box[2]), round(box[3])];
}

/** The rounded shape box of a rectangle given by its two corners. */
export function planShapeBoxOfCorners({ x0, y0, x1, y1 }: { x0: number; y0: number; x1: number; y1: number }): PlanShapeBox {
  return roundPlanShapeBox([x0, y0, x1, y1]);
}

/**
 * The box a drag from `start` to `end` gives on a page of `size` points, or null when it is smaller than `minSidePt` on
 * either side. A circle's box is a square on paper, on the side of the larger move, from the start towards the end, cut
 * by the page's edge on both sides alike so that it stays round.
 */
export function planShapeBoxFromDrag(start: PlanShapePoint, end: PlanShapePoint, kind: PlanShapeKind, size: PlanShapePageSize,
  minSidePt = PLAN_SHAPE_MIN_SIDE_PT): PlanShapeBox | null {
  const from = { x: clamp01(start.x), y: clamp01(start.y) };
  const to = { x: clamp01(end.x), y: clamp01(end.y) };
  let dx = (to.x - from.x) * size.width;
  let dy = (to.y - from.y) * size.height;
  if (kind === "circle") {
    const signX = dx < 0 ? -1 : 1;
    const signY = dy < 0 ? -1 : 1;
    // Room on paper from the start to the page's edge, in the direction of the move.
    const roomX = (signX > 0 ? 1 - from.x : from.x) * size.width;
    const roomY = (signY > 0 ? 1 - from.y : from.y) * size.height;
    const side = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), roomX, roomY);
    dx = signX * side;
    dy = signY * side;
  }
  if (Math.abs(dx) < minSidePt || Math.abs(dy) < minSidePt) return null;
  const x1 = from.x + dx / size.width;
  const y1 = from.y + dy / size.height;
  return roundPlanShapeBox([Math.min(from.x, x1), Math.min(from.y, y1), Math.max(from.x, x1), Math.max(from.y, y1)]);
}

/** The box of a shape posed at a point: `sidePt` on paper (square), moved inside the page when it would overflow it. */
export function planShapeBoxAround(centre: PlanShapePoint, size: PlanShapePageSize, sidePt = PLAN_SHAPE_DEFAULT_SIDE_PT): PlanShapeBox {
  const halfX = Math.min(0.5, sidePt / 2 / size.width);
  const halfY = Math.min(0.5, sidePt / 2 / size.height);
  const x = Math.min(1 - halfX, Math.max(halfX, centre.x));
  const y = Math.min(1 - halfY, Math.max(halfY, centre.y));
  return roundPlanShapeBox([x - halfX, y - halfY, x + halfX, y + halfY]);
}

/** Whether a point of the page lies within a box widened by `margin` (normalised), to take a tap near an outline. */
export function planShapeBoxContains(box: PlanShapeBox, point: PlanShapePoint, margin = 0) {
  return point.x >= box[0] - margin && point.x <= box[2] + margin && point.y >= box[1] - margin && point.y <= box[3] + margin;
}

/** The interior of the actual figure. Its box alone would select the empty corners of a circle or a diamond. */
export function planShapeContains(kind: PlanShapeKind, box: PlanShapeBox, point: PlanShapePoint) {
  if (!planShapeBoxContains(box, point)) return false;
  const x = Math.abs((2 * point.x - box[0] - box[2]) / (box[2] - box[0]));
  const y = Math.abs((2 * point.y - box[1] - box[3]) / (box[3] - box[1]));
  return kind === "circle" ? x * x + y * y <= 1 : kind === "diamond" ? x + y <= 1 : true;
}

/** The outline of a shape on a sheet drawn `width` by `height` pixels: the SVG element and its attributes. */
export function planShapeOutline(kind: PlanShapeKind, box: PlanShapeBox, width: number, height: number):
  | { element: "ellipse"; cx: number; cy: number; rx: number; ry: number }
  | { element: "polygon"; points: string }
  | { element: "rect"; x: number; y: number; width: number; height: number } {
  const [x0, y0, x1, y1] = [box[0] * width, box[1] * height, box[2] * width, box[3] * height];
  if (kind === "circle") return { element: "ellipse", cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, rx: (x1 - x0) / 2, ry: (y1 - y0) / 2 };
  if (kind === "diamond") {
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    return { element: "polygon", points: `${cx},${y0} ${x1},${cy} ${cx},${y1} ${x0},${cy}` };
  }
  return { element: "rect", x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
