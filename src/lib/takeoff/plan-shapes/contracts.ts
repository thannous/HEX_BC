import { z } from "zod";

import { planTraceCommandPageSchema } from "@/lib/takeoff/plan-traces/api-contracts";
import { planTracePageSchema } from "@/lib/takeoff/plan-traces/contracts";
import {
  takeoffResponseCountSchema as count,
  takeoffResponseTimestampSchema as timestamp,
  takeoffResponseUuidSchema as uuid,
} from "@/lib/takeoff/response-contracts";

/**
 * Shapes on a plan: a circle, a diamond or a rectangle an estimator poses on a page of a plan to mark what they mean to
 * measure or create as a poste, with a short label, linked to a poste then, later, or never (« à rattacher »).
 *
 * A shape is a mark, not a measure: it carries no value. It lies on one page of one exact copy of a plan, by its box
 * normalised to [0, 1] on the visible page (after its own /Rotate, from its top-left corner), as the counted marks and the
 * tracés are, so that it means the same place in both plan renderers at any zoom. A circle and a diamond are drawn
 * inscribed in their box. Its colour and weight are the member's own preference on the device, never stored.
 *
 * The route, shared by the server and the screen: GET /api/affaires/{projectId}/takeoff/plan-shapes (the pages of one
 * copy of a plan with their live shapes, and what the member may do) and POST on the same path (the command: up to 50
 * gestures on one page under the revision seen, an intention key). The database decides every gesture again
 * (public.edit_takeoff_plan_shapes).
 */

export const PLAN_SHAPE_KINDS = ["circle", "diamond", "rectangle"] as const;
export type PlanShapeKind = (typeof PLAN_SHAPE_KINDS)[number];

export const PLAN_SHAPE_LIMITS = {
  /** A label names what the shape marks (« Regard EU à créer », « Zone carrelage ») in a line, not a comment. */
  label: 80,
  /** Gestures of one command. */
  gestures: 50,
  /** Live shapes on one page: a dense sheet marked by hand keeps a few dozen; the layer stays a light SVG. */
  shapesPerPage: 300,
} as const;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const page = z.number().int().min(1).max(100_000);
const unit = z.number().finite().min(0).max(1);

/** A shape's box [x0, y0, x1, y1] on the visible page: right of its left, below its top. */
export const planShapeBoxSchema = z.tuple([unit, unit, unit, unit])
  .refine(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0, { message: "Cette forme n’a pas d’étendue sur le plan." });
export type PlanShapeBox = z.infer<typeof planShapeBoxSchema>;

/** A line or paragraph break: a label holds one line (private.takeoff_plan_shape_label_ok refuses the same). */
export const PLAN_SHAPE_LINE_BREAK = /[\n\r\u000b\u000c\u0085\u2028\u2029]/;

/** A label: one line, trimmed, one to 80 characters; null for none. */
export const planShapeLabelSchema = z.string().trim().min(1).max(PLAN_SHAPE_LIMITS.label)
  .refine((value) => !PLAN_SHAPE_LINE_BREAK.test(value), { message: "Le libellé d’une forme tient sur une ligne." })
  .nullable();

// The command (POST).

export const planShapeGestureSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("add"),
    /** Chosen by the client: an add sent again is the same shape. */
    id: uuid,
    kind: z.enum(PLAN_SHAPE_KINDS),
    box: planShapeBoxSchema,
    label: planShapeLabelSchema,
    /** The poste it marks, or null: « à rattacher ». */
    item_id: uuid.nullable(),
  }),
  z.strictObject({ type: z.literal("remove"), id: uuid }),
  /** Link to a poste, to another, or unlink (null). */
  z.strictObject({ type: z.literal("link"), id: uuid, item_id: uuid.nullable() }),
  z.strictObject({ type: z.literal("label"), id: uuid, label: planShapeLabelSchema }),
]);
export type PlanShapeGesture = z.infer<typeof planShapeGestureSchema>;

/** The command: up to 50 gestures in order on one page, under the revision the client saw (0 for a page without shapes). */
export const planShapeCommandSchema = z.strictObject({
  command_version: z.literal(1),
  intent_key: uuid,
  /**
   * The copy shown and its page. On a page already registered, the copy must be the page's own (its file, and its
   * generation when one is named: null names none), or another copy of the same bytes a reading of the affaire sealed or
   * its confirmed preparation names, which is the same plan; any other file is refused (TAKEOFF_SHAPES_PLAN_NOT_FOUND).
   */
  page: planTraceCommandPageSchema,
  seen_revision: z.number().int().min(0).max(999_999),
  gestures: z.array(planShapeGestureSchema).min(1).max(PLAN_SHAPE_LIMITS.gestures),
}).superRefine((command, context) => {
  const adds = command.gestures.flatMap((gesture) => (gesture.type === "add" ? [gesture.id.toLowerCase()] : []));
  if (new Set(adds).size !== adds.length) {
    context.addIssue({ code: "custom", path: ["gestures"], message: "Deux formes ajoutées portent le même identifiant." });
  }
});
export type PlanShapeCommand = z.infer<typeof planShapeCommandSchema>;

export const planShapeEditResultSchema = z.strictObject({
  /** applied: the page's new revision; stale: the revision seen is not the page's (nothing written: reload);
   * replayed: the same intention key with the same content (nothing written again). */
  outcome: z.enum(["applied", "stale", "replayed"]),
  revision: count,
});
export type PlanShapeEditResult = z.infer<typeof planShapeEditResultSchema>;

/** The refusals of the command, each with nothing written, and the French sentence a member reads. */
export const PLAN_SHAPE_EDIT_REFUSALS = {
  TAKEOFF_SHAPES_INVALID: "Les formes envoyées sont illisibles.",
  TAKEOFF_SHAPES_FORBIDDEN: "Vous ne pouvez pas modifier les formes de ce plan dans cette affaire.",
  TAKEOFF_SHAPES_DISABLED: "Le module Métré est désactivé pour cette entreprise : les formes ne peuvent pas être modifiées.",
  TAKEOFF_SHAPES_INTENT_CONFLICT: "Cette modification a déjà été envoyée avec un autre contenu.",
  TAKEOFF_SHAPES_PLAN_NOT_FOUND: "Ce plan n’a été ni lu ni confirmé dans la préparation du métré de cette affaire, ou sa copie a été remplacée : ses formes ne peuvent pas être gardées.",
  TAKEOFF_SHAPES_PAGE_GEOMETRY_CONFLICT: "Ce plan ne correspond plus à la page affichée : rechargez-la.",
  TAKEOFF_SHAPES_ITEM_NOT_FOUND: "Ce poste n’existe pas dans cette affaire.",
  TAKEOFF_SHAPES_ITEM_REMOVED: "Ce poste n’est plus dans la liste : aucune forme ne peut plus lui être rattachée.",
  TAKEOFF_SHAPES_SHAPE_CONFLICT: "Cette forme a déjà été enregistrée avec un autre contenu ou supprimée : rechargez la page.",
  TAKEOFF_SHAPES_SHAPE_NOT_FOUND: "Cette forme n’existe plus sur cette page : rechargez-la.",
  /** Raised for a shape linked to a poste whose plan was sent, and for any change of a shape of such a poste. */
  TAKEOFF_SHAPES_PLAN_SENT: "Ce plan a déjà été envoyé au devis pour ce poste : ses formes ne changent plus.",
  TAKEOFF_SHAPES_LIMIT_EXCEEDED: "Cette page porte déjà 300 formes : supprimez-en avant d’en poser d’autres.",
} as const;
export type PlanShapeEditRefusal = keyof typeof PLAN_SHAPE_EDIT_REFUSALS;

/** The edit refusal a database error names, when it is one of the command's own. */
export function planShapeEditRefusal(message: string | null | undefined): PlanShapeEditRefusal | null {
  const code = message?.trim() ?? "";
  return Object.hasOwn(PLAN_SHAPE_EDIT_REFUSALS, code) ? code as PlanShapeEditRefusal : null;
}

/** Why the member may only look at the shapes: no operator right, or an archived affaire. */
export const PLAN_SHAPE_READ_ONLY_REASONS = ["forbidden", "archived"] as const;
export type PlanShapeReadOnlyReason = (typeof PLAN_SHAPE_READ_ONLY_REASONS)[number];

export const PLAN_SHAPE_READ_ONLY_LABELS: Record<PlanShapeReadOnlyReason, string> = {
  forbidden: "Lecture seule : un opérateur du métré de l’affaire peut poser des formes sur ce plan.",
  archived: "Lecture seule : l’affaire est archivée.",
};

// The view (GET).

/** The query of the reader: the copy of the plan (its logical identity and the digest of its bytes), the poste shown. */
export const planShapesQuerySchema = z.object({
  plan: uuid,
  empreinte: sha256,
  poste: uuid.optional(),
});

export const planShapeViewSchema = z.strictObject({
  id: uuid,
  kind: z.enum(PLAN_SHAPE_KINDS),
  box: z.tuple([unit, unit, unit, unit]),
  label: z.string().nullable(),
  itemId: uuid.nullable(),
  createdBy: uuid,
  createdAt: timestamp,
  changedBy: uuid.nullable(),
  changedAt: timestamp.nullable(),
});
export type PlanShapeView = z.infer<typeof planShapeViewSchema>;

export const planShapesPageViewSchema = z.strictObject({
  page,
  revision: count.describe("Révision des formes de la page, à renvoyer comme seen_revision avec une modification."),
  planFileId: uuid.describe("La copie qui a enregistré la page."),
  planGeneration: z.string().nullable(),
  geometry: planTracePageSchema.shape.geometry.describe("La page telle qu’enregistrée : une commande doit donner la même."),
  shapes: z.array(planShapeViewSchema),
});
export type PlanShapesPageView = z.infer<typeof planShapesPageViewSchema>;

export const planShapesViewSchema = z.strictObject({
  planLogicalId: uuid,
  planContentSha256: sha256,
  itemId: uuid.nullable(),
  pages: z.array(planShapesPageViewSchema),
  sentItemIds: z.array(uuid).describe(
    "Postes dont la quantité sur ce plan a été envoyée au devis, avec ou sans formes : leurs formes ne changent plus et aucune forme ne s’y rattache.",
  ),
  removedItemIds: z.array(uuid).describe("Postes rattachés supprimés de la liste : leurs formes se montrent « à rattacher »."),
  edit: z.strictObject({ allowed: z.boolean(), reason: z.enum(PLAN_SHAPE_READ_ONLY_REASONS).nullable() }),
  viewerId: uuid,
  names: z.record(uuid, z.string()),
  postes: z.record(uuid, z.string())
    .describe("Désignation, dans la liste courante de l’affaire, de chaque poste auquel une forme de cette copie est rattachée."),
});
export type PlanShapesView = z.infer<typeof planShapesViewSchema>;

/**
 * What a poste's screen shows of a page's shapes: those « à rattacher » (no poste, or a poste removed from the list), seen
 * from every poste of the plan, and the poste's own. Another poste's shape stays on that poste. Without a poste shown,
 * every shape.
 */
export function visiblePlanShapes<T extends Pick<PlanShapeView, "itemId">>(shapes: readonly T[], itemId: string | null,
  removedItemIds: readonly string[]): T[] {
  if (!itemId) return [...shapes];
  const shown = itemId.toLowerCase();
  const removed = new Set(removedItemIds.map((id) => id.toLowerCase()));
  return shapes.filter((shape) => {
    const owner = shape.itemId?.toLowerCase() ?? null;
    return owner === null || owner === shown || removed.has(owner);
  });
}
