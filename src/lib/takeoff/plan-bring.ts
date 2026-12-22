import { pointsToMetres } from "./vectors/geometry";

/** What places a measured geometry on its page (vectors/persistence.ts: a geometry and its page's reading). */
type Quad = readonly [number, number, number, number];
export type PlacedGeometry = { segments_m: readonly Quad[]; polygon_m: readonly number[] | null; bounds_m?: Quad; scale_zone?: number };
export type GeometryPage = {
  size_pt: readonly [number, number];
  scale: { status: string; denominator: number | null; reason: string | null; calibration?: { denominator: number } | null;
    zones?: readonly { denominator: number }[] };
};

/**
 * Bringing the plan to what the member clicks (a mark, an observation, a post, a symbol): the box of the page to show,
 * and the scale it is shown at. Boxes are normalised on the visible page, from its top left corner; scales are screen
 * pixels per sheet point.
 *
 * The rule: the box fills a comfortable share of the free area (PLAN_BRING.share of its tighter side), never more than
 * PLAN_BRING.maxPixelsPerPoint (a tiny item is not blown up past that) nor the viewer's own zoom ceiling, and never less
 * than the fitted scale (a large target is shown fitted, centred on it, never zoomed out below the sheet).
 */

export type PlanBox = { x0: number; y0: number; x1: number; y1: number };
type Size = { width: number; height: number };

export const PLAN_BRING = {
  /** The share of the free area's tighter side the target takes: the rest is its surroundings. */
  share: 0.35,
  /** The share a part of the sheet takes when it is what the member reads (a zone of the review), not a target in it. */
  zoneShare: 0.96,
  /** A ceiling of screen pixels per sheet point: a 24 pt symbol at most about 60 px, its neighbours still in sight. */
  maxPixelsPerPoint: 2.5,
  /** Around a point (a mark without its box), the half side of the box shown, in sheet points. */
  pointHalfPt: 12,
  /** How long a programmatic move lasts, in milliseconds (none for who asked the system for less motion). */
  motionMs: 220,
  /** How long what was brought stays outlined, in milliseconds. */
  outlineMs: 1600,
} as const;

/**
 * The scale showing `box` in `area` by the rule above. `fitted`: the scale of the sheet fitted in the area; `ceiling`: the
 * largest scale a bring chooses. With `keepCloser`, a closer view the member chose stays, up to `keepCeiling` (the
 * member's own ceiling, above the bring's; `ceiling` without it): what they zoomed in on themselves is not taken from them.
 * `share`: the share of the free area the box takes, PLAN_BRING.share by default.
 */
export function broughtScale({ box, page, area, fitted, ceiling, current, keepCloser = false, keepCeiling = ceiling, share = PLAN_BRING.share }: {
  box: PlanBox; page: Size; area: Size; fitted: number; ceiling: number; current?: number; keepCloser?: boolean; keepCeiling?: number;
  share?: number;
}) {
  const width = Math.max((box.x1 - box.x0) * page.width, 1e-6), height = Math.max((box.y1 - box.y0) * page.height, 1e-6);
  const top = Math.max(fitted, Math.min(PLAN_BRING.maxPixelsPerPoint, ceiling));
  const wanted = share * Math.min(area.width / width, area.height / height);
  const scale = Math.max(fitted, Math.min(wanted, top));
  return keepCloser && current !== undefined && current > scale && current <= Math.max(keepCeiling, fitted) ? current : scale;
}

/** A small box around a point of the page (a mark drawn as a point): PLAN_BRING.pointHalfPt around it. */
export function boxAround(point: { x: number; y: number }, page: Size): PlanBox {
  const half = { x: PLAN_BRING.pointHalfPt / page.width, y: PLAN_BRING.pointHalfPt / page.height };
  return { x0: point.x - half.x, y0: point.y - half.y, x1: point.x + half.x, y1: point.y + half.y };
}

/** The box enclosing all the boxes, or null for none. */
export function unionBoxes(boxes: readonly (PlanBox | null | undefined)[]): PlanBox | null {
  const known = boxes.filter((box): box is PlanBox => Boolean(box));
  if (!known.length) return null;
  return { x0: Math.min(...known.map((box) => box.x0)), y0: Math.min(...known.map((box) => box.y0)),
    x1: Math.max(...known.map((box) => box.x1)), y1: Math.max(...known.map((box) => box.y1)) };
}

/**
 * A count mark's box: its own (a symbol found), else a small box around its point. `box` is [x0, y0, x1, y1]; `boxAt`, the
 * point of the source the box came from (the mark as read, or its proposal): a mark moved since carries its box with it.
 * Whatever its source, a box that does not hold the mark's point is centred on it, at its size.
 */
export function countMarkBox(mark: { x: number; y: number; box?: readonly number[] | null; boxAt?: { x: number; y: number } },
  page: Size): PlanBox {
  const [x0, y0, x1, y1] = mark.box ?? [];
  if (!mark.box || !(x1 > x0) || !(y1 > y0)) return boxAround(mark, page);
  const dx = mark.boxAt ? mark.x - mark.boxAt.x : 0, dy = mark.boxAt ? mark.y - mark.boxAt.y : 0;
  const box = { x0: x0 + dx, y0: y0 + dy, x1: x1 + dx, y1: y1 + dy };
  if (mark.x >= box.x0 && mark.x <= box.x1 && mark.y >= box.y0 && mark.y <= box.y1) return box;
  const half = { x: (x1 - x0) / 2, y: (y1 - y0) / 2 };
  return { x0: mark.x - half.x, y0: mark.y - half.y, x1: mark.x + half.x, y1: mark.y + half.y };
}

/** Page metres per sheet point where a geometry was measured: its scale zone's, else its page's; null when none places it. */
function geometryMetresPerPoint(geometry: PlacedGeometry, page: GeometryPage) {
  const { scale } = page;
  const zone = geometry.scale_zone === undefined ? undefined : scale.zones?.[geometry.scale_zone];
  const pageDenominator = scale.status === "zoned" || scale.reason === "ambiguous_scale" ? null
    : scale.denominator ?? scale.calibration?.denominator ?? null;
  const denominator = zone ? zone.denominator : pageDenominator;
  return denominator ? pointsToMetres(1, denominator) : null;
}

/**
 * The box of a measured item's geometry on its page: its centreline segments, its room's outline or its stored extent,
 * read in page metres at the page's scale (or the scale zone the geometry was measured in) and normalised by the page's
 * size. Null when the page's scale cannot place it (zoned or ambiguous without a zone, no scale) or it has no extent.
 */
export function vectorGeometryBox(geometry: PlacedGeometry, page: GeometryPage): PlanBox | null {
  const metresPerPoint = geometryMetresPerPoint(geometry, page);
  if (metresPerPoint === null) return null;
  const [width, height] = page.size_pt;
  const xs: number[] = [], ys: number[] = [];
  for (const [x0, y0, x1, y1] of geometry.segments_m) {
    xs.push(x0, x1);
    ys.push(y0, y1);
  }
  const polygon = geometry.polygon_m ?? [];
  for (let index = 0; index + 1 < polygon.length; index += 2) {
    xs.push(polygon[index]);
    ys.push(polygon[index + 1]);
  }
  if (geometry.bounds_m) {
    xs.push(geometry.bounds_m[0], geometry.bounds_m[2]);
    ys.push(geometry.bounds_m[1], geometry.bounds_m[3]);
  }
  if (!xs.length || !(width > 0) || !(height > 0)) return null;
  const box = { x0: Math.min(...xs) / metresPerPoint / width, y0: Math.min(...ys) / metresPerPoint / height,
    x1: Math.max(...xs) / metresPerPoint / width, y1: Math.max(...ys) / metresPerPoint / height };
  return [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite) ? box : null;
}

/**
 * A measured run's centreline segments on its page, each normalised by the page's size as `vectorGeometryBox` places its
 * box (from x0, y0 to x1, y1); null when the page's scale cannot place them or the run has none.
 */
export function vectorGeometrySegments(geometry: PlacedGeometry, page: GeometryPage): PlanBox[] | null {
  const metresPerPoint = geometryMetresPerPoint(geometry, page);
  const [width, height] = page.size_pt;
  if (metresPerPoint === null || !geometry.segments_m.length || !(width > 0) || !(height > 0)) return null;
  const segments = geometry.segments_m.map(([x0, y0, x1, y1]) => ({ x0: x0 / metresPerPoint / width, y0: y0 / metresPerPoint / height,
    x1: x1 / metresPerPoint / width, y1: y1 / metresPerPoint / height }));
  return segments.every((segment) => [segment.x0, segment.y0, segment.x1, segment.y1].every(Number.isFinite)) ? segments : null;
}
