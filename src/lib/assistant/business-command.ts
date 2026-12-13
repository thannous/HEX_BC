import { z } from "zod";

export const businessActions = {
  ouvrir_affaire: "Ouvrir l’affaire",
  ouvrir_plans: "Ouvrir les plans",
  ouvrir_prix: "Ouvrir les prix fournisseurs",
  ouvrir_metre: "Ouvrir les métrés",
  ouvrir_devis: "Ouvrir le devis",
  lire_total_devis: "Lire les totaux du devis",
  menu_ligne: "Ouvrir les actions de la ligne",
  simuler_prix: "Simuler l’offre applicable la moins chère",
  verifier_ecarts: "Vérifier les écarts à la DPGF",
  preparer_mesure: "Vérifier la mesure avant de la retenir",
  proposer_dpgf: "Préparer la quantité DPGF",
} as const;

export type BusinessAction = keyof typeof businessActions;
const text = z.string().trim().min(1).max(160);
export const businessCommandSchema = z.strictObject({
  action: z.enum(Object.keys(businessActions) as [BusinessAction, ...BusinessAction[]]),
  affaire: text.nullable().optional(),
  version: z.number().int().positive().max(999999).nullable().optional(),
  libelle: text.nullable().optional(),
  lot: text.nullable().optional(),
  ecartAVerifier: z.boolean().optional(),
});
export type BusinessCommand = z.infer<typeof businessCommandSchema>;

/** Only the client supplies these hints. The server verifies all of them as untrusted input. */
export const businessScopeSchema = z.strictObject({
  projectId: z.uuid().optional(), versionId: z.uuid().optional(), lineId: z.uuid().optional(), itemId: z.uuid().optional(),
});
export type BusinessScope = z.infer<typeof businessScopeSchema>;

export const businessCommandTool = {
  name: "preparer_action_metier",
  description: "Pour la ligne nommée, utiliser directement simuler_prix (offre applicable la moins chère et total HT du devis simulé) ou preparer_mesure (poste, plan et confirmation du mesuré). Inutile de lancer une tournée. Depuis toute page, peut aussi lire les totaux, ouvrir les plans, l’affaire, les métrés, les prix, le devis ou le menu d’une ligne, filtrer ses écarts et proposer la quantité DPGF. Affaire par nom ou référence exacte, version par numéro, libellé complet et lot si connus. Un changement de page est proposé au membre. Aucune écriture. Utilise seulement les montants renvoyés par le moteur, sans les recalculer.",
  input: businessCommandSchema,
};

export function destinationForAction(action: BusinessAction) {
  switch (action) {
    case "ouvrir_affaire": return "affaire";
    case "ouvrir_plans": return "plans";
    case "ouvrir_prix": return "prix";
    case "ouvrir_metre": case "verifier_ecarts": case "preparer_mesure": case "proposer_dpgf": return "metre";
    default: return "devis";
  }
}

/** Stable across serialization and ordering of the same frozen answers. */
export function businessItemRevision(target: import("@/lib/takeoff/item-table").ItemReviewTarget) {
  return JSON.stringify([target.itemId, target.entryRevision, target.verticalRevision ?? 0,
    target.answers.map(row => [row.answerId, row.answerRevision, row.decisionRevision, row.entryRevision, row.marksRevision ?? 0])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])))]);
}
