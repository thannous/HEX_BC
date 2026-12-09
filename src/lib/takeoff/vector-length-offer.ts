import { CONFIDENCE_DOUBT_LABELS } from "./confidence-doubts";
import type { ItemAnswerView } from "./item-table";
import { handMeasureOf, quantityInUnit } from "./plan-traces/hand-measures";
import { toUnitToken } from "./units";

/**
 * « Retenir cette longueur » (Détail du poste): the one length of the plan's vector reading a length poste may retain in
 * one tap, through the hand measures' own entry (« Calcul documenté »), confirmed there like any entry.
 *
 * Offered only where the reading leaves no choice to make:
 * - the plan's answer is uncertain (a vector reading alone is never a measure: VECTOR_ONLY) and complete (no page
 *   unreadable, no reading left out);
 * - its one observation is one vector length (a network or its insulation, in metres, on one page, with its geometry):
 *   the merge attached it because its network (and sub-network), material and size match the poste's words;
 * - the answer's candidate value is that length: the merge suggests a vector reading only when no other poste of the
 *   plan claims it (poste-exchange-merge.ts findCandidate).
 * Two lengths (two groups, or one group on two pages), a reading another poste shares, a model's reading beside it, or a
 * unit the hand measures do not serve: nothing in one tap; the observations stay listed as before. Neither for a vector
 * line excluded, set apart from the pipe tracés or corrected since (vectorLineStillSays). A length below the tenant's
 * confidence threshold, or whose line records a doubt (confidence-doubts.ts), is shown with its doubts, never in one tap.
 */
export type VectorLengthOffer = {
  observationId: string;
  /** The vector item of the job its geometry is stored with (the vector pages' `takeoff_item_id`). */
  vectorItemId: string;
  page: number;
  /** The length in the poste's own unit, to two decimals, as the entry starts with it. */
  quantity: number;
  unit: string;
  /** The length as the reading stored it, in metres: the vector line must still say it (vectorLengthCheck). */
  metres: number;
  /** How the reading measured it (« Lecture vectorielle : 3 tronçons d’axe, échelle 1/50. »), for the entry's note. */
  evidence: string | null;
  /** Why the length is not retained in one tap although it is the plan's only one (its confidence): shown instead. */
  doubts: string[];
};

/** What the window says of a length whose confidence is below the tenant's threshold. */
export const VECTOR_LENGTH_LOW_CONFIDENCE = "Confiance de la lecture sous le seuil de l’entreprise.";

const VECTOR_LENGTH_UNITS = new Set(["m", "ml"]);

export function vectorLengthOffer(answer: ItemAnswerView | null | undefined, expectedUnit: string | null | undefined): VectorLengthOffer | null {
  if (!answer || answer.outcome !== "uncertain" || !answer.candidate || !answer.uncertainty || answer.uncertainty.partial
    || answer.uncertainty.planUnavailable) return null;
  if (handMeasureOf(expectedUnit) !== "length" || !expectedUnit) return null;
  if (answer.observations.length !== 1) return null;
  const run = answer.observations[0]!;
  const vectorItemId = run.vectorItemId ?? run.takeoffItemId;
  if (run.method !== "vector_reading" || run.role !== "candidate" || run.page === null || !vectorItemId
    || !VECTOR_LENGTH_UNITS.has(toUnitToken(run.unit)) || !(run.quantity > 0)) return null;
  if (!VECTOR_LENGTH_UNITS.has(toUnitToken(answer.candidate.unit)) || Math.abs(answer.candidate.quantity - run.quantity) > 0.0005) return null;
  const quantity = quantityInUnit(run.quantity, expectedUnit);
  if (quantity === null || !(quantity > 0)) return null;
  return { observationId: run.observationId, vectorItemId, page: run.page, quantity, unit: expectedUnit.trim(), metres: run.quantity,
    evidence: run.evidence, doubts: run.lowConfidence ? [VECTOR_LENGTH_LOW_CONFIDENCE] : [] };
}

/** The vector line of the offer as the vector pages give it now (VectorLengthRetain reads them). */
export type VectorLineNow = {
  is_excluded?: boolean; pipe_trace_excluded?: true; current_quantity?: { quantity: number; unit: string }; confidence_doubts?: readonly string[];
};

/**
 * Whether the line still says the length the answer holds: included, not set apart from the pipe tracés, its quantity
 * unchanged by a review (in metres, to the centimetre). A line excluded or corrected since is no longer the plan's
 * length: nothing is offered for it.
 */
export function vectorLineStillSays(offer: Pick<VectorLengthOffer, "metres">, line: VectorLineNow) {
  const current = line.current_quantity;
  return line.is_excluded === false && !line.pipe_trace_excluded && current !== undefined
    && VECTOR_LENGTH_UNITS.has(toUnitToken(current.unit)) && Math.abs(current.quantity - offer.metres) < 0.005;
}

/** The doubts of the line as the window reads them (confidence-doubts.ts labels), in their order. */
export function vectorLineDoubts(line: VectorLineNow) {
  return (line.confidence_doubts ?? []).flatMap((code) => code in CONFIDENCE_DOUBT_LABELS
    ? [CONFIDENCE_DOUBT_LABELS[code as keyof typeof CONFIDENCE_DOUBT_LABELS]] : []);
}

/** The entry's note is stored up to this many characters (hand-measures.ts NOTE_MAX). */
const NOTE_MAX = 500;

/**
 * The note the entry starts with: what was retained (the run's label as the plan prints it, its page) and how the reading
 * measured it. The member may change it before confirming.
 */
export function vectorLengthNote(offer: Pick<VectorLengthOffer, "page" | "evidence">, label: string | null) {
  const head = `Longueur du tracé vectoriel retenue sur le plan : ${label ? `${label}, ` : ""}page ${offer.page}.`;
  const full = offer.evidence ? `${head} ${offer.evidence.trim()}` : head;
  if (full.length <= NOTE_MAX) return full;
  return head.length <= NOTE_MAX ? head : `Longueur du tracé vectoriel retenue sur le plan : page ${offer.page}.`;
}
