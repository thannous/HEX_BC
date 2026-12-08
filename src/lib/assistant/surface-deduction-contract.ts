import { z } from "zod";

import {
  SURFACE_DEDUCTION_LIMITS,
  surfaceOutlineSchema,
  surfacePointSchema,
} from "@/lib/takeoff/surface-deduction-contracts";

/**
 * Surface deduction proposals on the selected measured surface, declared once for the integrated assistant (text),
 * browser WebMCP, and connected desktop agents (`tools/mcp/mergeone.mjs`).
 * Nothing here writes to the database: proposing only finds a closed outline and opens it as an editable draft on
 * screen, which the estimator adjusts and saves explicitly.
 */

export const surfaceDeductionReadTool = {
  name: "lire_surface_metre",
  description:
    "Lit la surface sélectionnée sur la feuille retenue, son indice et ses quantités brute et nette avant toute proposition. Ne modifie rien.",
  input: z.strictObject({}),
};

export const surfaceDeductionProposeTool = {
  name: "proposer_deduction_metre",
  description:
    "Cherche un contour autour du point indiqué sur la surface affichée et le place en brouillon sur le dessin. Renvoie la surface nette proposée. N’enregistre rien : le chiffreur corrige et valide lui-même ce brouillon à l’écran.",
  input: z.strictObject({
    surface: z.uuid().describe("Identifiant renvoyé par lire_surface_metre."),
    feuille: z.uuid().describe("Identifiant de la feuille renvoyé par lire_surface_metre."),
    point_m: surfacePointSchema.describe("Point dans la zone, [x, y] en mètres depuis le coin supérieur gauche."),
    motif: z.string().trim().min(1).max(SURFACE_DEDUCTION_LIMITS.reason),
  }),
};

/** What the open plan viewer reports to the integrated assistant when a measured surface of a retained sheet is selected. */
export const surfaceDeductionSurfaceRequestSchema = z.strictObject({
  jobId: z.uuid(),
  pageId: z.uuid(),
  itemId: z.uuid(),
  hasDraft: z.boolean().optional(),
});
export type SurfaceDeductionSurfaceRequest = z.infer<typeof surfaceDeductionSurfaceRequestSchema>;

/** What the integrated assistant publishes to open an editable deduction draft on the selected surface. Never saves. */
export const surfaceDeductionWorkflowSchema = z.strictObject({
  kind: z.literal("surface_deduction_proposal"),
  jobId: z.uuid(),
  pageId: z.uuid(),
  itemId: z.uuid(),
  reason: z.string().trim().min(1).max(SURFACE_DEDUCTION_LIMITS.reason),
  outline: surfaceOutlineSchema,
  /** The deductions' revision the outline was measured against: the viewer drops a proposal made on another one. */
  revision: z.number().int().min(0).max(2_147_483_647),
  proposedNetM2: z.number().nonnegative().nullable(),
});
export type SurfaceDeductionWorkflow = z.infer<typeof surfaceDeductionWorkflowSchema>;
