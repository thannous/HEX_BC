import { z } from "zod";

import { symbolAreaSchema } from "@/lib/takeoff/count-marks-symbol-contracts";

/**
 * Symbol count proposals on the counting sheet shown, declared once for the integrated assistant (text), browser
 * WebMCP, and connected desktop agents (`tools/mcp/mergeone.mjs`).
 * Nothing here writes to the database: proposing only frames the example symbol as an editable draft on screen. The
 * search, which records the marks it finds as proposals to review, starts only on the estimator's « Rechercher les occurrences ».
 */

/** The largest side of an example's frame, as a share of the page: the screen refuses a larger one. */
export const COUNT_SYMBOL_EXAMPLE_MAX_SIDE = 0.35;

const exampleBoxSchema = symbolAreaSchema.shape.box.refine(
  ({ x0, y0, x1, y1 }) => x1 - x0 <= COUNT_SYMBOL_EXAMPLE_MAX_SIDE && y1 - y0 <= COUNT_SYMBOL_EXAMPLE_MAX_SIDE,
);

export const countSymbolSheetReadTool = {
  name: "lire_feuille_comptage",
  description:
    "Lit l’identité de la feuille et du poste à compter affichés, et l’exemple de symbole déjà encadré lorsqu’il est sur cette feuille. Ne modifie rien.",
  input: z.strictObject({}),
};

export const countSymbolProposeTool = {
  name: "proposer_reperes_metre",
  description:
    "Encadre en brouillon, sur la feuille de comptage affichée, le symbole d’exemple à rechercher. Ne lance pas la recherche et n’enregistre rien : le chiffreur vérifie le cadre puis clique lui-même sur « Rechercher les occurrences » (« Relancer la recherche » après une recherche précédente) ; les repères trouvés restent à vérifier dans la revue des repères.",
  input: z.strictObject({
    poste: z.uuid().describe("Identifiant du poste renvoyé par lire_feuille_comptage."),
    reponse: z.uuid().describe("Identifiant de la réponse renvoyé par lire_feuille_comptage."),
    page: symbolAreaSchema.shape.page,
    exemple: z.strictObject({
      cadre: exampleBoxSchema.describe("Rectangle serré autour d’un seul symbole de la page, coordonnées [0,1] depuis le haut gauche (35 % de la page au plus par côté)."),
      equipement: z.boolean().optional().describe("Vrai uniquement si ce symbole d’exemple est lui-même un équipement à compter."),
    }),
  }),
};

const exampleSchema = z.strictObject({
  box: symbolAreaSchema.shape.box,
  isEquipment: z.literal(true).optional(),
});

/** What the counting sheet reports to the integrated assistant: the item, its reading and page, and the example framed there. */
export const countSymbolSheetRequestSchema = z.strictObject({
  itemId: z.uuid(),
  answerId: z.uuid(),
  page: symbolAreaSchema.shape.page,
  example: exampleSchema.nullable().optional(),
});
export type CountSymbolSheetRequest = z.infer<typeof countSymbolSheetRequestSchema>;

/** What the integrated assistant publishes to frame an example symbol on the counting sheet. Never searches nor saves. */
export const countSymbolWorkflowSchema = z.strictObject({
  kind: z.literal("count_symbol_proposal"),
  projectId: z.uuid(),
  itemId: z.uuid(),
  answerId: z.uuid(),
  page: symbolAreaSchema.shape.page,
  box: exampleBoxSchema,
  isEquipment: z.boolean(),
});
export type CountSymbolWorkflow = z.infer<typeof countSymbolWorkflowSchema>;
