import { z } from "zod";

export const topics = [
  "ensembles", "pose", "risques", "offre",
  "contradictions", "achats", "decision",
  "reseaux", "repetitions", "detail",
] as const;
export type Topic = typeof topics[number];

export const guides: Record<Topic, [string, string]> = {
  ensembles: ["Prix des ensembles", "Vérifiez les composants des kits et des rubriques, leurs justificatifs et les doubles emplois possibles."],
  pose: ["Temps de pose", "Comparez les cadences des lignes équivalentes. Simulez une cadence sur une ligne sans modifier le devis."],
  risques: ["Risques prioritaires", "Commencez par les pertes calculables. Les montants à vérifier ne sont pas des pertes certaines."],
  offre: ["Offre client", "Contrôlez les fichiers à remettre par rapport au brouillon enregistré."],
  contradictions: ["Contradictions du DCE", "Rapprochez les prescriptions du CCTP, les libellés de la DPGF et les exclusions. Faites confirmer les écarts."],
  achats: ["Paniers fournisseurs", "Comparez les répartitions proposées pour les lignes couvertes, conditionnement et transport compris si renseignés."],
  decision: ["Effets d’une décision", "Repérez les prestations, heures et clauses à reprendre avant de remettre l’offre."],
  reseaux: ["Parcours des réseaux", "Suivez chaque poste entre les plans et les niveaux. Contrôlez séparément la continuité des verticales."],
  repetitions: ["Étages et zones similaires", "Comparez les relevés feuille par feuille. Les similitudes ne valent pas validation des quantités."],
  detail: ["Sous-détail des tracés", "Préparez les fournitures et la pose à partir des tracés étalonnés. Confirmez chaque raccord et la règle de supportage."],
};

const fee = z.int().min(0).max(100_000_000);
const positive = z.number().positive().max(10000);
export const reviewQuery = z.strictObject({
  theme: z.enum([...topics, "avant_envoi"]),
  recherche: z.string().trim().min(1).max(120).optional(),
  decision: z.string().trim().min(1).max(600).optional(),
  ligne: z.uuid().optional(),
  heuresParUnite: z.number().min(0).max(9999).multipleOf(0.0001).optional(),
  quantite: z.number().min(0).max(999999999.999).multipleOf(0.001).optional(),
  entraxe: positive.min(0.01).optional(),
  barre: positive.min(0.01).optional(),
  calorifuge: z.boolean().optional(),
  reference: z.uuid().optional(),
  conditions: z.array(z.strictObject({
    fournisseur: z.uuid(), portCentimes: fee, francoCentimes: fee.optional(),
    remiseBp: z.int().min(0).max(10000).optional(), indisponible: z.boolean().optional(),
  })).max(40).optional(),
  empreinte: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  debut: z.int().min(0).max(100000).optional(),
});
// Only the member can consult manual measurements in the dialog.
export const agentQuery = reviewQuery.omit({ barre: true, entraxe: true, calorifuge: true }).extend({
  theme: reviewQuery.shape.theme.exclude(["detail"]),
});
export type ReviewQuery = z.infer<typeof reviewQuery>;
export const cardSchema = z.strictObject({
  titre: z.string(), constat: z.string(), niveau: z.enum(["alerte", "controle", "info"]),
  ligne: z.string().optional(), poste: z.string().optional(), exigence: z.string().optional(),
  plan: z.string().optional(), page: z.number().optional(), lecture: z.string().optional(),
  fournisseur: z.string().optional(), verticales: z.boolean().optional(), proposition: z.string().optional(),
  lignes: z.array(z.string()).max(24).optional(), impactHtCentimes: z.int().nonnegative().optional(),
  piece: z.uuid().optional(), copie: z.uuid().optional(), registre: z.uuid().optional(),
});
export type Card = z.infer<typeof cardSchema>;
const summary = z.strictObject({
  numero: z.int(), montantHtCentimes: z.int(), pieces: z.array(z.string()), controles: z.array(z.string()),
  alertes: z.int().nonnegative(), aVerifier: z.int().nonnegative(), informations: z.int().nonnegative(),
});
export type Analysis = { cards: Card[]; notes: string[]; bilan?: z.infer<typeof summary>; sourceRevision?: string };
export const reportSchema = z.strictObject({
  empreinte: z.string(), theme: reviewQuery.shape.theme, version: z.string(), revision: z.string(), devise: z.string(),
  bilan: summary.optional(),
  observations: z.array(cardSchema), total: z.number(), suite: z.number().nullable(), limites: z.array(z.string()),
});
export type Report = z.infer<typeof reportSchema>;
export const toolResult = z.union([reportSchema, z.strictObject({ erreur: z.string() })]);

export function pageOf(analysis: Analysis, query: ReviewQuery, version: string, revision: string, devise: string, empreinte: string): Report {
  const offset = query.debut ?? 0;
  const observations = analysis.cards.slice(offset, offset + 24).map(card => ({
    ...card, titre: card.titre.slice(0, 170),
    constat: card.constat.length > 880 ? card.constat.slice(0, 880) + "…" : card.constat,
  }));
  const next = offset + observations.length;
  return { empreinte, theme: query.theme, version, revision, devise, observations, total: analysis.cards.length,
    suite: next < analysis.cards.length ? next : null, limites: analysis.notes, ...(analysis.bilan && { bilan: analysis.bilan }) };
}

export const reviewDescription = "Analyse le brouillon v3 sans écriture. Pour la revue avant envoi, choisir avant_envoi (prix de vente HT par DN, montants, justificatifs et exigences CCTP). Recouper avec les pièces, le registre et les métrés accessibles. Les autres thèmes sont ensembles (composition et prix), pose (cadences, reference = version émise de l’affaire, ligne + heuresParUnite pour simuler), risques (pertes et oublis), offre (référence à contrôler contre les fichiers client), contradictions (exigences CCTP et devis), achats (paniers, conditions par identifiant fournisseur en centimes et points de base), decision (texte de la décision, ligne + quantite pour simuler avant/après), reseaux (plans et verticales), repetitions (recherche = feuille témoin). Recherche facultative par mots. Pour poursuivre, reprendre suite dans debut et transmettre aussi empreinte. Pour les tracés manuels, orienter le membre vers Sous-détail des tracés dans la revue. N’invente aucun réglage ni condition et ne cumule pas les alertes.";

export const localDetail = "Sous-détail réservé à l’écran. Dans le devis, ouvrez Plus d’actions, Revue du chiffrage, puis Sous-détail des tracés. Les mesures manuelles ne sont pas transmises à l’agent.";
