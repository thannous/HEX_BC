import { z } from "zod";

import { PLAN_TRACE_LIMITS, planTracePointSchema as point } from "@/lib/takeoff/plan-traces/contracts";

// Positions are fractions of the rotated PDF sheet. Sizes are in paper points,
// chosen at the drawing zoom. Nothing in this layer is a measurement.
export const annotationColors = ["red", "blue", "green", "orange", "black"] as const;
export type AnnotationColor = typeof annotationColors[number];
export const annotationLimits = { marks: 1000, points: PLAN_TRACE_LIMITS.pagePoints, text: PLAN_TRACE_LIMITS.noteText, note: 600 };

const common = {
  id: z.string().uuid(),
  color: z.enum(annotationColors),
  size: z.number().finite().min(0.01).max(1000),
  created: z.iso.datetime(),
};
const text = (limit: number) => z.string().trim().min(1).max(limit).refine(value => !value.includes("\0") && value.isWellFormed());
const line = z.array(point).min(1).max(PLAN_TRACE_LIMITS.inkPoints);
const ends = z.tuple([point, point]);
export const annotation = z.discriminatedUnion("kind", [
  z.strictObject({ ...common, kind: z.literal("ink"), points: line }),
  z.strictObject({ ...common, kind: z.literal("highlight"), points: line }),
  z.strictObject({ ...common, kind: z.literal("arrow"), points: ends }),
  z.strictObject({ ...common, kind: z.literal("box"), points: ends }),
  z.strictObject({ ...common, kind: z.literal("text"), at: point, text: text(annotationLimits.text),
    angle: z.number().int().min(0).max(359), background: z.boolean() }),
  z.strictObject({ ...common, kind: z.literal("note"), at: point, text: text(annotationLimits.note) }),
]);
export type Annotation = z.infer<typeof annotation>;
export type AnnotationSheet = z.infer<typeof annotationSheetSchema>;

export function annotationLimitMessage(marks: Annotation[]) {
  if (marks.length > annotationLimits.marks) return "Cette page contient déjà 1 000 annotations.";
  if (marks.some((mark) => "points" in mark && mark.points.length > PLAN_TRACE_LIMITS.inkPoints)) {
    return "Trait trop long. Levez le stylet entre deux traits.";
  }
  if (marks.reduce((total, mark) => total + ("points" in mark ? mark.points.length : 1), 0) > annotationLimits.points
    || new TextEncoder().encode(JSON.stringify(marks)).length > 1_500_000) {
    return "Page trop chargée. Retirez quelques annotations ou simplifiez le tracé.";
  }
  return null;
}

const marks = z.array(annotation).max(annotationLimits.marks).refine((value) =>
  new Set(value.map(({ id }) => id.toLowerCase())).size === value.length && !annotationLimitMessage(value));

export const annotationSheetSchema = z.strictObject({
  plan: z.string().uuid(),
  file: z.string().uuid(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  generation: z.string().trim().min(1).max(200).optional(),
  page: z.number().int().positive().max(100_000),
});
export const annotationQuerySchema = annotationSheetSchema.extend({ page: z.coerce.number().int().positive().max(100_000) });
export const annotationRevisionSchema = z.strictObject({ revision: z.number().int().nonnegative() });
export const annotationViewSchema = annotationRevisionSchema.extend({ viewer: z.string().uuid(), editable: z.boolean(), marks });
export const annotationCommandSchema = annotationRevisionSchema.extend({ viewer: z.string().uuid(), sheet: annotationSheetSchema, marks });
export type AnnotationView = z.infer<typeof annotationViewSchema>;
export type AnnotationCommand = z.infer<typeof annotationCommandSchema>;
