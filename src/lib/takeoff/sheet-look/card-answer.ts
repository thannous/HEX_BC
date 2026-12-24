import { z } from "zod";

import { PIPE_NETWORK_CODES, type PipeNetworkCode } from "@/lib/takeoff/trade-keys";
import { cardAnswerSchema } from "./card-prompt";
import type { CardPen } from "./card-request-server";
import { SHEET_CARD } from "./reader";

/**
 * What MergeOne keeps of a card: the networks proposed, by pen, the pens that surely draw nothing to count, and how the pens
 * asked were answered. A pen that is existing, to remove or out of the lot, a network the plan denies to its pen and an answer
 * less sure than SHEET_CARD.accepted stay the questions they were. So does `nothing_to_count` (a door, but also a pipe of no
 * network of the list, or of a principle diagram): it changes no quantity, a member may confirm it at once.
 */
export const cardResultSchema = z.strictObject({
  schema_version: z.literal(1),
  pens: z.array(z.strictObject({ id: z.string().max(400), network: z.enum(PIPE_NETWORK_CODES) })).max(SHEET_CARD.maxPens),
  nothing_to_count: z.array(z.string().max(400)).max(SHEET_CARD.maxPens),
  /** named + held + nothing_to_count + unsure = asked. */
  counts: z.strictObject({ asked: z.number().int(), named: z.number().int(), held: z.number().int(), nothing_to_count: z.number().int(), unsure: z.number().int() }),
});
export type CardResult = z.infer<typeof cardResultSchema>;

type Verdict = PipeNetworkCode | "held" | "nothing_to_count" | "unsure";
type Said = z.infer<typeof cardAnswerSchema>["stylos"][number];

function verdictOf({ reponse, statut, sur }: Said, networks: CardPen["networks"]): Verdict {
  // The status first: whatever its network, what is not to lay is never proposed. « autre » has none: a wall that is there
  // already is no pipe held, and an existing pipe taken for « autre » is not to be confirmed as nothing.
  if (statut !== "à poser" && statut !== "non dit") return reponse === "autre" ? "unsure" : "held";
  // A sureness out of 0 to 1 (« 95 ») was not written as asked: it proves nothing.
  if (sur < SHEET_CARD.accepted || sur > 1) return "unsure";
  return reponse === "autre" ? "nothing_to_count" : networks.find((network) => network === reponse) ?? "unsure";
}

/** The card's result, or null when the text is no answer to it. A name that was not asked is dropped. */
export function readCardAnswer(text: string, pens: readonly CardPen[]): CardResult | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const answer = cardAnswerSchema.safeParse(value);
  if (!answer.success) return null;
  // A pen without an answer, or with two that differ, is not sure.
  const verdicts = pens.map(({ alias, id, networks }) => {
    const said = new Set(answer.data.stylos.filter(({ g }) => g === alias).map((one) => verdictOf(one, networks)));
    return { id, verdict: said.size === 1 ? [...said][0] : "unsure" as const };
  });
  const named = verdicts.flatMap(({ id, verdict }) => (verdict === "held" || verdict === "nothing_to_count" || verdict === "unsure" ? [] : [{ id, network: verdict }]));
  const nothing = verdicts.filter(({ verdict }) => verdict === "nothing_to_count").map(({ id }) => id);
  const held = verdicts.filter(({ verdict }) => verdict === "held").length;
  return { schema_version: 1, pens: named, nothing_to_count: nothing,
    counts: { asked: pens.length, named: named.length, held, nothing_to_count: nothing.length, unsure: pens.length - named.length - held - nothing.length } };
}
