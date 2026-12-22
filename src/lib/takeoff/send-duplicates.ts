import type { ApplyGuardItem } from "@/lib/takeoff/guards";
import { quantityReductionsSchema, type QuantityReductionTarget } from "@/lib/takeoff/quantity-reductions";
import { duplicateExclusionReason, zoneOverlapGuidance } from "@/lib/takeoff/targeted-review";
import type { TakeoffSendDuplicates } from "@/lib/takeoff/send-contracts";
import { byText } from "@/lib/text/compare";

// Two sheets of one level both draw the band where they meet. When a takeoff is sent, the runs of that band are counted
// once by one gesture (settle_takeoff_duplicates_for_review), and put back by another before the send.
// - Certain duplicates only: an isolated pair of lines of one reading (same network, material and diameter) on two
//   registered sheets. A group of three lines, a copy read differently, an enlarged plan, a quantity entered or a line
//   whose duplicate was already accepted (V) stay with the review. A line accepted before this duplicate was known is
//   reopened by it (ruleFailuresReopen), as any send reopens it: the gesture takes it, and it is to accept again.
// - The other line must count: a line of the estimate chosen holds it, or this send takes it. A plan read but not sent
//   yet removes nothing here: its own send compares it with this one.
// - What the gesture took is kept in the takeoff, so it is read again for each estimate chosen: where the other line does
//   not count, the band would be counted nowhere, and the takeoff is not sent there until it is put back.

export type SendDuplicateItem = Omit<ApplyGuardItem, "quantity"> & {
  id: string; designation: string; unit: string; quantity: number; updated_at: string;
  quantity_entry_category: string | null; metadata?: unknown; quantity_reductions: unknown;
};

/** What the send counts: its own lines, and the takeoff lines the lines of the estimate chosen come from. */
export type SendDuplicateScope = { jobId: string; sent: ReadonlySet<string>; inEstimate: ReadonlySet<string> };

/** A line drawn again on another sheet: what it keeps, null when nothing would be left (it is set aside). */
export type SendDuplicate = TakeoffSendDuplicates["open"][number] & { target: QuantityReductionTarget; exclusion_reason: string | null };

export function openSendDuplicates(items: readonly SendDuplicateItem[], scope: SendDuplicateScope): SendDuplicate[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const decided = (item: SendDuplicateItem | undefined) => !item || !scope.sent.has(item.id) || item.is_excluded || item.is_verified
    || item.quantity_entry_category !== null;
  const settled = new Set<string>();
  const open: SendDuplicate[] = [];
  // The longer line first: between two lines of this takeoff it gives way, so that the shorter one is never emptied.
  for (const item of [...items].sort((left, right) => right.quantity - left.quantity || byText(left.id, right.id))) {
    if (decided(item) || settled.has(item.id)) continue;
    const guidance = zoneOverlapGuidance({ ...item, quantity_reductions: reductionsOf(item) });
    const [partner, ...others] = guidance?.partners ?? [];
    const target = guidance?.reduction_target;
    if (guidance?.kind !== "pair" || guidance.reduction_uncertain || !target || !partner || others.length > 0 || partner.differs || partner.plan) continue;
    if (partner.job_id === scope.jobId ? decided(byId.get(partner.item_id)) : !scope.inEstimate.has(partner.item_id)) continue;
    const keeps = guidance.reduce_to;
    if (keeps === null && !guidance.remove_line) continue;
    settled.add(partner.item_id);
    open.push({ item_id: item.id, designation: item.designation, unit: item.unit, quantity: item.quantity, keeps, target,
      exclusion_reason: keeps === null ? duplicateExclusionReason(guidance) : null, other: named(partner) });
  }
  return open;
}

/** What the gesture took of this takeoff's lines, and whether the estimate chosen (null: none yet) counts the other line. */
export function settledSendDuplicates(items: readonly SendDuplicateItem[], scope: SendDuplicateScope | null): TakeoffSendDuplicates["settled"] {
  const own = new Map(items.map((item) => [item.id, item]));
  const counts = (id: string) => !scope || (own.has(id) ? scope.sent.has(id) && !own.get(id)!.is_excluded : scope.inEstimate.has(id));
  return items.flatMap((item): TakeoffSendDuplicates["settled"] => {
    const taken = reductionsOf(item).flatMap((entry) => entry.reason === "duplicate"
      && entry.at_send === (item.is_excluded ? "set_aside" : "reduced") ? [entry] : []);
    if (taken.length === 0) return [];
    const partners = (item.rule_results ?? []).find((result) => result.rule === "zone_overlap")?.details?.partners ?? [];
    const other = partners.find((partner) => taken.some((entry) => entry.partner_item_id === partner.item_id));
    return [{ item_id: item.id, designation: item.designation, unit: item.unit, quantity: item.quantity, updated_at: item.updated_at,
      restores: item.is_excluded ? null : Math.round(item.quantity * 1000 + taken.reduce((total, entry) => total + entry.removed_mm, 0)) / 1000,
      counted: taken.every((entry) => counts(entry.partner_item_id)), other: other ? named(other) : null }];
  });
}

function named(partner: { designation: string; zone: string | null }) {
  return partner.zone ? `« ${partner.designation} » (${partner.zone})` : `« ${partner.designation} »`;
}

function reductionsOf(item: SendDuplicateItem) {
  return quantityReductionsSchema.safeParse(item.quantity_reductions).data ?? [];
}
