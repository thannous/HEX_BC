import { PLAN_TRACE_LIMITS, type PlanTraceInk, type PlanTracePoint, type PlanTraceShape } from "@/lib/takeoff/plan-traces/contracts";
import { planTraceShapeProblem, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";

/**
 * From a raw stroke (the hundreds of samples a pen gives through getCoalescedEvents) to the polyline that is kept.
 *
 * Ramer–Douglas–Peucker, with two conditions to replace a run of samples by the chord between its ends:
 * - every sample of the run lies within `tolerancePx` screen pixels of the chord, at the zoom the stroke was drawn at
 *   (what the hand could see and aim at: a pixel), and
 * - the run is at most `lengthBudget` longer than its chord (what is lost to the measure).
 * The kept vertices are raw samples (no invented point), the first and last always among them.
 *
 * The error on a length, as a bound: each kept chord c_i replaces a run of length ℓ_i ≥ c_i (a straight line is the
 * shortest) with ℓ_i − c_i ≤ ρ·c_i; summed, 0 ≤ L_raw − L_kept ≤ ρ·L_kept < ρ·L_raw. With ρ = 1 % (half the 2 % a
 * cote is checked within), a run followed by hand keeps at least 99 % of the raw stroke's length and never more than
 * all of it. What it takes is the sensor's and the hand's sub-pixel jitter, which only ever lengthens a stroke; never a
 * bend the eye could see. On a surface, every sample stays within the tolerance of the outline, so the area moves by at
 * most tolerance × perimeter.
 */

/** A pixel at the zoom of capture: the precision a hand aims at; ink keeps half of it, a written figure has small loops. */
export const PLAN_STROKE_TOLERANCE_PX = { measure: 1, ink: 0.5 } as const;
/** ρ: what simplification may take from a length, relative to the kept polyline. */
export const PLAN_STROKE_LENGTH_BUDGET = 0.01;

type Options = { size: PlanPageSize; scale: number; tolerancePx: number; lengthBudget?: number; closed?: boolean };

/**
 * The kept vertices of a raw stroke, given in normalised page points, drawn at `scale` screen pixels per page point.
 * `closed`: an outline, whose closing edge (last sample back to the first) is simplified as the rest.
 */
export function simplifyStroke(samples: readonly PlanTracePoint[], options: Options): PlanTracePoint[] {
  const { size, scale, tolerancePx, closed = false } = options;
  const budget = options.lengthBudget ?? PLAN_STROKE_LENGTH_BUDGET;
  // Repeated samples (a pen held still) carry nothing.
  const raw = samples.filter((point, index) => index === 0 || point.x !== samples[index - 1].x || point.y !== samples[index - 1].y);
  const points = closed && raw.length > 2 ? [...raw, raw[0]] : raw;
  if (points.length <= 2) return raw;
  const tolerance = tolerancePx / scale;
  const xs = points.map((point) => point.x * size.width);
  const ys = points.map((point) => point.y * size.height);
  // Length walked from the first sample to each: a run's length in O(1).
  const walked = [0];
  for (let index = 1; index < points.length; index += 1) walked.push(walked[index - 1] + Math.hypot(xs[index] - xs[index - 1], ys[index] - ys[index - 1]));

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const runs: [number, number][] = [[0, points.length - 1]];
  while (runs.length > 0) {
    const [first, last] = runs.pop()!;
    if (last - first < 2) continue;
    const dx = xs[last] - xs[first], dy = ys[last] - ys[first];
    const chord = Math.hypot(dx, dy);
    let farthest = -1, distance = -1;
    for (let index = first + 1; index < last; index += 1) {
      // Distance to the chord as a segment: a run that comes back on itself is measured from the ends.
      const t = chord === 0 ? 0 : Math.max(0, Math.min(1, ((xs[index] - xs[first]) * dx + (ys[index] - ys[first]) * dy) / (chord * chord)));
      const gap = Math.hypot(xs[index] - (xs[first] + t * dx), ys[index] - (ys[first] + t * dy));
      if (gap > distance) {
        distance = gap;
        farthest = index;
      }
    }
    const excess = walked[last] - walked[first] - chord;
    if (distance <= tolerance && excess <= budget * chord) continue;
    keep[farthest] = 1;
    runs.push([first, farthest], [farthest, last]);
  }
  const kept = points.filter((_, index) => keep[index] === 1);
  return closed && raw.length > 2 ? kept.slice(0, -1) : kept;
}

export const PLAN_STROKE_REFUSALS = {
  tooDetailed: "Ce tracé est trop détaillé pour être gardé d’un seul geste : tracez-le en deux fois.",
  tooShortSurface: "Une surface demande au moins trois points : tracez son contour.",
} as const;

export type PlanStrokeKind = { kind: "length" } | { kind: "surface" } | { kind: "ink"; ink: PlanTraceInk; widthPx: number };

/**
 * The shape a finished stroke keeps: simplified at the zoom it was drawn at, then held to the model's limits; or the
 * sentence that says why it cannot be kept. An ink stroke keeps its on-screen width as a width on paper.
 */
export function strokeToShape(samples: readonly PlanTracePoint[], stroke: PlanStrokeKind, capture: { size: PlanPageSize; scale: number }):
  { shape: PlanTraceShape } | { refused: string } {
  const measure = stroke.kind !== "ink";
  const points = simplifyStroke(samples, { ...capture, closed: stroke.kind === "surface",
    tolerancePx: measure ? PLAN_STROKE_TOLERANCE_PX.measure : PLAN_STROKE_TOLERANCE_PX.ink,
    lengthBudget: measure ? PLAN_STROKE_LENGTH_BUDGET : Infinity });
  const limit = measure ? PLAN_TRACE_LIMITS.points : PLAN_TRACE_LIMITS.inkPoints;
  if (points.length > limit) return { refused: PLAN_STROKE_REFUSALS.tooDetailed };
  if (stroke.kind === "ink") {
    const weight = Math.min(20, Math.max(0.05, stroke.widthPx / capture.scale));
    return { shape: { kind: "ink", ink: stroke.ink, weight_pt: weight, points } };
  }
  if (stroke.kind === "surface" && points.length < 3) return { refused: PLAN_STROKE_REFUSALS.tooShortSurface };
  const shape: PlanTraceShape = stroke.kind === "length"
    ? { kind: "length", points: points.length === 1 ? [points[0], points[0]] : points }
    : { kind: "surface", points };
  const problem = planTraceShapeProblem(shape);
  return problem ? { refused: problem } : { shape };
}
