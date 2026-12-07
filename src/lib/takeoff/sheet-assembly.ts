import { alignRevision, type ImagePoint, type ImageSize } from "../affaires/plan-revision-overlay";
import { compose, IDENTITY, type Affine } from "../cad/geometry";
import { pointsToMetres } from "./vectors/geometry";

export type SheetJoin = { before: ImagePoint[]; after: ImagePoint[] };
type Sheet = ImageSize & { denominator?: number | null };
export const projectSheetPoint = ([a, b, c, d, e, f]: Affine, { x, y }: ImagePoint) => ({
  x: a * x + c * y + e,
  y: b * x + d * y + f,
});
export function assembleSheets(sheets: Sheet[], joins: SheetJoin[], denominator: number, toleranceM: number) {
  if (sheets.length < 2 || sheets.length > 4 || joins.length !== sheets.length - 1)
    throw new Error("Choisissez de deux à quatre feuilles.");
  if (![denominator, toleranceM].every((n) => Number.isFinite(n) && n > 0))
    throw new Error("Renseignez l’échelle de référence et la tolérance de raccord.");
  const firstScale = sheets[0]?.denominator;
  if (firstScale && Math.abs(firstScale - denominator) / firstScale > 0.02)
    throw new Error("L’échelle saisie contredit celle de la première feuille.");
  const matrices: Affine[] = [IDENTITY],
    residuals: number[] = [];
  for (const [i, join] of joins.entries()) {
    const { before, after } = join;
    if (before.length !== 3 || after.length !== 3)
      throw new Error("Pointez deux repères de calage et un troisième point de contrôle sur chaque feuille.");
    const fit = alignRevision(after[0], before[0], after[1], before[1]);
    if (
      !fit ||
      [before, after].some(
        (points) =>
          Math.min(...points.slice(0, 2).map((p) => Math.hypot(p.x - points[2].x, p.y - points[2].y))) < 4,
      )
    ) {
      throw new Error("Espacez les trois repères pour vérifier le raccord.");
    }
    const previous = matrices[i],
      next = compose(previous, fit);
    const first = projectSheetPoint(previous, before[2]),
      second = projectSheetPoint(next, after[2]);
    const gap = pointsToMetres(Math.hypot(first.x - second.x, first.y - second.y), denominator);
    const implied = Math.hypot(next[0], next[1]) * denominator,
      own = sheets[i + 1].denominator;
    if (own && Math.abs(own - implied) / own > 0.02)
      throw new Error("L’échelle de la feuille " + (i + 2) + " contredit le raccord.");
    if (gap > toleranceM)
      throw new Error("Écart au raccord " + (i + 1) + " de " + gap.toFixed(3) + " m. Reprenez les repères.");
    residuals.push(gap);
    matrices.push(next);
  }
  const corners = sheets.flatMap(({ width, height }, i) =>
    [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: 0, y: height },
      { x: width, y: height },
    ].map((p) => projectSheetPoint(matrices[i], p)),
  );
  const left = Math.min(...corners.map((p) => p.x)),
    top = Math.min(...corners.map((p) => p.y));
  const width = Math.max(...corners.map((p) => p.x)) - left,
    height = Math.max(...corners.map((p) => p.y)) - top;
  if (![left, top, width, height].every(Number.isFinite) || !(width > 0 && height > 0))
    throw new Error("Cadre assemblé invalide.");
  return {
    matrices: matrices.map((m) => compose([1, 0, 0, 1, -left, -top], m)),
    width,
    height,
    residuals,
    denominator,
  };
}

export function assemblyLength(path: readonly ImagePoint[], denominator: number) {
  return pointsToMetres(
    path.reduce((total, p, i) => (i ? total + Math.hypot(p.x - path[i - 1].x, p.y - path[i - 1].y) : 0), 0),
    denominator,
  );
}
