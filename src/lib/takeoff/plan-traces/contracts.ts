import { z } from "zod";

import { planTraceShapeProblem } from "@/lib/takeoff/plan-traces/geometry";

/**
 * A tracé: what an estimator draws by hand on one page of one exact revision of a plan — a length (an open polyline), a
 * surface (a closed polygon), an ink stroke (an annotation, no value) or a note (a short text at a point).
 *
 * Coordinates are normalised to [0, 1] on the visible page (its view box after its own /Rotate, from its top-left
 * corner), as the counted marks are (count-marks-view.ts), so that a tracé means the same place in both plan renderers,
 * at any zoom and any canvas size. Nothing here states a value: a length or an area is always derived from the points,
 * the page's size in points and a scale (values.ts, scale.ts).
 */

export const PLAN_TRACE_LIMITS = {
  /**
   * Vertices of a length or a surface. A run followed by hand and simplified at one screen pixel keeps a vertex every
   * few centimetres of paper where it bends and none where it runs straight: the longest followed runs of a dense
   * sheet keep a few hundred. 1,000 leaves room for a winding one while one tracé stays under 30 KB of JSON.
   */
  points: 1_000,
  /**
   * Samples of one ink stroke, simplified at half a pixel: a handwritten « 64 m » keeps 40 to 120; a long underline or
   * a circled area a few hundred. 2,000 holds a scribbled sentence in one stroke.
   */
  inkPoints: 2_000,
  /** A note labels a place of the plan (« Gaine à créer », « Voir CCTP 3.2 »): two lines of a small label, not a comment thread. */
  noteText: 200,
  /**
   * Tracés on one page. A dense plumbing level has 50 to 150 runs worth measuring; 300 leaves room for annotations
   * while the layer stays a light SVG (the counted marks draw up to 2,000 small symbols, but a tracé is a path).
   */
  tracesPerPage: 300,
  /** Points of every tracé of a page together: keeps a page's tracés under about 600 KB of JSON, the order of the vector reading's rows. */
  pagePoints: 20_000,
} as const;

export const PLAN_TRACE_KINDS = ["length", "surface", "ink", "note"] as const;
export type PlanTraceKind = (typeof PLAN_TRACE_KINDS)[number];

/** The estimator's own hand: a pencil red by default (he draws in red), ink black, or the measure's blue. */
export const PLAN_TRACE_INKS = ["pencil", "ink", "blue"] as const;
export type PlanTraceInk = (typeof PLAN_TRACE_INKS)[number];

const unit = z.number().finite().min(0).max(1);
export const planTracePointSchema = z.strictObject({ x: unit, y: unit });
export type PlanTracePoint = z.infer<typeof planTracePointSchema>;

const points = (min: number, max: number) => z.array(planTracePointSchema).min(min).max(max);

const shapes = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("length"), points: points(2, PLAN_TRACE_LIMITS.points) }),
  z.strictObject({ kind: z.literal("surface"), points: points(3, PLAN_TRACE_LIMITS.points) }),
  z.strictObject({
    kind: z.literal("ink"),
    ink: z.enum(PLAN_TRACE_INKS),
    /** The stroke's width on paper, in points: ink is written on the sheet and grows with it when zoomed. */
    weight_pt: z.number().finite().min(0.05).max(20),
    points: points(1, PLAN_TRACE_LIMITS.inkPoints),
  }),
  z.strictObject({ kind: z.literal("note"), at: planTracePointSchema, text: z.string().trim().min(1).max(PLAN_TRACE_LIMITS.noteText) }),
]);

/** A tracé's shape; a length that spans nothing or a surface without area or whose outline crosses itself is refused with its sentence. */
export const planTraceShapeSchema = shapes.superRefine((shape, context) => {
  const problem = planTraceShapeProblem(shape);
  if (problem) context.addIssue({ code: "custom", message: problem });
});
export type PlanTraceShape = z.infer<typeof shapes>;
export type PlanTraceMeasureShape = Extract<PlanTraceShape, { kind: "length" | "surface" }>;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * The exact page a tracé belongs to: the plan's bytes (their digest: another revision under the same name is another
 * plan), the page, and how pdf.js reads it — the same descriptor as a counted mark's page (takeoff_count_pages), so the
 * storage lot can check one against the other.
 */
export const planTracePageSchema = z.strictObject({
  plan_sha256: sha256,
  page: z.number().int().min(1).max(100_000),
  geometry: z.strictObject({
    version: z.literal(1),
    view_box: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]),
    rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
    user_unit: z.number().finite().positive(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  }),
});
export type PlanTracePage = z.infer<typeof planTracePageSchema>;

/**
 * A scale posed by hand on a page without a usable one: two points of a dimension printed on it and its real length.
 * It serves the hand measures of that page only, and every value computed from it says so (scale.ts).
 */
export const planTraceHandScaleSchema = z.strictObject({
  from: planTracePointSchema,
  to: planTracePointSchema,
  length: z.number().finite().positive().max(100_000),
  unit: z.enum(["m", "cm", "mm"]),
});
export type PlanTraceHandScale = z.infer<typeof planTraceHandScaleSchema>;

export const planTraceSchema = z.strictObject({ id: z.string().uuid(), shape: planTraceShapeSchema });
export type PlanTrace = z.infer<typeof planTraceSchema>;

const pointCount = (shape: PlanTraceShape) => (shape.kind === "note" ? 1 : shape.points.length);

/** The tracés of one page and its hand scale, as the storage lot will keep them together. */
export const planTracePageSetSchema = z.strictObject({
  page: planTracePageSchema,
  hand_scale: planTraceHandScaleSchema.nullable(),
  traces: z.array(planTraceSchema).max(PLAN_TRACE_LIMITS.tracesPerPage),
}).superRefine((set, context) => {
  if (new Set(set.traces.map(({ id }) => id.toLowerCase())).size !== set.traces.length) {
    context.addIssue({ code: "custom", path: ["traces"], message: "Deux tracés de la page portent le même identifiant." });
  }
  const total = set.traces.reduce((sum, trace) => sum + pointCount(trace.shape), 0);
  if (total > PLAN_TRACE_LIMITS.pagePoints) {
    context.addIssue({ code: "custom", path: ["traces"],
      message: "Les tracés de cette page sont trop détaillés pour être gardés : supprimez-en ou simplifiez-les." });
  }
});
export type PlanTracePageSet = z.infer<typeof planTracePageSetSchema>;
