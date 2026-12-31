import { describe, expect, it } from "vitest";
import { reconcileBriefQuestions } from "./brief-questions";
import { buildDecisionReview, type BriefDecision } from "./brief-decisions";

const doc = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const second = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const subject = "Limiter le chiffrage au lot PLB.";
const decision: BriefDecision = { id: second, subject, reason: "Plomberie uniquement.", status: "validated", source: doc };
const effect = { id: second, target: "scope", effect: "Plomberie uniquement.", conflict: null };
const prior = { assumptions: [subject], vigilancePoints: [],
  sources: [{ blockKey: "assumptions" as const, entryIndex: 0, sourceDocumentId: doc, sourceFileName: "A.pdf", rationale: null }] };
const question = (text: string, sameAs: string | null = "A1", source = doc) => ({ text, sourceDocumentIds: [source], sameAs });
const repeat = question("Chiffrer la plomberie.", second);

describe("brief refresh questions", () => {
  it("reuses the open wording, merges citations before indexing and does not mutate prior data", () => {
    const next = reconcileBriefQuestions({ assumptions: [question("Chiffrer la plomberie."), question(subject, null, second)],
      vigilancePoints: [] }, prior);
    expect(next.assumptions).toEqual([{ text: subject, sourceDocumentIds: [doc, second] }]);
    expect(prior.sources).toHaveLength(1);
  });

  it.each(["validated", "rejected"] as const)("retains a %s decision and its reason without asking again", status => {
    const review = buildDecisionReview([{ ...decision, status }], [effect]);
    const next = reconcileBriefQuestions({ assumptions: [repeat, question(subject, null)], vigilancePoints: [] }, prior, review);
    expect(next.assumptions).toEqual([]);
    expect(review.items).toMatchObject([{ ...decision, status }]);
  });

  it("preserves contradictory information, a fresh technical check and a new source", () => {
    const review = buildDecisionReview([decision], [effect]);
    const next = reconcileBriefQuestions({ assumptions: [question("Chiffrer la plomberie.", second, second)],
      vigilancePoints: [question(subject, second)] }, prior, review);
    expect(next.assumptions[0].sourceDocumentIds).toEqual([second]);
    expect(next.vigilancePoints[0].text).toBe(subject);
    for (const effects of [[], [{ ...effect, conflict: "Contradiction avec le plan révisé." }]]) {
      const current = reconcileBriefQuestions({ assumptions: [repeat], vigilancePoints: [] }, prior,
        buildDecisionReview([decision], effects));
      expect(current.assumptions[0].text).toBe(repeat.text);
    }
  });

  it("does not ask an answered check again once it left the brief, unless a new source brings it", () => {
    const review = buildDecisionReview([decision], [effect]);
    const ask = (source: string) => reconcileBriefQuestions({ assumptions: [], vigilancePoints: [question(subject, null, source)] },
      { ...prior, assumptions: [], sources: [] }, review).vigilancePoints;
    expect(ask(doc)).toEqual([]);
    expect(ask(second)).toEqual([{ text: subject, sourceDocumentIds: [second] }]);
  });

  it.each([
    [subject, "Exclure la plomberie."], [subject, "Chiffrer la ventilation."],
    ["Confirmer la gaine R+2.", "Confirmer la gaine R-2."],
    ["Confirmer DN50 en zone A.", "Confirmer DN50 en zone B."],
    ["Vérifier la chute PVC.", "Vérifier la chute fonte."],
    ["Confirmer le lot chauffage.", "Ne pas confirmer le lot chauffage."],
  ])("ignores a bad link from %s to %s", (old, text) => {
    const next = reconcileBriefQuestions({ assumptions: [question(text)], vigilancePoints: [] }, { ...prior, assumptions: [old] });
    expect(next.assumptions.map(item => item.text)).toEqual([text]);
  });
});
