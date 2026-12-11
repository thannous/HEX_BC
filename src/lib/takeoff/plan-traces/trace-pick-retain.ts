import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { entryDestination, groupEntryCommands } from "@/lib/takeoff/item-entry-choice";
import { fetchFrozenItemSelection, sendItemReviewCommand } from "@/lib/takeoff/item-table-client";
import type { ItemTracesSeen } from "@/lib/takeoff/item-table-contracts";
import { ITEM_INELIGIBILITY_LABELS } from "@/lib/takeoff/item-table-labels";
import { handRetainRefusal } from "@/lib/takeoff/plan-traces/hand-measures";

/**
 * « … et retenir » of « Tracer puis choisir » (trace-pick.ts): the poste's entry on this plan, read again and written in
 * one gesture through the item table's own command (« Saisir une quantité », scope: this plan), as the entry dialog sends
 * it: « Calcul documenté », the tool's note. The member's choice in the window is the confirmation the dialog asks; the
 * server decides the entry's eligibility again.
 */

/**
 * The poste's entry on this plan as the selection reads it now: why it may not receive one, the one it has, and its
 * revision (0: none), which the entry written later must still find: what the member saw is what is replaced. `answerId`:
 * the analysis' answer the entry goes to (null: none read), which must still be the one when it is written: a newer
 * answer, of another copy of the plan perhaps, is never given a total read on this one unseen.
 */
export type TracePickEntryFacts = { refusal: string | null; entry: { quantity: number; unit: string; note?: string | null; category?: string } | null; revision: number;
  answerId?: string | null };

const READ_FAILED = "La saisie de ce poste sur ce plan n’a pas pu être lue : « Ajouter » reste possible.";
const NOT_WRITTEN = "La saisie n’a pas été enregistrée.";

async function readEntryChoice(projectId: string, itemId: string) {
  const selection = await fetchFrozenItemSelection(projectId, { kind: "affaire" }, { kind: "items", itemIds: [itemId] }, true);
  const item = selection.items.find((entry) => entry.itemId.toLowerCase() === itemId.toLowerCase());
  return item?.entryPlans && item.wholeEntry !== undefined ? item : null;
}

function factsOf(item: NonNullable<Awaited<ReturnType<typeof readEntryChoice>>>, planKey: string): TracePickEntryFacts {
  const plan = item.entryPlans!.find((entry) => entry.key === planKey) ?? null;
  return { refusal: handRetainRefusal(plan, { canReview: true, offered: true }),
    entry: plan?.entry ? { quantity: plan.entry.quantity, unit: plan.entry.unit, ...(plan.entry.note ? { note: plan.entry.note, category: plan.entry.category } : {}) } : null, revision: plan?.entry?.revision ?? 0,
    answerId: plan?.answerId?.toLowerCase() ?? null };
}

/** Whether the poste may receive an entry on this plan, the one it already has there and its revision; a failed read says it. */
export async function readTracePickEntry(projectId: string, itemId: string, planKey: string, canReview: boolean)
  : Promise<TracePickEntryFacts> {
  if (!canReview) return { refusal: handRetainRefusal(null, { canReview, offered: false }), entry: null, revision: 0 };
  try {
    const item = await readEntryChoice(projectId, itemId);
    return item ? factsOf(item, planKey) : { refusal: READ_FAILED, entry: null, revision: 0 };
  } catch (caught) {
    return { refusal: isTakeoffApiError(caught) ? caught.message : READ_FAILED, entry: null, revision: 0 };
  }
}

/**
 * What a write of the entry came to: written; another entry found than the one the member saw (`entryChanged`: its
 * facts, to be offered again as a replacement, never written over unseen); another answer of the analysis than the one
 * shown when the total was offered (`answerChanged`: its facts, nothing written); the tracés changed since the total was
 * read (`tracesChanged`: the server's check, nothing written); or refused, with why.
 */
export type TracePickRetainOutcome =
  | { kind: "applied" }
  | { kind: "entryChanged"; facts: TracePickEntryFacts }
  | { kind: "answerChanged"; facts: TracePickEntryFacts }
  | { kind: "tracesChanged" }
  | { kind: "refused"; message: string };

/**
 * Writes the poste's entry on the plan: the quantity in its unit, « Calcul documenté » with the note, under the entry's
 * revision the member saw (`seenRevision`, 0: none), on the answer shown when the total was offered (`seenAnswerId`, when
 * one was read) and the tracés the total was computed from (`traces`), which the server and the database compare again in
 * the entry's transaction (the database also refuses an answer of another copy than the tracés').
 */
export async function retainTracePick(projectId: string, input: { itemId: string; planKey: string; quantity: number; unit: string;
  note: string; seenRevision: number; seenAnswerId?: string | null; traces: ItemTracesSeen }): Promise<TracePickRetainOutcome> {
  const refused = (message: string): TracePickRetainOutcome => ({ kind: "refused", message });
  try {
    const item = await readEntryChoice(projectId, input.itemId);
    if (!item) return refused(READ_FAILED);
    const facts = factsOf(item, input.planKey);
    const destination = entryDestination({ target: item.target, plans: item.entryPlans!, wholeEligible: false, wholeEntry: null },
      input.planKey);
    if (!destination) return refused(facts.refusal ?? "La saisie de ce poste a changé : rien n’est retenu.");
    const answerNow = destination.target.answers[0]?.answerId.toLowerCase() ?? null;
    if (input.seenAnswerId && answerNow !== input.seenAnswerId.toLowerCase()) return { kind: "answerChanged", facts };
    if (destination.target.entryRevision !== input.seenRevision) return { kind: "entryChanged", facts };
    const [command] = groupEntryCommands([{ destination, quantity: input.quantity, unit: input.unit }],
      { category: "documented_calculation", note: input.note });
    const result = await sendItemReviewCommand(projectId, { ...command!, traces_seen: input.traces });
    if (result.applied.some((row) => row.itemId.toLowerCase() === input.itemId.toLowerCase())) return { kind: "applied" };
    const skipped = result.skipped.find((row) => row.itemId.toLowerCase() === input.itemId.toLowerCase());
    return refused(skipped ? ITEM_INELIGIBILITY_LABELS[skipped.reason] : NOT_WRITTEN);
  } catch (caught) {
    if (isTakeoffApiError(caught) && caught.code === "TAKEOFF_ITEM_REVIEW_TRACES_CHANGED") return { kind: "tracesChanged" };
    // The entry changed between the read and the write (the database compared its revision): read as it is now.
    if (isTakeoffApiError(caught) && caught.code === "TAKEOFF_ITEM_REVIEW_STALE") {
      const facts = await readTracePickEntry(projectId, input.itemId, input.planKey, true);
      if (facts.revision !== input.seenRevision) return { kind: "entryChanged", facts };
    }
    return refused(caught instanceof Error && caught.message ? caught.message : NOT_WRITTEN);
  }
}
