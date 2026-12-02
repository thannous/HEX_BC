import { confidenceReasons } from "@/lib/takeoff/confidence-doubts";

/** Explicit quantity warnings; technical restrictions and unknown rules retain their protection. */
const QUANTITY_WARNING_CODES = new Set([
  "DN_NETWORK_NETWORK_MISSING", "DN_NETWORK_MATERIAL_MISSING", "DN_NETWORK_DN_MISSING", "DN_NETWORK_DN_NOT_IN_SERIES",
  "ZONE_OVERLAP_DUPLICATE", "ZONE_OVERLAP_UNREGISTERED", "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN", "SCALE_DIMENSION_MISMATCH", "AREA_PRINTED_MISMATCH",
  "ROOM_OVERLAP", "CLOSED_BOX_LABEL", "CLOSED_BOX_SHAPE", "NON_OBSERVABLE_TO_ENTER",
  "PLAN_REVISION_CONFLICT",
]);

export function isQuantityWarning(code: string, details?: { scale_source?: "calibration" } | null): boolean {
  return QUANTITY_WARNING_CODES.has(code) && !(code === "SCALE_DIMENSION_MISMATCH" && details?.scale_source === "calibration");
}

/** Stored alternative readings are evidence; their difference always stays a recommendation. */
export function quantitySourceComparison(metadata: unknown) {
  if (!metadata || typeof metadata !== "object") return null;
  const source = (metadata as Record<string, unknown>).quantity_source;
  if (!source || typeof source !== "object") return null;
  const value = source as Record<string, unknown>;
  const comparison = value.comparison;
  if (typeof value.group !== "string" || !comparison || typeof comparison !== "object") return null;
  const result = comparison as Record<string, unknown>;
  if (typeof result.vector_quantity !== "number" || !Number.isFinite(result.vector_quantity)
    || typeof result.model_quantity !== "number" || !Number.isFinite(result.model_quantity) || typeof result.unit !== "string") return null;
  return { group: value.group, vector: result.vector_quantity, model: result.model_quantity,
    delta: Math.round((result.vector_quantity - result.model_quantity) * 1000) / 1000, unit: result.unit };
}

/** TI-681: cents, with the relative threshold taken from this post's lot. */
export function financialReviewRecommended(postCents: number | null, lotCents: number | null): boolean | null {
  if (postCents === null || !Number.isSafeInteger(postCents) || postCents < 0) return null;
  if (postCents >= 100_000) return true;
  if (lotCents === null || !Number.isSafeInteger(lotCents) || lotCents <= 0) return null;
  return BigInt(postCents) * BigInt(100) >= BigInt(lotCents);
}

export function quantityConfidence(score: number | null, reasons: readonly string[]): "high" | "medium" | "low" {
  if (score === null || score < 0.5 || reasons.some(reason => /illisible|peu lisible|non observable/i.test(reason))) return "low";
  return score < 0.8 || reasons.length > 0 ? "medium" : "high";
}

export type QuantityConfidenceLevel = ReturnType<typeof quantityConfidence>;

/** How a screen names a confidence level: a word, never a share. */
export const CONFIDENCE_LEVEL_LABELS: Record<QuantityConfidenceLevel, string> = { high: "Élevée", medium: "Moyenne", low: "Faible" };
export const CONFIDENCE_LEVEL_VARIANTS = { high: "success", medium: "warning", low: "danger" } as const satisfies Record<QuantityConfidenceLevel, string>;

/** What a screen reads to show a line's confidence: its level, and the reasons it is not higher. */
export type LineConfidence = { level: QuantityConfidenceLevel; reasons: string[] };

/**
 * The confidence of a takeoff line as every screen shows it (TI-749): the reasons of its failed rules, then the
 * retained doubts of its reading (or, for a vector line read before the rule, the one reason that says so), each
 * once, in that order; and the level those reasons and its score give. Never a share, never a block.
 */
export function lineConfidence(item: {
  confidence: number | null;
  rule_results?: readonly { status: string; reason: string }[] | null;
  metadata?: unknown;
}): LineConfidence {
  const failed = (item.rule_results ?? []).filter(rule => rule.status === "fail").map(rule => rule.reason);
  const reasons = [...new Set([...failed, ...confidenceReasons(item.metadata)])];
  return { level: quantityConfidence(item.confidence, reasons), reasons };
}
