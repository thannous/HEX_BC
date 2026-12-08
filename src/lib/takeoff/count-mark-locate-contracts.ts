import { z } from "zod";

import { takeoffResponseCountSchema as count, takeoffResponseUuidSchema as uuid } from "@/lib/takeoff/response-contracts";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";

/**
 * « Situer sur le plan » (POST /api/affaires/{projectId}/takeoff/count-marks/locate): the free label proposals of an answer
 * read before the analysis recorded them (count-mark-labels.ts), once per answer.
 */
export const countMarksLocateRequestSchema = z.object({
  answerId: uuid.describe("Réponse (poste compté lu sur un plan) dont les observations sont situées."),
}).strict();
export type CountMarksLocateRequest = z.infer<typeof countMarksLocateRequestSchema>;

export const countMarksLocateResultSchema = z.object({
  answerId: uuid,
  already: z.boolean().describe("La réponse avait déjà ses propositions de libellés : rien n’a été écrit."),
  located: count.describe("Observations comptées dont un libellé cité a été trouvé sur leur page."),
  unlocated: count.describe("Observations comptées dont aucun libellé cité n’a été trouvé (page scannée, terme absent)."),
  marks: count.describe("Repères proposés sur les libellés trouvés (éléments situés), à vérifier."),
  unread: count.describe("Pages des observations dont le dessin n’a pas pu être lu pour y chercher (extraction en échec ou trop longue, "
    + "page scannée, calque masqué) : à part des termes cités absents d’une page lue. 0 pour une réponse déjà située."),
}).strict();
export type CountMarksLocateResult = z.infer<typeof countMarksLocateResultSchema>;

/** The status line of the result, as the proof section says it. */
export function describeCountMarksLocate(result: Pick<CountMarksLocateResult, "marks" | "unread">) {
  if (result.marks === 0) {
    return result.unread > 0 ? "Le plan n’a pas pu être lu pour situer les éléments."
      : "Aucun élément situé : les termes cités n’ont pas été trouvés sur le plan";
  }
  const situated = result.marks === 1 ? "1 élément situé" : `${result.marks} éléments situés`;
  if (result.unread === 0) return situated;
  return `${situated} · ${result.unread === 1 ? "1 page n’a pas pu être lue" : `${result.unread} pages n’ont pas pu être lues`}`;
}

type PublishedLikeObservation = {
  ordinal?: number;
  role: string;
  source?: string | null;
  page: number | null;
  method: string | null;
  unit: string | null;
  evidence: string | null;
  confidence: number | null;
};

/**
 * The observations of an answer the locator reads: a measured answer of a poste counted in pieces, each contribution of the
 * model's reading on a page, counted (`symbol_count`, or a quantity in pieces), with its evidence. Its ordinal is its place
 * in its answer, from 1. The one rule of every layer (the proof's button, the route, a reading's job, and the database's
 * public.locate_takeoff_answer_count_marks): a poste counted in pieces is one whose sealed unit counts pieces
 * (private.takeoff_count_unit_counts, the marks' own rule of a count); a poste without a unit is not, whatever its
 * observations count, so nothing offers what the command would refuse.
 */
export function locatableObservations(answer: { outcome: string; observations: readonly PublishedLikeObservation[] },
  expectedUnit: string | null): Array<{ ordinal: number; page: number; evidence: string; confidence: number | null }> {
  if (answer.outcome !== "measured") return [];
  if (!isTakeoffCountUnit(expectedUnit)) return [];
  return answer.observations.flatMap((observation, index) => {
    const counted = observation.method === "symbol_count" || isTakeoffCountUnit(observation.unit);
    if (observation.role !== "contribution" || (observation.source ?? "model") !== "model" || observation.page === null
      || !observation.evidence?.trim() || !counted) return [];
    return [{ ordinal: observation.ordinal ?? index + 1, page: observation.page, evidence: observation.evidence,
      confidence: observation.confidence }];
  });
}
