import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";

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
