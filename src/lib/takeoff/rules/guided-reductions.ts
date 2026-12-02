import { quantityReductionTargetSchema, sameReductionTarget, type QuantityReductionTarget } from "@/lib/takeoff/quantity-reductions";
import type { ZoneLine } from "@/lib/takeoff/rules/evaluate";
import type { Centreline, Stretch } from "@/lib/takeoff/rules/zone-overlap";
import { byText } from "@/lib/text/compare";

export function stretchesOverlap(left: readonly Stretch[], right: readonly Stretch[]) {
  // Perimeter clipping expands its bounds by 1 nm. A shared endpoint removes no length.
  return left.some((a) => right.some((b) =>
    a.segment === b.segment && Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) > 1e-8));
}

/** Geometry identity in the line's own page metres, independent of input and endpoint order. */
export function stretchKey(stretches: readonly Stretch[], centrelines: readonly Centreline[]) {
  return stretches.map(({ segment, lo, hi }) => {
    // The overlap cache can carry ends in the registration frame. The interval stays in page metres.
    const [x0, y0, x1, y1] = centrelines[segment];
    const length = Math.hypot(x1 - x0, y1 - y0);
    const at = (offset: number) => [Math.round((x0 + (x1 - x0) * offset / length) * 1000),
      Math.round((y0 + (y1 - y0) * offset / length) * 1000)];
    const start = at(lo).join(",");
    const end = at(hi).join(",");
    return byText(start, end) <= 0 ? `${start},${end}` : `${end},${start}`;
  }).sort(byText);
}

export function hasUnattributedReduction(line: ZoneLine) {
  if (line.quantity_reductions === undefined) return false;
  const accountedFor = line.quantity + line.quantity_reductions.reduce((total, entry) => total + entry.removed_mm / 1000, 0);
  return (line.geometry.length_m ?? line.inputs.model_quantity) - accountedFor > 0.01 + 1e-9;
}

export function hasOtherDuplicateReduction(line: ZoneLine, target: QuantityReductionTarget) {
  return line.quantity_reductions?.some((entry) => entry.reason === "duplicate" && !sameReductionTarget(entry, target)) ?? false;
}

export function reductionDetails(line: ZoneLine, target: QuantityReductionTarget) {
  // An unattributed subtraction might already have removed this run. Keep the warning and let the reviewer
  // reconcile the quantity before offering another guided debit. Old results have no actionable target either.
  const reductions = line.quantity_reductions;
  if (line.is_excluded || line.frozen || line.unselected_vector || reductions === undefined || reductions.length >= 64 || hasUnattributedReduction(line)
    || reductions.some((entry) => entry.reason === target.reason && !sameReductionTarget(entry, target))) return {};
  const parsed = quantityReductionTargetSchema.safeParse(target);
  return parsed.success ? { reduction_target: parsed.data } : {};
}
