import { z } from "zod";

/**
 * A suggested treatment for one CCTP requirement still to arbitrate (TI-743). It is shown on the assistant's card and
 * may preselect the coverage review's own form; nothing here decides or writes anything.
 */

/** The treatment and the candidate line must both reach this probability for the card to preselect them. */
export const CCTP_PRESELECTION_THRESHOLD = 0.8;

/** The closed list a suggestion chooses from: the review's treatments, « unresolved » meaning « À arbitrer ». */
export const cctpSuggestedTreatmentSchema = z.enum(["priced", "included", "excluded", "other_lot", "provisional", "unresolved"]);
export type CctpSuggestedTreatment = z.infer<typeof cctpSuggestedTreatmentSchema>;
/** Treatments that cover a requirement through a line of the estimate. */
export const CCTP_LINE_TREATMENTS: readonly CctpSuggestedTreatment[] = ["priced", "included"];

export const cctpTreatmentLabels: Record<CctpSuggestedTreatment, string> = {
  priced: "Chiffré", included: "Inclus ailleurs", excluded: "Exclu", other_lot: "Autre lot", provisional: "Provisoire",
  unresolved: "À arbitrer",
};

const probability = z.number().finite().min(0).max(1);
export const cctpSuggestionSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("suggested"),
    /** The proposed treatment first, then the next two by probability, each as Decisions returned it. */
    treatments: z.array(z.strictObject({ treatment: cctpSuggestedTreatmentSchema, probability })).min(1).max(3),
    /** The candidate line of a « Chiffré » or « Inclus ailleurs » proposal, when Decisions named one. */
    line: z.strictObject({ id: z.uuid(), title: z.string().max(200), probability }).nullable(),
    preselection: z.boolean(),
    /** Why the candidate line was not asked, in one sentence. */
    note: z.string().max(300).nullable(),
  }),
  z.strictObject({
    status: z.literal("none"), reason: z.string().max(300),
    /** Decisions failed: the member may ask again by an explicit gesture, never automatically. */
    retry: z.literal(true).optional(),
  }),
]);
export type CctpSuggestion = z.infer<typeof cctpSuggestionSchema>;

/**
 * Whether a suggestion may preselect the review: a real treatment at the threshold and, for one that covers through
 * a line, a named line at the threshold too.
 */
export function cctpPreselection(treatment: { treatment: CctpSuggestedTreatment; probability: number },
  line: { probability: number } | null) {
  if (treatment.treatment === "unresolved" || treatment.probability < CCTP_PRESELECTION_THRESHOLD) return false;
  return !CCTP_LINE_TREATMENTS.includes(treatment.treatment) || (line !== null && line.probability >= CCTP_PRESELECTION_THRESHOLD);
}

/** The coverage review's page on one requirement, with the preselected treatment and proposed line when given. */
export function cctpRequirementHref(versionId: string, requirementId: string, proposal?: {
  treatment: Exclude<CctpSuggestedTreatment, "unresolved">; lineId?: string | null;
}) {
  const query = new URLSearchParams({ requirementId });
  if (proposal) {
    query.set("treatment", proposal.treatment);
    if (proposal.lineId) {
      query.set("targetKind", "line");
      query.set("targetId", proposal.lineId);
    }
  }
  return `/dashboard/estimates/${versionId}/source-review/requirements?${query}`;
}

/** The link of a card's « Arbitrer dans la revue »: the suggestion's proposal only when it preselects. */
export function cctpArbitrationHref(versionId: string, requirementId: string, suggestion: CctpSuggestion | null) {
  if (suggestion?.status !== "suggested" || !suggestion.preselection) return cctpRequirementHref(versionId, requirementId);
  const [first] = suggestion.treatments;
  if (first.treatment === "unresolved") return cctpRequirementHref(versionId, requirementId);
  return cctpRequirementHref(versionId, requirementId, {
    treatment: first.treatment,
    lineId: CCTP_LINE_TREATMENTS.includes(first.treatment) ? suggestion.line?.id : null,
  });
}
