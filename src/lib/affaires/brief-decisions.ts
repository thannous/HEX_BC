import { BRIEF_POINT_MAX_LENGTH } from "./brief-limits.ts";
import { z } from "zod";

// This is the entire exchange between the register and the brief. Source facts
// come only from the locked snapshot. The model can suggest an effect, never a status.
export const briefDecisionSchema = z.strictObject({
  id: z.string().uuid(),
  subject: z.string().min(1),
  status: z.enum(["validated", "rejected"]),
  reason: z.string().min(1),
  source: z.string().uuid().nullable(),
  proofs: z.array(z.string().uuid()).optional(),
});
export type BriefDecision = z.infer<typeof briefDecisionSchema>;

export const effectSchema = z.strictObject({
  id: z.string().uuid(),
  target: z.enum(["scope", "takeoff", "estimate", "submission", "record"]),
  effect: z.string().trim().min(1).max(BRIEF_POINT_MAX_LENGTH),
  conflict: z.string().trim().min(1).max(BRIEF_POINT_MAX_LENGTH).nullable(),
});
const reviewedItem = briefDecisionSchema.extend(effectSchema.shape);
export const decisionReviewSchema = z.strictObject({
  method: z.enum(["ai", "manual"]),
  items: z.array(reviewedItem),
  accepted: z.array(z.string().uuid()).optional(),
});
export type DecisionReview = z.infer<typeof decisionReviewSchema>;
export type DecisionItem = DecisionReview["items"][number];

/** The review of the register's decisions waits for an answer: the scope section cannot be validated before it. */
export function decisionsPending(draft: { decisionReview?: DecisionReview } | null | undefined) {
  return Boolean(draft?.decisionReview && !draft.decisionReview.accepted);
}

/** The scope the pricing notes propose, once it differs from the saved instruction. */
export function pendingScopeProposal(draft: { pricingScopeProposal?: string; scopeInstruction?: { text: string } }) {
  return draft.pricingScopeProposal !== draft.scopeInstruction?.text ? draft.pricingScopeProposal : undefined;
}

export function buildDecisionReview(decisions: BriefDecision[], effects: unknown): DecisionReview {
  const result = z.array(effectSchema).safeParse(effects);
  const byId = new Map(result.data?.map(item => [item.id, item]));
  const complete = byId.size === decisions.length && result.data?.length === decisions.length &&
    decisions.every(item => byId.has(item.id));
  const seen = new Set<string>();
  const items = decisions.map(decision => {
    const proposal = complete ? byId.get(decision.id) : undefined;
    const key = proposal && proposal.target + ":" + proposal.effect.toLocaleLowerCase("fr");
    const usable = proposal && key && decision.status === "validated" && !proposal.conflict && !seen.has(key);
    if (usable) seen.add(key);
    return {
      ...decision,
      effect: proposal?.effect ?? "Relecture manuelle nécessaire.",
      target: usable ? proposal.target : "record" as const,
      conflict: proposal?.conflict ?? null,
    };
  });
  return { method: complete ? "ai" : "manual", items };
}

export function canRetain(item: DecisionItem) {
  return item.status === "validated" && !item.conflict && item.target !== "record";
}

export function updatesInstruction(item: DecisionItem) {
  return item.target === "scope" || item.target === "takeoff";
}

export function selectEffects(review: DecisionReview, selection: string[]) {
  const ids = new Set(selection);
  const selected = review.items.filter(item => canRetain(item) && ids.has(item.id));
  return selected.length === ids.size && ids.size === selection.length ? selected : null;
}

export function proposeInstruction(current: string, selected: DecisionItem[]) {
  const parts = [current.trim()];
  const normalize = (line: string) => line.trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");
  const existing = new Set(current.split("\n").map(normalize));
  for (const { effect } of selected.filter(updatesInstruction)) {
    if (!existing.has(normalize(effect))) parts.push(effect);
    existing.add(normalize(effect));
  }
  return parts.filter(Boolean).join("\n");
}
