import { z } from "zod";

import {
  ROOM_OUTLINE_LIMITS,
  roomOutlineOverlapSchema,
  roomOutlinePointSchema,
  roomOutlinePolygonSchema,
} from "@/lib/takeoff/room-outline-contracts";

/**
 * Room outline proposals on the displayed plan sheet, declared once for the integrated assistant (text & voice),
 * browser WebMCP, and connected desktop agents (`tools/mcp/mergeone.mjs`).
 * Nothing here writes to the database: proposing only prepares an editable draft on screen, which the estimator
 * adjusts and validates explicitly.
 */

export const roomOutlineSheetReadTool = {
  name: "lire_feuille_pieces",
  description:
    "Lit l’identité de la feuille de plan affichée, ses dimensions en mètres, son échelle, les pièces/surfaces déjà mesurées sur cette feuille et l’éventuel brouillon de contour en cours. Ne modifie rien.",
  input: z.strictObject({}),
};

export const roomOutlineProposeTool = {
  name: "proposer_contour_piece",
  description:
    "Propose le contour d’une pièce en brouillon sur la feuille affichée, à partir soit d’un point [x, y] en mètres (détection du contour vectoriel fermé), soit d’un polygone fermé contour_m en mètres. Renvoie la surface proposée et les chevauchements éventuels. N’enregistre rien : le chiffreur ajuste et valide le brouillon à l’écran.",
  input: z.strictObject({
    feuille: z.uuid().describe("Identifiant de la feuille renvoyé par lire_feuille_pieces."),
    designation: z
      .string()
      .trim()
      .min(1)
      .max(ROOM_OUTLINE_LIMITS.designation)
      .describe("Nom ou libellé de la pièce (ex. « Bureau 102 » ou « Bureau 102 — LVT-1 »)."),
    point_m: roomOutlinePointSchema
      .optional()
      .describe("Point dans la pièce, [x, y] en mètres depuis le coin supérieur gauche, pour détecter automatiquement un contour vectoriel fermé."),
    contour_m: roomOutlinePolygonSchema
      .optional()
      .describe("Polygone fermé explicite [[x, y], ...] en mètres depuis le coin supérieur gauche (3 à 96 sommets), si aucun point_m n’est fourni."),
    finition: z
      .string()
      .trim()
      .min(1)
      .max(ROOM_OUTLINE_LIMITS.finishTag)
      .optional()
      .describe("Code ou repère de finition facultatif (ex. « LVT-1 »)."),
    note: z
      .string()
      .trim()
      .min(1)
      .max(ROOM_OUTLINE_LIMITS.note)
      .optional()
      .describe("Remarque ou point à vérifier par le chiffreur."),
  }),
};

/** What the open plan viewer reports to the integrated assistant when a retained, editable sheet is painted. */
export const roomOutlineSheetRequestSchema = z.strictObject({
  jobId: z.uuid(),
  pageId: z.uuid(),
  hasDraft: z.boolean().optional(),
});
export type RoomOutlineSheetRequest = z.infer<typeof roomOutlineSheetRequestSchema>;

/** What the integrated assistant publishes to open an editable room outline draft in the viewer. Never saves. */
export const roomOutlineWorkflowSchema = z.strictObject({
  kind: z.literal("room_outline_proposal"),
  jobId: z.uuid(),
  pageId: z.uuid(),
  designation: z.string().trim().min(1).max(ROOM_OUTLINE_LIMITS.designation),
  finishTag: z.string().trim().min(1).max(ROOM_OUTLINE_LIMITS.finishTag).nullable(),
  note: z.string().trim().min(1).max(ROOM_OUTLINE_LIMITS.note).nullable(),
  outline: roomOutlinePolygonSchema,
  areaM2: z.number().positive(),
  overlaps: z.array(roomOutlineOverlapSchema),
  overlapM2: z.number().nonnegative(),
});
export type RoomOutlineWorkflow = z.infer<typeof roomOutlineWorkflowSchema>;
