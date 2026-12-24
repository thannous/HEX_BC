import { z } from "zod";

import { requireLevelCProofs, TakeoffExchangeSchema, TakeoffItemSchema } from "./schemas";
import type { TakeoffExchange } from "./types";

// Private field of a measurement made with the estimator's classification context. Do not overload
// category (it participates in technical rules) or change the strict exchange consumed by the quote.
export const classifiedExchange = TakeoffExchangeSchema.safeExtend({
  outline_questions: z.array(z.strictObject({
    work: z.string(), page: z.int().positive(), question: z.string(), zone: z.string().nullable(),
    outline_section: z.string().nullable(), category: z.string().nullable().optional(),
  })).nullable().optional(),
  items: z.array(TakeoffItemSchema.extend({ outline_section: z.string().nullable().optional(),
    outline_question: z.string().nullable().optional(), outline_zone: z.string().nullable().optional() })),
}).superRefine((payload, ctx) => {
  // A detailed reading owes its proofs whatever level its answer declares; the exchange already checks a declared C.
  if (payload.metadata.level !== "C") requireLevelCProofs(payload, ctx);
});

export type UnmeasuredQuestion = NonNullable<z.infer<typeof classifiedExchange>["outline_questions"]>[number];

export function extractUnmeasured(exchange: TakeoffExchange, included: Set<string>) {
  const raw = exchange as z.infer<typeof classifiedExchange>;
  const questions = raw.outline_questions ?? [];
  delete raw.outline_questions;
  return questions.map(q => ({ ...q, outline_section: q.outline_section && included.has(q.outline_section) ? q.outline_section : null }));
}

type ClassifiedItem = (typeof classifiedExchange)["_output"]["items"][number];
export function questionOf(item: ClassifiedItem) {
  return { question: item.outline_question ?? undefined, zone: item.outline_zone ?? undefined };
}
export function validateSuggestions(exchange: TakeoffExchange, included: Set<string>) {
  for (const item of exchange.items as ClassifiedItem[]) {
    if (!included.size) delete item.outline_section;
    else if (!item.outline_section || !included.has(item.outline_section)) item.outline_section = null;
  }
}

export function suggestionOf(item: ClassifiedItem) {
  return item.outline_section;
}

/** At this point page remapping, uncertainty filtering and deduplication are complete. */
export function separateSuggestions(exchange: TakeoffExchange) {
  return (exchange.items as ClassifiedItem[]).map(item => {
    const key = item.outline_section;
    delete item.outline_section;
    delete item.outline_question;
    delete item.outline_zone;
    return key;
  });
}
