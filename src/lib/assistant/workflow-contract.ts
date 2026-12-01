import { z } from "zod";

import { MATERIAL_REQUEST_QUANTITY_MAX } from "@/lib/material-requests/contracts";

import { assistantPageSchema, type AssistantPage } from "./page-context";
import type { AssistantSessionContext } from "./session-context";

export const selectedEstimateLineTool = {
  name: "lire_ligne_selectionnee",
  description: "Lit le calcul enregistré de la seule ligne actuellement sélectionnée dans le devis ouvert.",
  input: z.strictObject({}),
};

const citationSchema = z.strictObject({
  copyId: z.uuid(),
  page: z.number().int().min(1).max(200),
  excerpt: z.string().max(500),
  /** The kept copy's file name, as the coverage review shows it. */
  fileName: z.string().max(180).nullable(),
});
/** One page of the open estimate's CCTP requirements still to arbitrate (current treatment « Non arbitré »). */
export const assistantCctpReportSchema = z.strictObject({
  items: z.array(z.strictObject({
    id: z.uuid(), prescription: z.string().max(600), citation: citationSchema.nullable(),
  })).max(10),
  nextAfterId: z.uuid().nullable(),
  /** The coverage review's write rule for this member: the screen offers arbitration only with it. */
  canDecide: z.boolean(),
});
export type AssistantCctpReport = z.infer<typeof assistantCctpReportSchema>;

export const assistantCctpReviewTool = {
  name: "revoir_exigences_cctp",
  description: "Liste les exigences du CCTP encore à arbitrer (traitement « Non arbitré ») pour le devis ouvert. Ouvre la première citation consultable si l’utilisateur le demande.",
  input: z.strictObject({
    ouvrirPremiere: z.boolean().optional().describe("Vrai seulement si l’utilisateur demande d’ouvrir une citation."),
    apres: z.uuid().optional().describe("Curseur nextAfterId d’une lecture précédente, pour les exigences suivantes."),
  }),
};

const draftFields = z.strictObject({
  productType: z.string().trim().min(1).max(200),
  quantity: z.number().positive().max(MATERIAL_REQUEST_QUANTITY_MAX).multipleOf(0.001),
  unit: z.string().trim().min(1).max(20).nullable(),
  dimension: z.string().trim().min(1).max(80).nullable(),
  neededOn: z.iso.date().nullable(),
  sourceText: z.string().trim().min(1).max(2_000).nullable(),
});

export const assistantMaterialDraftTool = {
  name: "preparer_demande_materiel",
  description: "Prépare l’aperçu modifiable d’une nouvelle demande de matériel dans l’affaire ouverte. Demande une précision en cas de doute ou de correction.",
  input: draftFields.omit({ sourceText: true }).partial().extend({
    intention: z.enum(["nouvelle_demande", "correction", "a_preciser"]),
    sourceText: draftFields.shape.sourceText.optional().describe("Texte exact de la demande, s’il est disponible."),
  }),
};

export const assistantMaterialSubmitSchema = draftFields.omit({ sourceText: true }).extend({
  id: z.uuid(), projectId: z.uuid(), technicianId: z.uuid(),
});

const cctpWorkflowSchema = z.strictObject({
  kind: z.literal("cctp"),
  versionId: z.uuid(),
  report: assistantCctpReportSchema,
  openFirst: z.boolean(),
  /** A requirement of the report whose citation opens first (a card's link), instead of the first one. */
  focus: z.uuid().optional(),
});
const materialWorkflowSchema = z.strictObject({
  kind: z.literal("material"),
  projectId: z.uuid(),
  fields: draftFields,
});
export const assistantWorkflowSchema = z.discriminatedUnion("kind", [cctpWorkflowSchema, materialWorkflowSchema]);

export type AssistantCctpReview = z.infer<typeof cctpWorkflowSchema>;
export type AssistantCctpCitation = z.infer<typeof citationSchema>;
export type AssistantMaterialDraft = z.infer<typeof materialWorkflowSchema>;
export type AssistantWorkflow = z.infer<typeof assistantWorkflowSchema>;

/**
 * What the page tools may work on from a page: its open estimate, and the affaire whose new material request the page
 * can draft (the affaire's page or its material requests, not one request). One rule for WebMCP, the voice and the
 * written assistant; the server applies it to the context it checked, never to the page's word.
 */
export function assistantWorkflowScope(context: AssistantSessionContext, page: AssistantPage | undefined) {
  const screen = context.kind === "project" ? context.screen : null;
  return {
    versionId: context.kind === "estimate" ? context.versionId
      : screen?.screen === "estimate_editor" ? screen.versionId : undefined,
    materialProjectId: context.kind === "materials" ? page === "materials" && !context.requestId ? context.projectId : undefined
      : context.kind === "project" && page === "project" && screen?.screen === "affaire" ? context.projectId : undefined,
  };
}

/** What a question carries from its page, by voice or in writing. The server checks each against the conversation. */
export const assistantPageRequestSchema = z.object({
  page: assistantPageSchema.optional(),
  selectedLineId: z.uuid().nullable().optional(),
  materialDraftOnPage: z.boolean().optional(),
});

export function prepareAssistantMaterialFields(input: z.infer<typeof assistantMaterialDraftTool.input>, transcript?: string) {
  if (input.intention !== "nouvelle_demande") return {
    message: "S’agit-il d’une nouvelle demande ou d’une correction ? Vous pouvez corriger un brouillon depuis sa fiche.",
  };
  if (!input.productType || input.quantity === undefined) return {
    message: "Quel article voulez-vous demander et en quelle quantité ?",
  };
  return {
    fields: draftFields.parse({
      productType: input.productType, quantity: input.quantity, unit: input.unit ?? null,
      dimension: input.dimension ?? null, neededOn: input.neededOn ?? null,
      sourceText: transcript?.trim().slice(0, 2_000) || input.sourceText || null,
    }),
  };
}
