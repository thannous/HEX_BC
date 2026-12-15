import { z } from "zod";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { pipeFeedbackSchema, pipeReadingSchema } from "@/lib/assistant/pipe-proposal-contract";

const error = z.strictObject({ erreur: z.string().min(1) });
const count = z.int().nonnegative();
const message = z.string();
const decision = {
  gestes: z.array(z.string()).optional(),
  retention: z.strictObject({
    quantite: z.number().nullable(), unite: z.string().nullable(), revision: z.string(),
    controles_manuels: z.array(z.string()), justification_requise: z.boolean(),
  }).optional(),
};
const template = z.strictObject({
  titre: z.string(), origine: z.enum(["entreprise", "personnel"]), version: count,
});
const summary = template.extend({ gabarit: z.string(), familles: count, postes: count });
const dpgf = { source: z.literal("DPGF"), quantite: z.number(), unite: z.string(), reference: z.string().nullable() };

export const reviewOutputs = {
  poste_suivant: z.strictObject({ libelle: z.string(), ...decision, position: count.optional(), total: count.optional() }),
  preparer_decision_poste: z.strictObject({ message, ...decision, enregistre: z.literal(false).optional() }),
  proposer_quantite_dpgf: z.union([z.strictObject({ ...dpgf, message }), z.strictObject({ ...dpgf, erreur: message })]),
  lister_gabarits: z.strictObject({ gabarits: z.array(summary), autres: count }),
  lire_gabarit: summary.extend({
    offset: count, prochain_offset: count.nullable(), postes: z.array(z.strictObject({
      famille: z.string(), designation: z.string(), unite: z.string().nullable(), base: z.string().nullable(),
      discriminants: z.record(z.string(), z.string()).optional(), synonymes: z.array(z.string()).optional(), reference: z.string().optional(),
    })),
  }),
  ouvrir_apercu_gabarit: z.strictObject({
    gabarit: template, postes_a_ajouter: count, postes_de_l_affaire_conserves: count, unites_conservees: count,
    sections: z.array(z.strictObject({ titre: z.string(), a_ajouter: count })), sections_non_citees: count, message,
  }),
};

const surface = z.strictObject({
  surface: z.string(), feuille: z.string(), plan: z.string(), page: z.int().positive(), revision: z.string().nullable(),
  surface_brute_m2: z.number(), surface_nette_m2: z.number(),
});
export const surfaceOutputs = {
  lire_surface_metre: surface.extend({ brouillon_en_cours: z.boolean() }),
  proposer_deduction_metre: surface.extend({ surface_nette_proposee_m2: z.number(), etat: z.literal("brouillon_a_valider") }),
};
export const pipeOutputs = {
  proposer_trace_conduite: pipeReadingSchema.pick({
    selection: true, page: true, dn_demande: true, dn_lu: true, reseau: true, reperes: true, longueur_en_plan_m: true,
  }).partial().extend({ recherche_demandee: z.literal(true), troncons: count, message: message.optional() }),
  lire_trace_conduite: z.union([pipeFeedbackSchema, z.strictObject({ message })]),
  examiner_trace_conduite: z.strictObject({ ouvert: z.literal(true) }),
};

/** Validate the same strict schema we publish, including business refusals. Do not echo a malformed payload. */
export function withToolOutputs(tools: WebMcpTool[], schemas: Record<string, z.ZodType<object>>): WebMcpTool[] {
  return tools.map(tool => {
    const schema = z.union([schemas[tool.name], error]);
    return {
      ...tool, outputSchema: z.toJSONSchema(schema),
      async execute(input, context) {
        const result = schema.safeParse(await tool.execute(input, context));
        return result.success ? result.data : { erreur: "Résultat illisible. Relisez la vue du métré." };
      },
    };
  });
}
