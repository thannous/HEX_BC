import { BRIEF_POINT_MAX_LENGTH } from "./brief-limits";
import type { AffaireIntakeBriefDraft } from "./intake";
import type { DecisionReview } from "./brief-decisions";

type Question = { text: string; sourceDocumentIds: string[]; sameAs?: string | null };
type Questions = { assumptions: Question[]; vigilancePoints: Question[] };

const key = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

// A model link alone cannot replace a different technical question. Keep signs,
// negations, trades, materials and locations. Only ignore phrasing around the subject.
const framing = new Set("à au aux ce ces cette de des du en et la le les pour un une lot provisoirement retenir limiter confirmer vérifier chiffrage chiffrer".split(" "));
function subject(text: string) {
  return key(text).replace(/\bplb\b/g, "plomberie")
    .replace(/[.,;:?!](?=\s|$)/gu, "").split(" ")
    .filter(word => !framing.has(word)).join(" ");
}

function equivalent(first: string, second: string) {
  if (key(first) === key(second)) return true;
  const topic = subject(first);
  return Boolean(topic) && topic === subject(second);
}

// Resolve references only against the snapshot used for this generation.
// No status, identifier or instruction from the model is persisted.
export function reconcileBriefQuestions(
  current: Questions,
  previous?: Pick<AffaireIntakeBriefDraft, "assumptions" | "vigilancePoints" | "sources">,
  review?: DecisionReview,
): Questions {
  const decisions = review?.items ?? [];
  const byId = new Map(decisions.map(item => [item.id, item.subject]));
  function reconcile(block: keyof Questions, prefix: string) {
    const known = new Map(previous?.[block].map((text, index) => [prefix + (index + 1), text]));
    const retained = new Map<string, Question>();
    for (const row of current[block]) {
      const match = row.sameAs && (known.get(row.sameAs) ?? byId.get(row.sameAs));
      const prior = match && match.length <= BRIEF_POINT_MAX_LENGTH && equivalent(match, row.text) ? match : row.text;
      const index = previous?.[block].findIndex(text => key(text) === key(prior)) ?? -1;
      const previousBlock = block === "assumptions" ? "assumptions" : "vigilance_points";
      const sources = previous?.sources.filter(s => s.blockKey === previousBlock && s.entryIndex === index) ?? [];
      const resolved = decisions.filter(item => key(item.subject) === key(prior));
      const evidence = new Set(sources.map(s => s.sourceDocumentId));
      for (const decision of resolved) {
        if (decision.source) evidence.add(decision.source);
        for (const proof of decision.proofs ?? []) evidence.add(proof);
      }
      const newSource = row.sourceDocumentIds.some(id => !evidence.has(id));
      // A technical check can require its own review even after a decision on
      // an identically worded assumption. Keep conflicts and new evidence visible.
      // Otherwise an answered point is absent from the previous brief because it was answered.
      const currentCheck = block === "vigilancePoints" && index < 0 && previous?.assumptions.some(text => key(text) === key(prior));
      const answered = resolved.length && review?.method === "ai" && !resolved.some(item => item.conflict);
      if (answered && !newSource && !currentCheck) continue;
      const text = resolved.length || index < 0 || newSource ? row.text : prior;
      const existing = retained.get(key(text));
      if (existing) {
        existing.sourceDocumentIds = [...new Set([...existing.sourceDocumentIds, ...row.sourceDocumentIds])];
      } else {
        retained.set(key(text), { text, sourceDocumentIds: [...row.sourceDocumentIds] });
      }
    }
    return [...retained.values()];
  }
  return { assumptions: reconcile("assumptions", "A"), vigilancePoints: reconcile("vigilancePoints", "V") };
}
