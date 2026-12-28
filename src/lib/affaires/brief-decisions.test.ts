import { describe, expect, it } from "vitest";
import { buildDecisionReview, decisionReviewSchema, proposeInstruction, selectEffects } from "./brief-decisions";

const first = { id: "99999999-9999-4999-8999-999999999999", status: "validated" as const,
  subject: "Cuisine", reason: "Confirmé à la réunion.", source: null };
const second = { ...first, id: "88888888-8888-4888-8888-888888888888" };
const effect = { id: first.id, target: "scope", effect: "Inclure la cuisine.", conflict: null };
const another = { ...effect, id: second.id };

describe("consolidation des décisions", () => {
  it("preserves a full-length effect, conflict and human answer on review", () => {
    const proposal = { ...effect, effect: "é".repeat(750), conflict: "à".repeat(750) };
    const review = decisionReviewSchema.parse(buildDecisionReview([first], [proposal]));
    expect(review.items).toEqual([{ ...first, ...proposal, target: "record" }]);
    expect(selectEffects(review, [first.id])).toBeNull();
    expect(decisionReviewSchema.safeParse({
      ...review, items: [{ ...review.items[0], conflict: proposal.conflict + "!" }],
    }).success).toBe(false);
  });
  it.each([undefined, [effect], [another, another], [effect, { ...effect, id: "77777777-7777-4777-8777-777777777777" }]])(
    "keeps complete original answers on incomplete or duplicate output %#", effects => {
      const decisions = [first, { ...second, reason: "a".repeat(900) }];
      const review = decisionReviewSchema.parse(buildDecisionReview(decisions, effects));
      expect(review.method).toBe("manual");
      expect(review.items.map(item => item.reason)).toEqual(decisions.map(item => item.reason));
      expect(selectEffects(review, [second.id])).toBeNull();
    });
  it("uses identities, never array order, and treats rejected or conflicting effects as history", () => {
    const review = buildDecisionReview([first, { ...second, status: "rejected" }],
      [another, { ...effect, conflict: "Voir la nouvelle coupe." }]);
    expect(review.items[0].conflict).toBe("Voir la nouvelle coupe.");
    expect(review.items.map(item => item.target)).toEqual(["record", "record"]);
    expect(selectEffects(review, [second.id])).toBeNull();
    expect(selectEffects(review, [])).toEqual([]);
  });
  it("keeps all reasons and deduplicates whole instructions, never substrings", () => {
    const review = buildDecisionReview([first, second], [another, effect]);
    expect(review.items.map(item => item.target)).toEqual(["scope", "record"]);
    expect(proposeInstruction("Ne pas inclure la cuisine.", review.items)).toBe("Ne pas inclure la cuisine.\nInclure la cuisine.");
    expect(proposeInstruction("Inclure la cuisine.", review.items)).toBe("Inclure la cuisine.");
  });
});
