import { z } from "zod";

const geometryKey = z.string().regex(/^[0-9a-f]{64}$/);
const duplicate = { reason: z.literal("duplicate"), partner_item_id: z.string().uuid(), geometry_key: geometryKey };
const coverage = { reason: z.literal("coverage"), detail_page_id: z.string().uuid(), geometry_key: geometryKey };

export const quantityReductionTargetSchema = z.discriminatedUnion("reason", [z.object(duplicate).strict(), z.object(coverage).strict()]);
export type QuantityReductionTarget = z.infer<typeof quantityReductionTargetSchema>;

const removedMm = z.number().int().positive().max(999_999_999_999);
/**
 * What « Compter une seule fois » took of a line when its takeoff was sent (send-duplicates.ts): a length, or the whole
 * line, set aside with its quantity as it is. It holds only where the other line counts, and is put back apart.
 */
const atSend = z.enum(["reduced", "set_aside"]).optional();
export const quantityReductionsSchema = z.array(z.discriminatedUnion("reason", [
  z.object({ ...duplicate, removed_mm: removedMm, at_send: atSend }).strict(),
  z.object({ ...coverage, removed_mm: removedMm }).strict(),
])).max(64);
export type QuantityReduction = z.infer<typeof quantityReductionsSchema>[number];

export function sameReductionTarget(entry: QuantityReductionTarget, target: QuantityReductionTarget) {
  return entry.geometry_key === target.geometry_key && (
    (entry.reason === "duplicate" && target.reason === "duplicate" && entry.partner_item_id === target.partner_item_id)
    || (entry.reason === "coverage" && target.reason === "coverage" && entry.detail_page_id === target.detail_page_id)
  );
}

export function removedForTarget(reductions: readonly QuantityReduction[], target: QuantityReductionTarget) {
  return reductions.reduce((total, entry) => total + (sameReductionTarget(entry, target) ? entry.removed_mm : 0), 0) / 1000;
}
