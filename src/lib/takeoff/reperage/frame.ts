import { alignRevision, type ImagePoint as Point, type ImageSize as Size } from "@/lib/affaires/plan-revision-overlay";
import { compose, scaling, type Affine } from "@/lib/cad/geometry";
import { projectSheetPoint } from "../sheet-assembly";
import { pointsToMetres } from "../vectors/geometry";

/** F sends visible PDF points (CropBox, rotation and UserUnit applied, y down) into the building frame. */
export type Frame = { a: number; b: number; tx: number; ty: number };
export type { Point, Size };
export const affine = ({ a, b, tx, ty }: Frame): Affine => [a, b, -b, a, tx, ty];
export function inverse({ a, b, tx, ty }: Frame): Affine {
  const d = a * a + b * b;
  return [a / d, -b / d, b / d, a / d, -(a * tx + b * ty) / d, (b * tx - a * ty) / d];
}
export const pagePoint = (p: Point, s: Size) => ({ x: p.x * s.width, y: p.y * s.height });
export const onPage = ({ x, y }: Point) => x >= 0 && x <= 1 && y >= 0 && y <= 1;
export const toFrame = (p: Point, s: Size, f: Frame) => projectSheetPoint(affine(f), pagePoint(p, s));
export function fromFrame(p: Point, s: Size, f: Frame) {
  const { x, y } = projectSheetPoint(inverse(f), p);
  return { x: x / s.width, y: y / s.height };
}
export function overlayMatrix(current: Frame, ghost: Frame, currentZoom: number, ghostZoom: number) {
  return compose(
    scaling(currentZoom, currentZoom),
    compose(inverse(current), compose(affine(ghost), scaling(1 / ghostZoom, 1 / ghostZoom))),
  );
}
export function registrationMatrix(support: Frame, dp: number, dr: number, dx: number, dy: number) {
  const k = pointsToMetres(1, dr);
  return compose(affine(support), [dp / dr, 0, 0, dp / dr, dx / k, dy / k]);
}

function triangle(points: Point[], size: Size) {
  if (points.length !== 3 || !points.every(onPage)) return null;
  const [a, b, c] = points.map((p) => pagePoint(p, size));
  const span = Math.hypot(b.x - a.x, b.y - a.y);
  const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  return span >= 4 && Math.abs(area) >= 4 * span ? { a, b, c, area } : null;
}
export function twoMarks(
  page: Point[],
  size: Size,
  other: Point[],
  supportSize: Size,
  support: Frame,
  pageDenominator: number | null,
  supportDenominator: number | null,
) {
  const p = triangle(page, size),
    s = triangle(other, supportSize);
  if (!p || !s || Math.sign(p.area) !== Math.sign(s.area)) return null;
  const adjustment = alignRevision(p.a, s.a, p.b, s.b);
  if (!adjustment) return null;
  const matrix = compose(affine(support), adjustment);
  if (Math.hypot(matrix[0], matrix[1]) < 0.05 || Math.hypot(matrix[0], matrix[1]) > 20) return null;
  const control = projectSheetPoint(adjustment, p.c);
  const residual = Math.hypot(control.x - s.c.x, control.y - s.c.y);
  const implied = supportDenominator && supportDenominator * Math.hypot(adjustment[0], adjustment[1]);
  return {
    matrix,
    residual,
    centimetres: supportDenominator && pointsToMetres(residual, supportDenominator) * 100,
    implied,
    scaleWarning: Boolean(implied && pageDenominator && Math.abs(implied / pageDenominator - 1) > 0.02),
  };
}
