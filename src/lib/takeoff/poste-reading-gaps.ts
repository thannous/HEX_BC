import { z } from "zod";
import { asRecord } from "@/lib/value-guards";
import {
  type PosteExchangeCall, PosteExchangeAnswerSchema, PosteExchangeOutputSchema, posteExchangeOutputMaxBytes,
} from "./poste-exchange";
import type { PosteFragmentReading } from "./poste-exchange-merge";

/** Preserve the strict provider contract. Discard an invalid line only if it can be
 * assigned to one requested key. Never salvage an ambiguous response or oversized envelope. */
export function posteReadingSchema(call: PosteExchangeCall) {
  const maximum = posteExchangeOutputMaxBytes(call.itemIdByKey.size, call.manifest.page_scope.pages.length);
  return z.preprocess(value => {
    const body = asRecord(value);
    if (!Array.isArray(body?.responses) || body.responses.length > call.itemIdByKey.size) return value;
    const seen = new Set<string>();
    for (const row of body.responses) {
      const answer = asRecord(row);
      const key = answer?.post_id;
      if (typeof key !== "string" || !call.itemIdByKey.has(key) || seen.has(key)) return value;
      const outside = (page: unknown) => typeof page !== "number" || !call.manifest.page_scope.pages.includes(page);
      if (Array.isArray(answer?.searched_pages) && answer.searched_pages.some(outside)) return value;
      if (Array.isArray(answer?.observations) && answer.observations.some(observation =>
        outside(asRecord(observation)?.page))) return value;
      seen.add(key);
    }
    const valid = body.responses.filter(row => PosteExchangeAnswerSchema.safeParse(row).success);
    if (valid.length === body.responses.length || Buffer.byteLength(JSON.stringify(value)) > maximum) return value;
    return { ...body, responses: valid };
  }, PosteExchangeOutputSchema);
}

/** Unread pages belong to this item alone. Keep any genuine observations as candidates.
 * The worker reason is the durable signal read by takeoff_poste_holds. */
export function markPosteGaps(call: PosteExchangeCall, fragment: PosteFragmentReading, gaps: Map<string, number[]>,
  originalPage: (localPage: number) => number) {
  for (const [key, pages] of gaps) {
    const itemId = call.itemIdByKey.get(key)!;
    const prior = fragment.answers.find(answer => answer.itemId === itemId);
    const reason = prior ? "Lecture partielle de cet ouvrage." : "Aucune réponse exploitable pour cet ouvrage.";
    const decision = {
      outcome: "uncertain" as const, reasonCode: "AMBIGUOUS_INDICATION" as const,
      reasonText: reason,
      incompletePages: pages.map(originalPage),
    };
    if (prior) Object.assign(prior, decision);
    else fragment.answers.push({ itemId, ...decision, searchedPages: [], observations: [] });
  }
}
