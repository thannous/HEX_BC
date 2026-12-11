import { z } from "zod";
import { MATERIAL_CODES, NETWORK_CODES } from "@/lib/takeoff/trade-keys";

export const pipeProposalTool = {
  name: "proposer_trace_conduite",
  description:
    "Recherche sur la page affichée des conduites portant un DN imprimé et prépare un tracé à vérifier avec ses preuves. Le chiffreur choisit le tronçon sur le plan. Aucune quantité enregistrée.",
  input: z.strictObject({
    dn: z.number().int().min(1).max(5000),
    network: z.enum(NETWORK_CODES).optional().describe("Réseau si explicitement demandé."),
    entre_reperes: z.literal(true).optional().describe("Inviter le chiffreur à pointer A et B pour délimiter le parcours."),
  }),
};
export const pipeSheetSchema = z.uuid();
export const pipeProposalWorkflowSchema = z.strictObject({
  kind: z.literal("pipe_trace_proposal"),
  sheet: pipeSheetSchema,
  search: pipeProposalTool.input,
});
export type PipeProposalWorkflow = z.infer<typeof pipeProposalWorkflowSchema>;

/** Only structured facts about the displayed selection leave the reader when screen context is shared.
 * Proof text, bounding boxes and PDF bytes stay in the browser. The keys expire on a change of sheet or selection. */
export const pipeReadingSchema = z.strictObject({
  sheet: pipeSheetSchema, selection: z.uuid(), page: z.int().positive(),
  dn_demande: z.int().positive().nullable(), dn_lu: z.number().finite().positive(), reseau: z.enum(NETWORK_CODES),
  materiau: z.enum(MATERIAL_CODES).nullable(), calorifuge_indique: z.boolean(),
  longueur_en_plan_m: z.number().finite().nonnegative().nullable(),
  reperes: z.int().min(1).max(240), choix_requis: z.boolean(),
  etat: z.enum(["propose", "applique", "quantite_retenue"]),
});
export type PipeReading = z.infer<typeof pipeReadingSchema>;
export const pipeFeedbackSchema = z.union([pipeReadingSchema, z.strictObject({
  sheet: pipeSheetSchema, page: z.int().positive(), etat: z.enum(["recherche", "pointage", "sans_proposition", "lecture_interrompue"]),
})]);
export type PipeFeedback = z.infer<typeof pipeFeedbackSchema>;
export function pipeFeedbackText(etat: "recherche" | "pointage" | "sans_proposition" | "lecture_interrompue") {
  return { recherche: "Recherche des repères sur le plan…", pointage: "Pointez le départ et l’arrivée sur la conduite.",
    sans_proposition: "Aucun tronçon suffisamment justifié sur cette page.", lecture_interrompue: "Lecture interrompue. Relancez la recherche sur le plan." }[etat];
}

export const readPipeTool = {
  name: "lire_trace_conduite", description: "Lit le tronçon actuellement sélectionné, le DN demandé et lu, sa longueur projetée, son état et son nombre de repères.",
  input: z.strictObject({}),
};
export const pipeActionTool = {
  name: "examiner_trace_conduite", description: "Ouvre sur le tronçon lu une preuve numérotée, son cadrage, le pointage A–B, le choix du poste ou le brouillon de chiffrage. Le chiffreur confirme sur le plan.",
  input: z.strictObject({
    selection: z.uuid(), action: z.enum(["repere", "troncon", "delimitation", "application", "retention", "chiffrage"]),
    repere: z.int().min(1).max(240).optional().describe("Numéro du repère, à partir de 1, pour l’action repere."),
    barre_m: z.number().positive().max(1000).optional().describe("Longueur de barre en mètres explicitement donnée par le chiffreur pour le chiffrage."),
  }),
};
export type PipeAction = z.infer<typeof pipeActionTool.input>;
export const pipeActionWorkflowSchema = z.strictObject({ kind: z.literal("pipe_trace_action"), sheet: pipeSheetSchema, command: pipeActionTool.input });
export type PipeActionWorkflow = z.infer<typeof pipeActionWorkflowSchema>;
