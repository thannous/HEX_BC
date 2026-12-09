import { z } from "zod";

import {
  PLAN_TRACE_LIMITS,
  planTraceHandScaleSchema,
  planTracePageSchema,
  planTracePointSchema,
  planTraceShapeSchema,
} from "@/lib/takeoff/plan-traces/contracts";
import { handScaleDenominator } from "@/lib/takeoff/plan-traces/scale";
import {
  takeoffResponseCountSchema as count,
  takeoffResponseTimestampSchema as timestamp,
  takeoffResponseUuidSchema as uuid,
} from "@/lib/takeoff/response-contracts";
import { VectorPageRecordSchema } from "@/lib/takeoff/vectors/persistence";

/**
 * The route of the tracés laid by hand on a plan for a poste, shared by the server and the screen:
 * GET /api/affaires/{projectId}/takeoff/plan-traces (the pages of one copy of a plan with their tracés, each tracé's value
 * derived by the server, the totals by poste, and what the member may do) and POST on the same path (the command: up to
 * 50 gestures on one page under the revision seen, an intention key). The database decides every gesture again
 * (public.edit_takeoff_plan_traces). Nothing here states a value: the command carries points, never metres; the view's
 * values are derived from the points, the page's size and the scale it allows (values.ts).
 */

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const page = z.number().int().min(1).max(100_000);

/** The command's own limit; the page's (300 live tracés, 20,000 points) are the database's, PLAN_TRACE_LIMITS. */
export const PLAN_TRACE_COMMAND_GESTURES = 50;

/** The refusals of the command, each with nothing written, and the French sentence a member reads. */
export const PLAN_TRACE_EDIT_REFUSALS = {
  TAKEOFF_TRACES_INVALID: "Les tracés envoyés sont illisibles.",
  TAKEOFF_TRACES_FORBIDDEN: "Vous ne pouvez pas modifier les tracés de cette affaire.",
  TAKEOFF_TRACES_INTENT_CONFLICT: "Cette modification a déjà été envoyée avec un autre contenu.",
  TAKEOFF_TRACES_PLAN_NOT_FOUND: "Ce plan n’a été ni lu ni confirmé dans la préparation du métré de cette affaire, ou sa copie a été remplacée : ses tracés ne peuvent pas être gardés.",
  TAKEOFF_TRACES_PAGE_GEOMETRY_CONFLICT: "Ce plan ne correspond plus à la page affichée : rechargez-la.",
  TAKEOFF_TRACES_ITEM_NOT_FOUND: "Ce poste n’existe pas dans cette affaire.",
  TAKEOFF_TRACES_ITEM_REMOVED: "Ce poste a été supprimé de la liste : ses tracés ne changent plus.",
  TAKEOFF_TRACES_TRACE_CONFLICT: "Ce tracé a déjà été enregistré avec un autre contenu ou supprimé : rechargez la page.",
  TAKEOFF_TRACES_TRACE_NOT_FOUND: "Ce tracé n’existe pas sur cette page.",
  /**
   * Raised for an add or a removal of a tracé whose poste's plan was sent, and for a hand scale posed, replaced or cleared
   * on a page carrying a live tracé of a sent poste (that scale gives its values): one sentence true of all three.
   */
  TAKEOFF_TRACES_PLAN_SENT:
    "Ce plan a déjà été envoyé au devis pour un poste concerné : ses tracés, et l’échelle à la main de leur page, ne changent plus.",
  TAKEOFF_TRACES_LIMIT_EXCEEDED:
    "Cette page porte trop de tracés ou des tracés trop détaillés : supprimez-en ou simplifiez-les.",
  /** The server's own, before the command: a hand scale scale.ts refuses (its sentence is the detail's). */
  TAKEOFF_TRACES_SCALE_REFUSED: "L’échelle posée à la main n’est pas utilisable.",
  /**
   * The server's own, before the command (trace-overlap.ts, D88): a surface, filled from the drawing or traced by hand,
   * over a surface its own poste already measures on the page. Never kept « quand même ».
   */
  TAKEOFF_TRACES_FILL_OVERLAP: "Cette zone recouvre une surface déjà mesurée pour ce poste.",
} as const;
export type PlanTraceEditRefusal = keyof typeof PLAN_TRACE_EDIT_REFUSALS;

/** The edit refusal a database error names, when it is one of the command's own. */
export function planTraceEditRefusal(message: string | null | undefined): PlanTraceEditRefusal | null {
  const code = message?.trim() ?? "";
  return Object.hasOwn(PLAN_TRACE_EDIT_REFUSALS, code) ? code as PlanTraceEditRefusal : null;
}

/** Why the member may only read the tracés shown: no operator right, an archived affaire, or the poste's plan sent. */
export const PLAN_TRACE_READ_ONLY_REASONS = ["forbidden", "archived", "sent"] as const;
export type PlanTraceReadOnlyReason = (typeof PLAN_TRACE_READ_ONLY_REASONS)[number];

export const PLAN_TRACE_READ_ONLY_LABELS: Record<PlanTraceReadOnlyReason, string> = {
  forbidden: "Lecture seule : un opérateur du métré de l’affaire peut tracer sur ce plan.",
  archived: "Lecture seule : l’affaire est archivée.",
  sent: PLAN_TRACE_EDIT_REFUSALS.TAKEOFF_TRACES_PLAN_SENT,
};

// The command (POST).

/** The page a command writes on: the copy of the plan as the detail of the item shows it, the page and its geometry. */
export const planTraceCommandPageSchema = z.strictObject({
  plan_logical_id: uuid,
  plan_file_id: uuid,
  plan_generation: z.string().trim().min(1).max(200).nullable(),
  plan_content_sha256: sha256,
  page,
  geometry: planTracePageSchema.shape.geometry,
}).superRefine((value, context) => {
  // The page descriptor of the foundations, the same one a counted mark's page has.
  const parsed = planTracePageSchema.safeParse({ plan_sha256: value.plan_content_sha256, page: value.page, geometry: value.geometry });
  for (const issue of parsed.error?.issues ?? []) context.addIssue({ code: "custom", path: issue.path, message: issue.message });
});
export type PlanTraceCommandPage = z.infer<typeof planTraceCommandPageSchema>;

const addGestureSchema = z.strictObject({
  type: z.literal("add"),
  /** Chosen by the client: an add sent again is the same tracé. */
  id: uuid,
  item_id: uuid,
  kind: z.enum(["length", "surface"]),
  /** « hand »: laid freehand; « drawing »: snapped on a stroke of the PDF. */
  origin: z.enum(["hand", "drawing"]),
  points: z.array(planTracePointSchema).max(PLAN_TRACE_LIMITS.points),
}).superRefine((gesture, context) => {
  // A length that spans nothing, a surface without area or whose outline crosses itself: refused with its sentence.
  const shape = planTraceShapeSchema.safeParse({ kind: gesture.kind, points: gesture.points });
  for (const issue of shape.error?.issues ?? []) context.addIssue({ code: "custom", path: ["points"], message: issue.message });
});

export const planTraceGestureSchema = z.discriminatedUnion("type", [
  addGestureSchema,
  z.strictObject({ type: z.literal("remove"), id: uuid }),
  planTraceHandScaleSchema.extend({ type: z.literal("set_scale") }),
  z.strictObject({ type: z.literal("clear_scale") }),
]);
export type PlanTraceGesture = z.infer<typeof planTraceGestureSchema>;
export type PlanTraceAddGesture = Extract<PlanTraceGesture, { type: "add" }>;

/**
 * Why a member keeps a tracé that overlaps another poste's (trace-overlap.ts): one of a few words, picked by a chip.
 * The same poste's needs none (a run traced twice is the member's own call).
 */
export const PLAN_TRACE_OVERLAP_REASONS = ["reseau_superpose", "autre_lot", "double_compte_voulu"] as const;
export type PlanTraceOverlapReason = (typeof PLAN_TRACE_OVERLAP_REASONS)[number];
export const PLAN_TRACE_OVERLAP_REASON_LABELS: Record<PlanTraceOverlapReason, string> = {
  reseau_superpose: "Réseau différent superposé",
  autre_lot: "Autre lot",
  double_compte_voulu: "Compté deux fois exprès",
};

/**
 * The command: up to 50 gestures in order on one page, under the revision the client saw (0 for a page without tracés),
 * replayed by its intention key. A hand scale the page's size makes implausible is refused with scale.ts's sentence.
 * `overlaps_accepted`: the adds the member keeps although they overlap a tracé already kept on the page (« Retenir quand
 * même »), each with its reason when another poste is concerned. Read by the server's overlap check only, never sent to
 * the database's command.
 */
export const planTraceCommandSchema = z.strictObject({
  command_version: z.literal(1),
  intent_key: uuid,
  page: planTraceCommandPageSchema,
  seen_revision: z.number().int().min(0).max(999_999),
  gestures: z.array(planTraceGestureSchema).min(1).max(PLAN_TRACE_COMMAND_GESTURES),
  overlaps_accepted: z.array(z.strictObject({ id: uuid, reason: z.enum(PLAN_TRACE_OVERLAP_REASONS).nullable() }))
    .max(PLAN_TRACE_COMMAND_GESTURES).optional(),
}).superRefine((command, context) => {
  const adds = command.gestures.flatMap((gesture) => (gesture.type === "add" ? [gesture.id.toLowerCase()] : []));
  if (new Set(adds).size !== adds.length) {
    context.addIssue({ code: "custom", path: ["gestures"], message: "Deux tracés ajoutés portent le même identifiant." });
  }
  if ((command.overlaps_accepted ?? []).some((accepted) => !adds.includes(accepted.id.toLowerCase()))) {
    context.addIssue({ code: "custom", path: ["overlaps_accepted"], message: "Un chevauchement accepté ne nomme aucun tracé ajouté." });
  }
  const size = { width: command.page.geometry.width, height: command.page.geometry.height };
  command.gestures.forEach((gesture, index) => {
    if (gesture.type !== "set_scale") return;
    const posed = handScaleDenominator(gesture, size);
    if ("sentence" in posed) context.addIssue({ code: "custom", path: ["gestures", index], message: posed.sentence });
  });
});
export type PlanTraceCommand = z.infer<typeof planTraceCommandSchema>;

export const planTraceEditResultSchema = z.strictObject({
  /** applied: the page's new revision; stale: the revision seen is not the page's (nothing written: reload);
   * replayed: the same intention key with the same content (nothing written again); overlap: an add overlaps a tracé
   * kept on the page and the member has not kept it « quand même » (nothing written: `overlaps` says which). */
  outcome: z.enum(["applied", "stale", "replayed", "overlap"]),
  revision: count,
  overlaps: z.array(z.strictObject({
    id: uuid.describe("Le tracé ajouté qui recouvre."),
    with: z.array(z.strictObject({ traceId: uuid, itemId: uuid })).describe("Les tracés déjà retenus qu’il recouvre, et leur poste."),
  })).optional(),
});
export type PlanTraceEditResult = z.infer<typeof planTraceEditResultSchema>;

// The view (GET).

/** The query of the reader: the copy of the plan (its logical identity and the digest of its bytes), the poste shown. */
export const planTracesQuerySchema = z.object({
  plan: uuid,
  empreinte: sha256,
  poste: uuid.optional(),
  // A page of the copy with no tracé yet (« sonde »): its size and its own scale, read before the first tracé.
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  fichier: uuid.optional(),
  geometrie: z.string().max(1000).optional(),
});

const usableScaleSchema = z.strictObject({
  usable: z.literal(true),
  denominator: z.number().finite().positive(),
  provenance: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("page"), status: z.enum(["verified", "calibrated", "format"]) }),
    z.strictObject({ kind: z.literal("zone"), title: z.string() }),
    z.strictObject({ kind: z.literal("hand") }),
  ]),
});

/** A tracé's value as values.ts derives it: metres or square metres with the scale used, or the sentence of a refusal. */
export const planTraceValueSchema = z.union([
  z.strictObject({ measure: z.literal("length"), metres: z.number().finite().nonnegative(), scale: usableScaleSchema }),
  z.strictObject({ measure: z.literal("surface"), squareMetres: z.number().finite().nonnegative(), scale: usableScaleSchema }),
  z.strictObject({ measure: z.enum(["length", "surface"]), refused: z.string() }),
]);

/** A poste's sum of one kind of measure, as sumPlanTraceValues gives it. */
export const planTraceSumSchema = z.union([
  z.strictObject({ measure: z.enum(["length", "surface"]), total: z.number().finite().nonnegative(), counted: count, leftOut: count,
    provenances: z.array(z.string()), mixed: z.boolean(), note: z.string().nullable() }),
  z.strictObject({ refused: z.string() }),
]);

export const planTraceViewSchema = z.strictObject({
  id: uuid,
  itemId: uuid,
  kind: z.enum(["length", "surface"]),
  origin: z.enum(["hand", "drawing"]),
  points: z.array(planTracePointSchema),
  createdBy: uuid,
  createdAt: timestamp,
  value: planTraceValueSchema,
});

export const planTracesPageViewSchema = z.strictObject({
  page,
  revision: count.describe("Révision des tracés de la page, à renvoyer comme seen_revision avec une modification."),
  planFileId: uuid.describe("La copie qui a enregistré la page."),
  planGeneration: z.string().nullable(),
  geometry: planTracePageSchema.shape.geometry.describe("La page telle qu’enregistrée : une commande doit donner la même."),
  size: z.strictObject({ width: z.number().positive(), height: z.number().positive() })
    .describe("La page visible à l’échelle 1, en points."),
  scale: VectorPageRecordSchema.shape.scale.nullable()
    .describe("L’échelle lue de la page sur ces mêmes octets, telle quelle (null sans lecture prouvée sur ces octets)."),
  handScale: planTraceHandScaleSchema.extend({ setBy: uuid, setAt: timestamp }).nullable(),
  readingsSha256: sha256.optional()
    .describe("L’empreinte des lectures vectorielles candidates à l’échelle de la page (chacune avec la tête de ses contrôles "
      + "d’étalonnage), que renvoie une saisie calculée sur ces tracés : les mêmes lectures, la même échelle."),
  traces: z.array(planTraceViewSchema),
});

export const planTracesViewSchema = z.strictObject({
  planLogicalId: uuid,
  planContentSha256: sha256,
  itemId: uuid.nullable(),
  pages: z.array(planTracesPageViewSchema),
  totals: z.array(z.strictObject({ itemId: uuid, length: planTraceSumSchema.nullable(), surface: planTraceSumSchema.nullable() }))
    .describe("Par poste, la somme de ses longueurs et celle de ses surfaces sur toutes les pages de cette copie."),
  sentItemIds: z.array(uuid).describe("Postes dont les tracés sur ce plan sont figés : leur quantité a été envoyée au devis."),
  edit: z.strictObject({ allowed: z.boolean(), reason: z.enum(PLAN_TRACE_READ_ONLY_REASONS).nullable() }),
  viewerId: uuid,
  names: z.record(uuid, z.string()),
  postes: z.record(uuid, z.string())
    .describe("Désignation, dans la liste courante de l’affaire, de chaque poste qui a un tracé sur cette copie."),
  probe: z.strictObject({
    page,
    size: z.strictObject({ width: z.number().positive(), height: z.number().positive() }),
    scale: VectorPageRecordSchema.shape.scale.nullable(),
  }).nullable().optional()
    .describe("La page demandée (page, fichier, geometrie) quand elle n’a encore aucun tracé : sa taille et son échelle lue, sans rien enregistrer."),
});
export type PlanTracesView = z.infer<typeof planTracesViewSchema>;
export type PlanTracesPageView = z.infer<typeof planTracesPageViewSchema>;
