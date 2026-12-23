import type { ApplyGuardItem } from "@/lib/takeoff/guards";
import { estimateLineTakeoffItemIds } from "@/lib/takeoff/page-contributions";
import { lengthFactor, replacementQuantities } from "@/lib/takeoff/page-replacement";
import type { TakeoffPageDecision } from "@/lib/takeoff/page-replacement-contracts";
import { quantityReductionsSchema, type QuantityReductionTarget } from "@/lib/takeoff/quantity-reductions";
import type { CountedReadings } from "@/lib/takeoff/rules/counted-readings";
import type { TakeoffRuleResult } from "@/lib/takeoff/rules/types";
import { ZONE_OVERLAP } from "@/lib/takeoff/rules/zone-overlap";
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
//   yet removes nothing here: its own send compares it with this one. A line of the estimate counts it as this send leaves
//   it (sendDuplicateScope): not when the send replaces it, nor when its quantity was changed by hand.
// - What the gesture took is kept in the takeoff, so it is read again for each estimate chosen: where the other line does
//   not count, the band would be counted nowhere, and the takeoff is not sent there until it is put back.
// - A sheet read again is compared by the reading the estimate counts (sendCountedReadings): its earlier lines, still in
//   the database, would make a group of three of an isolated pair, and the band would be counted twice (#1673).
// - Once sent, a line that gave way depends on the other one: a later send that replaces that one, and draws the band no
//   more, says which line to look at again. It blocks nothing.

export type SendDuplicateItem = Omit<ApplyGuardItem, "quantity"> & {
  id: string; designation: string; unit: string; quantity: number; updated_at: string;
  quantity_entry_category: string | null; metadata?: unknown; quantity_reductions: unknown;
};

/**
 * What the estimate chosen counts, once this takeoff is sent, as it was measured: lines of this takeoff, and lines of
 * those already there. `replaced`: the lines the page decisions take out of it.
 */
export type SendDuplicateScope = { jobId: string; sent: ReadonlySet<string>; inEstimate: ReadonlySet<string>; replaced: ReadonlySet<string> };
export type SendEstimateLine = { id?: string; title?: string | null; quantity: number | string | null; unit_code: string | null; description: string | null;
  source_job_id: string | null; source_metadata: unknown };
/** A line of another takeoff, with its sheet and its controls evaluated beside this one's lines. */
export type SendOtherLine = { id: string; job_id: string; designation: string; unit: string; quantity: number; is_excluded: boolean;
  quantity_reductions: unknown; zone?: string | null; rule_results: readonly TakeoffRuleResult[] };

/**
 * What the page decisions take out of the estimate, by line of it. A quantity the estimator typed and keeps is not touched
 * by the send: neither its old lines nor its new ones make it.
 */
function givenUpLines(decisions: readonly TakeoffPageDecision[]) {
  const taken = decisions.flatMap((page) => page.lines.filter((line) => line.action !== "keep" && line.take !== "keep_mine"));
  return new Map([...Map.groupBy(taken, (line) => line.estimate_item_id)]
    .map(([line, entries]) => [line, new Set(entries.flatMap((entry) => entry.item_ids))]));
}
const linesOf = (givenUp: ReturnType<typeof givenUpLines>) => new Set([...givenUp.values()].flatMap((ids) => [...ids]));

/**
 * What the estimate counts once this takeoff is sent, for its controls to compare each sheet by one reading. In doubt a
 * line counts, and its duplicate stays shown: a line of the estimate holds its sources whatever its quantity became by
 * hand, and still holds one that another line gives up; one that names none holds its whole takeoff (engines 1 and 2),
 * or, pasted, the lines of its name.
 */
export function sendCountedReadings(input: { sent: readonly string[]; estimateLines: readonly SendEstimateLine[];
  decisions: readonly TakeoffPageDecision[] }): CountedReadings {
  const held = new Set(input.sent);
  const jobs = new Set<string>();
  const names = new Set<string>();
  const givenUp = givenUpLines(input.decisions);
  const nameOf = (name: string) => name.normalize("NFC").trim().toLowerCase();
  for (const line of input.estimateLines) {
    const ids = estimateLineTakeoffItemIds(line.source_metadata, line.source_job_id);
    for (const id of ids) if (!line.id || !givenUp.get(line.id)?.has(id)) held.add(id);
    if (ids.length > 0) continue;
    if (line.source_job_id) jobs.add(line.source_job_id);
    else if (line.title) names.add(nameOf(line.title));
  }
  return { counts: (line) => held.has(line.id) || jobs.has(line.job_id) || names.has(nameOf(line.designation)),
    replaced: new Set([...linesOf(givenUp)].filter((id) => !held.has(id))) };
}

export function sendDuplicateScope(input: { jobId: string; sent: readonly string[]; estimateLines: readonly SendEstimateLine[];
  others: readonly SendOtherLine[]; decisions: readonly TakeoffPageDecision[] }): SendDuplicateScope {
  const measured = new Map(input.others.map((line) => [line.id, line]));
  const replaced = linesOf(givenUpLines(input.decisions));
  const typed = new Set(input.decisions.flatMap((page) => page.pairs.flatMap((pair) => page.lines.some((line) =>
    line.estimate_item_id === pair.estimate_item_id && line.take === "keep_mine") ? [pair.takeoff_item_id] : [])));
  const inEstimate = input.estimateLines.flatMap((line) => {
    const ids = estimateLineTakeoffItemIds(line.source_metadata, line.source_job_id);
    const { changedByHand } = replacementQuantities({ quantity: Number(line.quantity ?? 0), factor: lengthFactor(line),
      sources: ids.flatMap((id) => measured.get(id) ?? []), removedSourceIds: new Set(), added: [] });
    return changedByHand ? [] : ids.filter((id) => !replaced.has(id));
  });
  return { jobId: input.jobId, sent: new Set(input.sent.filter((id) => !typed.has(id))), inEstimate: new Set(inEstimate), replaced };
}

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

/**
 * What the gesture took of this takeoff's lines, and whether the estimate chosen (null: none yet) counts the other line.
 * That line may be of an earlier reading of its sheet, compared no more: it is named from the other takeoffs' lines.
 */
export function settledSendDuplicates(items: readonly SendDuplicateItem[], scope: SendDuplicateScope | null,
  others: readonly SendOtherLine[] = []): TakeoffSendDuplicates["settled"] {
  const own = new Map(items.map((item) => [item.id, item]));
  const counts = (id: string) => !scope || (own.has(id) ? scope.sent.has(id) && !own.get(id)!.is_excluded : scope.inEstimate.has(id));
  return items.flatMap((item): TakeoffSendDuplicates["settled"] => {
    const taken = reductionsOf(item).flatMap((entry) => entry.reason === "duplicate"
      && entry.at_send === (item.is_excluded ? "set_aside" : "reduced") ? [entry] : []);
    if (taken.length === 0) return [];
    const partners = (item.rule_results ?? []).find((result) => result.rule === "zone_overlap")?.details?.partners ?? [];
    const isOther = (lineId: string) => taken.some((entry) => entry.partner_item_id === lineId);
    const earlier = others.find((line) => isOther(line.id));
    const other = partners.find((partner) => isOther(partner.item_id))
      ?? (earlier && { designation: earlier.designation, zone: earlier.zone ?? null });
    return [{ item_id: item.id, designation: item.designation, unit: item.unit, quantity: item.quantity, updated_at: item.updated_at,
      restores: item.is_excluded ? null : Math.round(item.quantity * 1000 + taken.reduce((total, entry) => total + entry.removed_mm, 0)) / 1000,
      counted: taken.every((entry) => counts(entry.partner_item_id)), other: other ? named(other) : null }];
  });
}

/**
 * The lines already sent that gave a length to a line this send replaces, once nothing draws it any more. Sheet by sheet:
 * the line named counted the length when it was given, and its sheet may have been read and sent again since. A third sheet
 * of the estimate draws another stretch of the run: it does not answer for this one. A line set aside is followed as long
 * as its own takeoff is in the estimate: read again, its sheet speaks for itself.
 */
export function orphanedSendDuplicates(others: readonly SendOtherLine[], scope: SendDuplicateScope): TakeoffSendDuplicates["to_check"] {
  if (scope.replaced.size === 0) return [];
  const inEstimateJobs = new Set(others.flatMap((item) => scope.inEstimate.has(item.id) ? [item.job_id] : []));
  return others.flatMap((item) => {
    if (item.is_excluded ? !inEstimateJobs.has(item.job_id) : !scope.inEstimate.has(item.id)) return [];
    const partners = item.rule_results.find((result) => result.rule === "zone_overlap")?.details?.partners ?? [];
    const drawn = (lines: typeof partners) => lines.reduce((total, partner) => total + partner.overlap_m, 0);
    const sheetOf = (lineId: string) => partners.find((partner) => partner.item_id === lineId)?.zone ?? null;
    const gave = reductionsOf(item).filter((entry) => entry.reason === "duplicate")
      .filter((entry) => !item.is_excluded || entry.at_send === "set_aside");
    const sheets = new Set(gave.map((entry) => sheetOf(entry.partner_item_id)));
    const taken: string[] = [];
    let lost = 0;
    for (const sheet of sheets) {
      const readings = sheet === null ? [] : partners.filter((partner) => partner.zone === sheet);
      const replacedNow = readings.some((partner) => scope.replaced.has(partner.item_id));
      const entries = gave.filter(({ partner_item_id: line }) => sheetOf(line) === sheet && !scope.inEstimate.has(line)
        && (replacedNow || scope.replaced.has(line)));
      taken.push(...entries.map((entry) => entry.partner_item_id));
      lost += Math.max(0, entries.reduce((total, entry) => total + entry.removed_mm, 0) / 1000
        - drawn(readings.filter(({ item_id: line }) => scope.sent.has(line) || scope.inEstimate.has(line))));
    }
    // A line sent now whose sheet has another name, or none, may be the new reading as well.
    const length = Math.round((lost - drawn(partners.filter((partner) => scope.sent.has(partner.item_id)
      && (partner.zone === null || !sheets.has(partner.zone))))) * 1000) / 1000;
    // Under this length two sheets share nothing: a tube read again a few centimetres shorter is no lost band.
    if (length < ZONE_OVERLAP.minLength_m) return [];
    const other = partners.find((partner) => taken.includes(partner.item_id));
    return [{ item_id: item.id, designation: item.designation, unit: item.unit, length, other: other ? named(other) : null }];
  });
}

function named(partner: { designation: string; zone: string | null }) {
  return partner.zone ? `« ${partner.designation} » (${partner.zone})` : `« ${partner.designation} »`;
}

function reductionsOf(item: { quantity_reductions: unknown }) {
  return quantityReductionsSchema.safeParse(item.quantity_reductions).data ?? [];
}
