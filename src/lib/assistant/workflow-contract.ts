import { z } from "zod";

import { MATERIAL_REQUEST_QUANTITY_MAX } from "@/lib/material-requests/contracts";

import { itemTemplateEditorRequestSchema, itemTemplateWorkflowSchema } from "./item-template-contract";
import { assistantPageSchema, type AssistantPage } from "./page-context";
import { pricingRoundWorkflowSchema } from "./pricing-round-contract";
import { countSymbolSheetRequestSchema, countSymbolWorkflowSchema } from "./count-symbol-contract";
import { pipeActionWorkflowSchema, pipeProposalWorkflowSchema, pipeFeedbackSchema, pipeSheetSchema } from "./pipe-proposal-contract";
import { roomOutlineSheetRequestSchema, roomOutlineWorkflowSchema } from "./room-outline-contract";
import { surfaceDeductionSurfaceRequestSchema, surfaceDeductionWorkflowSchema } from "./surface-deduction-contract";
import { takeoffReviewWorkflowSchema } from "./takeoff-review-contract";
import type { AssistantSessionContext } from "./session-context";

export const selectedEstimateLineTool = {
  name: "lire_ligne_selectionnee",
  description: "Lit le calcul enregistré de la ligne sélectionnée : total de vente HT et déboursé selon les droits du membre.",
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

/** TI-744: the lines of one dictated request. The SQL function save_assistant_material_request holds the same cap. */
export const ASSISTANT_MATERIAL_DRAFT_MAX_LINES = 50;

const draftLineFields = z.strictObject({
  productType: z.string().trim().min(1).max(200),
  quantity: z.number().positive().max(MATERIAL_REQUEST_QUANTITY_MAX).multipleOf(0.001),
  unit: z.string().trim().min(1).max(20).nullable(),
  dimension: z.string().trim().min(1).max(80).nullable(),
});
const draftLines = <T extends z.ZodType>(line: T) => z.array(line).min(1).max(ASSISTANT_MATERIAL_DRAFT_MAX_LINES);

export const assistantMaterialDraftTool = {
  name: "preparer_demande_materiel",
  description: "Prépare l’aperçu modifiable d’une nouvelle demande de matériel dans l’affaire ouverte, avec une ligne par article demandé. N’enregistre rien. Demande une précision en cas de doute ou de correction.",
  input: z.strictObject({
    intention: z.enum(["nouvelle_demande", "correction", "a_preciser"]),
    lines: draftLines(z.strictObject({
      productType: draftLineFields.shape.productType.describe("L’article, tel qu’il a été demandé."),
      quantity: draftLineFields.shape.quantity.optional().describe("La quantité demandée. Omise si elle n’a pas été dite."),
      unit: draftLineFields.shape.unit.optional().describe("L’unité dite (u, m, kg…). Omise sinon."),
      dimension: draftLineFields.shape.dimension.optional().describe("La dimension dite (DN 50, 42×1,5…). Omise sinon."),
    })).optional().describe(`Une ligne par article, dans l’ordre de la demande, ${ASSISTANT_MATERIAL_DRAFT_MAX_LINES} au plus.`),
    urgent: z.boolean().optional().describe("Vrai seulement si l’urgence a été dite."),
    neededOn: z.iso.date().nullable().optional().describe("La date de besoin, si elle est certaine."),
    technicianName: z.string().trim().min(1).max(120).optional().describe("Le nom du technicien, tel qu’il a été dit."),
  }),
};

/**
 * Whether a proposed figure was found in the words of the request (`checkDictatedLines`): a quantity or a size not
 * found stays to check until the member marks it checked on screen.
 */
const draftLineCheckSchema = z.strictObject({
  quantity: z.enum(["found", "not_found", "missing"]),
  dimension: z.enum(["found", "not_found", "none"]),
});
const proposedLineSchema = draftLineFields.extend({
  quantity: draftLineFields.shape.quantity.nullable(),
  check: draftLineCheckSchema,
});
export const assistantMaterialProposalSchema = z.strictObject({
  lines: draftLines(proposedLineSchema),
  urgent: z.boolean(),
  neededOn: z.iso.date().nullable(),
  /** Prefilled by `matchDictatedTechnician` among the active technicians the member reads, or none. */
  technicianId: z.uuid().nullable(),
  /** The name as it was said, to tell the member it matched nobody. Never saved. */
  technicianName: z.string().max(120).nullable(),
});

/** What « Enregistrer le brouillon » sends, and what a retry resends under the same `id`. */
export const assistantMaterialSubmitSchema = z.strictObject({
  id: z.uuid(),
  projectId: z.uuid(),
  technicianId: z.uuid().nullable(),
  neededOn: z.iso.date().nullable(),
  urgent: z.boolean(),
  lines: draftLines(draftLineFields),
});

/**
 * TI-744 (corrections): what the card shows of its open draft when a question leaves, by voice or in writing: the card
 * and, in their order, each line's identity and article. Nothing else of the card is sent. A correction comes back
 * with it, and the page applies nothing once what it shows differs (`applyMaterialCorrection`).
 */
/** The bounds of a line in that view: its identity on the card, and its article in UTF-16 units. */
export const ASSISTANT_MATERIAL_DRAFT_VIEW_LINE_ID_MAX = 1_000_000;
export const ASSISTANT_MATERIAL_DRAFT_VIEW_ARTICLE_MAX = 200;
export const assistantMaterialDraftViewSchema = z.strictObject({
  id: z.uuid(),
  lines: z.array(z.strictObject({
    id: z.number().int().min(0).max(ASSISTANT_MATERIAL_DRAFT_VIEW_LINE_ID_MAX),
    productType: z.string().max(ASSISTANT_MATERIAL_DRAFT_VIEW_ARTICLE_MAX),
  })).max(ASSISTANT_MATERIAL_DRAFT_MAX_LINES),
});
export type AssistantMaterialDraftView = z.infer<typeof assistantMaterialDraftViewSchema>;

export const assistantMaterialDraftReadTool = {
  name: "lire_brouillon_materiel",
  description: "Lit les lignes du brouillon de demande de matériel ouvert à l’écran, telles que l’utilisateur les voyait en posant la question : le rang et l’article de chacune.",
  input: z.strictObject({}),
};

/** At most this many operations in one correction: a correction is a few changes said in one sentence. */
export const ASSISTANT_MATERIAL_CORRECTION_MAX_OPERATIONS = 20;

export const assistantMaterialCorrectionTool = {
  name: "corriger_demande_materiel",
  description: "Corrige le brouillon de demande de matériel ouvert à l’écran : modifie, ajoute ou retire des lignes, change la date de besoin, l’urgence ou le technicien. N’enregistre rien.",
  input: z.strictObject({
    operations: z.array(z.strictObject({
      action: z.enum(["modifier", "ajouter", "retirer"]),
      rang: z.number().int().min(1).max(ASSISTANT_MATERIAL_DRAFT_MAX_LINES).optional()
        .describe("Le rang de la ligne visée (1 pour la première), lu par lire_brouillon_materiel. Omis pour ajouter."),
      productType: draftLineFields.shape.productType.optional().describe("Le nouvel article, ou celui de la ligne ajoutée."),
      quantity: draftLineFields.shape.quantity.optional().describe("La quantité dite. Omise si elle n’a pas été dite."),
      unit: draftLineFields.shape.unit.optional().describe("L’unité dite. Omise sinon."),
      dimension: draftLineFields.shape.dimension.optional().describe("La dimension dite. Omise sinon."),
    })).max(ASSISTANT_MATERIAL_CORRECTION_MAX_OPERATIONS).optional().describe("Les changements de lignes, dans l’ordre où ils ont été dits."),
    urgent: z.boolean().optional().describe("La nouvelle urgence, seulement si elle a été dite."),
    neededOn: z.iso.date().nullable().optional().describe("La nouvelle date de besoin, si elle est certaine ; null pour « pas de date »."),
    technicianName: z.string().trim().min(1).max(120).optional().describe("Le nom du technicien, tel qu’il a été dit."),
  }),
};

const correctedCheck = z.enum(["found", "not_found"]);
/** A line's identity in the view the correction was asked from. */
const viewLineId = assistantMaterialDraftViewSchema.shape.lines.element.shape.id;
/**
 * A correction as the server checked it: the lines it aims at, by their identity in the view the page sent, and each
 * figure said with whether it was found in the words of the request. Nothing is saved; the page applies all or nothing.
 */
const materialCorrectionWorkflowSchema = z.strictObject({
  kind: z.literal("material_correction"),
  projectId: z.uuid(),
  /** The draft as the page showed it when the question left. */
  seen: assistantMaterialDraftViewSchema,
  operations: z.array(z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("modify"), lineId: viewLineId,
      productType: draftLineFields.shape.productType.optional(),
      quantity: z.strictObject({ value: draftLineFields.shape.quantity, check: correctedCheck }).optional(),
      unit: draftLineFields.shape.unit.optional(),
      dimension: z.strictObject({ value: draftLineFields.shape.dimension, check: correctedCheck.nullable() }).optional(),
    }),
    z.strictObject({ type: z.literal("add"), line: proposedLineSchema }),
    z.strictObject({ type: z.literal("remove"), lineId: viewLineId }),
  ])).max(ASSISTANT_MATERIAL_CORRECTION_MAX_OPERATIONS),
  urgent: z.boolean().optional(),
  neededOn: z.iso.date().nullable().optional(),
  technicianId: z.uuid().optional(),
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
  draft: assistantMaterialProposalSchema,
});
export const assistantWorkflowSchema = z.discriminatedUnion("kind", [
  cctpWorkflowSchema, materialWorkflowSchema, materialCorrectionWorkflowSchema, takeoffReviewWorkflowSchema,
  pricingRoundWorkflowSchema, pipeProposalWorkflowSchema, pipeActionWorkflowSchema, roomOutlineWorkflowSchema, surfaceDeductionWorkflowSchema, countSymbolWorkflowSchema,
  ...itemTemplateWorkflowSchema.options,
]);

export type AssistantCctpReview = z.infer<typeof cctpWorkflowSchema>;
export type AssistantCctpCitation = z.infer<typeof citationSchema>;
export type AssistantMaterialDraft = z.infer<typeof materialWorkflowSchema>;
export type AssistantMaterialProposal = z.infer<typeof assistantMaterialProposalSchema>;
export type AssistantMaterialSubmit = z.infer<typeof assistantMaterialSubmitSchema>;
export type AssistantMaterialCorrection = z.infer<typeof materialCorrectionWorkflowSchema>;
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

/**
 * Why the page would refuse a new material draft: a draft open on screen, or an earlier save whose outcome is
 * unknown (its request may exist). The page shows the refusal; the model is told the same, and prepares nothing.
 */
export const ASSISTANT_MATERIAL_DRAFT_BLOCKED = {
  open: "Un brouillon de demande de matériel est déjà ouvert à l’écran : l’utilisateur doit le terminer ou l’abandonner avant une nouvelle demande. Rien n’a été préparé.",
  pending: "Un enregistrement précédent de demande de matériel attend à l’écran : l’utilisateur doit retrouver cette demande ou abandonner l’enregistrement avant une nouvelle demande. Rien n’a été préparé.",
} as const;
export type AssistantMaterialDraftBlocked = keyof typeof ASSISTANT_MATERIAL_DRAFT_BLOCKED;

/** What a question carries from its page, by voice or in writing. The server checks each against the conversation. */
export const assistantPageRequestSchema = z.object({
  page: assistantPageSchema.optional(),
  selectedLineId: z.uuid().nullable().optional(),
  materialDraftOnPage: z.boolean().optional(),
  materialDraftBlocked: z.enum(["open", "pending"]).optional(),
  /** The open draft the card shows, when it can be corrected (not while a save is under way or waits). */
  materialDraft: assistantMaterialDraftViewSchema.optional(),
  /** The item whose detail the takeoff page shows (null: none), for the guided review of the gaps. */
  takeoffItemId: z.uuid().nullable().optional(),
  /** Ephemeral identity of the painted sheet, never a document or a storage reference. */
  takeoffPlanRef: z.uuid().optional(),
  /** The retained editable vector sheet the takeoff viewer shows, to propose a room outline draft on it. */
  pipeSheet: pipeSheetSchema.optional(),
  pipeReading: pipeFeedbackSchema.optional(),
  roomOutlineSheet: roomOutlineSheetRequestSchema.optional(),
  /** The measured surface the takeoff viewer has selected on a retained sheet, to propose a deduction draft on it. */
  deductionSurface: surfaceDeductionSurfaceRequestSchema.optional(),
  /** The counting sheet the item detail shows, to frame an example symbol on it. */
  countSymbolSheet: countSymbolSheetRequestSchema.optional(),
  /** The personal template whose editor the templates page shows, to prepare items in (TI-741). */
  itemTemplateEditor: itemTemplateEditorRequestSchema.optional(),
});
