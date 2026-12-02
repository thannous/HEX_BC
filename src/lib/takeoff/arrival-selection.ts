import { asRecord } from "@/lib/value-guards";
import { isUndecidedHypothesis } from "@/lib/takeoff/hypothesis";

export const TAKEOFF_ARRIVAL_CATEGORIES = ["vector", "model_measure", "count", "hypothesis"] as const;
export type TakeoffArrivalCategory = (typeof TAKEOFF_ARRIVAL_CATEGORIES)[number];

/** A new line whose arrival decision is still pending. Explicit exclusions have a different reason. */
export function takeoffArrivalReview(item: { metadata?: unknown; is_excluded: boolean; exclusion_reason?: string | null }) {
  if (!item.is_excluded || !item.exclusion_reason) return null;
  if (isUndecidedHypothesis(item)) return { category: "hypothesis" as const, reason: item.exclusion_reason };
  const arrival = asRecord(asRecord(item.metadata)?.arrival_review);
  if (!arrival || arrival.reason !== item.exclusion_reason) return null;
  const category = TAKEOFF_ARRIVAL_CATEGORIES.find((entry) => entry === arrival.category);
  return category ? { category, reason: item.exclusion_reason } : null;
}
