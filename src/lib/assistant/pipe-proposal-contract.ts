import { z } from "zod";
import { NETWORK_CODES } from "@/lib/takeoff/trade-keys";

export const pipeProposalTool = {
  name: "proposer_trace_conduite",
  description:
    "Recherche sur la page affichée des conduites portant un DN imprimé et prépare un tracé à vérifier avec ses preuves. Le chiffreur choisit le tronçon sur le plan. Aucune quantité enregistrée.",
  input: z.strictObject({
    dn: z.number().int().min(1).max(5000),
    network: z.enum(NETWORK_CODES).optional().describe("Réseau si explicitement demandé."),
  }),
};
export const pipeSheetSchema = z.uuid();
export const pipeProposalWorkflowSchema = z.strictObject({
  kind: z.literal("pipe_trace_proposal"),
  sheet: pipeSheetSchema,
  search: pipeProposalTool.input,
});
export type PipeProposalWorkflow = z.infer<typeof pipeProposalWorkflowSchema>;
