import { z } from "zod";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { itemTableSectionTitleSchema } from "@/lib/takeoff/item-table-contracts";
import { labelExcerpt } from "@/lib/takeoff/label-excerpt";
import { sheetDimensions } from "@/lib/takeoff/sheet-dimension";
import { UUID_PATTERN } from "@/lib/value-guards";

const id = z.string().regex(UUID_PATTERN);
export const filterInput = z.strictObject({
  section: z.string().trim().pipe(itemTableSectionTitleSchema).optional().describe("Nom du lot. Incompatible avec la portée affaire ou vue."),
  portee: z.enum(["affaire", "lot", "vue"]).optional().describe("Affaire efface les filtres. Lot exige section. Vue conserve le périmètre affiché."),
  tri: z.enum(["liste", "ecart_pct"]).optional().describe("ecart_pct classe tous les écarts par pourcentage absolu décroissant, puis ceux sans pourcentage."),
  curseur: id.optional().describe("Pour poursuivre la même lecture, passer uniquement le curseur suivant."),
}).refine(({ portee, section, curseur, tri }) => curseur ? !portee && !section && !tri
  : portee === "lot" ? !!section : !portee || !section);

export const proofInput = z.strictObject({
  poste: id.describe("Référence du poste renvoyée par le dernier filtrer_ecarts_metre."),
  debut: z.int().nonnegative().optional().describe("Position suivante renvoyée par cette lecture des preuves."),
});
export const openInput = proofInput.omit({ debut: true }).extend({
  preuve: id.optional().describe("Référence de feuille fournie par lister_preuves_poste. Sans elle, ouvre la preuve habituelle."),
});

export const cut = (value: string, length: number) => Array.from(value).slice(0, length).join("");
export const fits = (value: object) => JSON.stringify(value).length <= 1_500;
export const stale = { erreur: "Cette référence n’est plus valable. Relancez filtrer_ecarts_metre puis relisez les preuves du poste." };

export type ProofTarget = { itemId: string; answerId: string; answerRevision: string; page: number; planKey: string; jobId: string };
export type PageProofs = { proofPlanNames?: Record<string, string>; proofPlanRevisions?: Record<string, string> };

/** Quantities are the raw observations behind « mesuré ». Never add a candidate, an alternative or a second copy of a page total. */
export function listProofs(poste: string, line: ItemTableResponseLine, plans: PageProofs, start: number, targets: Map<string, ProofTarget>) {
  const dimensions = sheetDimensions(line);
  const observations = line.readings.flatMap(({ answer, planKey, planName }) => !answer ? [] :
    answer.observations.map(observation => ({ answer, planKey, planName, observation })));
  if (start > observations.length) return { erreur: "Position de preuve inconnue." };
  const result = {
    poste, mesure: line.observed?.quantity ?? null, unite: line.observed?.unit ?? null,
    partiel: line.observed?.partial ?? true, total: observations.length, suivant: null as number | null,
    preuves: [] as object[],
  };
  for (let i = start; i < observations.length; i++) {
    const { answer, planKey, planName, observation: obs } = observations[i];
    const { answerId } = answer;
    const page = obs.page;
    const name = plans.proofPlanNames ? plans.proofPlanNames[answerId] : planName;
    const indice = plans.proofPlanRevisions?.[answerId];
    const known = [...targets].find(([, t]) => t.itemId === line.itemId && t.answerId === answerId &&
      t.answerRevision === answer.revision && t.page === page);
    const proof = page === null ? null : known?.[0] ?? crypto.randomUUID();
    result.preuves.push({
      preuve: proof, plan: name ? labelExcerpt(name, 80) : null, indice: indice ? cut(indice, 32) : null, page,
      role: obs.role === "contribution" ? "contribution" : obs.role === "candidate" ? "indice" : "alternative",
      quantite: obs.quantity, unite: cut(obs.unit, 32), exclue: obs.row?.isExcluded ?? false,
      traceVectoriel: Boolean(obs.vectorItemId),
      ...(obs.role === "contribution" && !obs.row?.isExcluded &&
        dimensions.some(d => d.answerId === answerId && d.revision === answer.revision && d.page === page) && { coteAVerifier: true }),
    });
    result.suivant = i + 1 < observations.length ? i + 1 : null;
    if (!fits(result)) {
      result.preuves.pop();
      result.suivant = i;
      if (!result.preuves.length) return { erreur: "Cette preuve dépasse la taille autorisée." };
      break;
    }
    if (proof && page !== null) targets.set(proof, {
      itemId: line.itemId, answerId, answerRevision: answer.revision, page, planKey, jobId: answer.jobId,
    });
  }
  return result;
}
