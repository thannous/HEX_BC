import { z } from "zod";

import type { ItemTableResponseLine } from "./item-table-contracts";

export const itemDpgfProposalSchema = z.strictObject({
  quantity: z.number().positive().max(999_999_999.999999),
  unit: z.string().trim().min(1).max(16),
  reference: z.string().max(160).nullable(),
});
export type ItemDpgfProposal = z.infer<typeof itemDpgfProposalSchema>;

/**
 * A DPGF reference can be offered as a separate entry while the poste has no measured quantity, saved decision or active
 * vertical part (lot 2c; the database's confirmation refuses it as well, public.review_takeoff_items).
 */
export function itemDpgfProposal(line: Pick<ItemTableResponseLine, "reference" | "origin" | "expectedUnit" | "observed" |
  "readings" | "entry" | "wholeEntry" | "decision" | "verticalPart">): ItemDpgfProposal | null {
  if (line.origin !== "dpgf" || !line.reference || line.observed || line.entry || line.wholeEntry || line.decision === "set_aside"
    || line.verticalPart?.active
    || line.readings.some((reading) => reading.answer?.outcome === "measured" || reading.verifiedMarks?.quantity != null || reading.entry)) return null;
  const parsed = itemDpgfProposalSchema.safeParse({ quantity: line.reference.quantity, unit: line.expectedUnit,
    reference: line.reference.dpgfReference || null });
  return parsed.data ?? null;
}

export function sameItemDpgfProposal(proposal: ItemDpgfProposal, current: ItemDpgfProposal | null) {
  return current?.quantity === proposal.quantity && current.unit === proposal.unit && current.reference === proposal.reference;
}
