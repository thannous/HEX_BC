import { z } from "zod";

import { planTracePointSchema } from "@/lib/takeoff/plan-traces/contracts";
import { areaInSquarePoints, outlineCrossesItself } from "@/lib/takeoff/plan-traces/geometry";

export const MAX_TAKEOFF_PLAN_AREAS = 32;
export const MAX_TAKEOFF_AREA_POINTS = 64;

export const takeoffPlanAreaOutlineSchema = z.array(planTracePointSchema).min(3).max(MAX_TAKEOFF_AREA_POINTS)
  .refine((outline) => new Set(outline.map(({ x, y }) => `${x},${y}`)).size === outline.length
    && areaInSquarePoints(outline, { width: 1, height: 1 }) > 1e-8 && !outlineCrossesItself(outline),
    { message: "Tracez un contour fermé dont les côtés ne se croisent pas." });

/** Coordinates on the visible PDF page at its original orientation, normalised to [0, 1]. */
export const takeoffPlanAreaSchema = z.strictObject({
  id: z.uuid(),
  document_id: z.string().trim().min(1).max(200),
  source_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  page: z.int().positive(),
  label: z.string().trim().min(1).max(80),
  mode: z.enum(["include", "exclude"]),
  outline: takeoffPlanAreaOutlineSchema,
});

export const takeoffPlanAreasSchema = z.array(takeoffPlanAreaSchema).max(MAX_TAKEOFF_PLAN_AREAS)
  .refine((areas) => new Set(areas.map(({ id }) => id)).size === areas.length,
    { message: "Chaque zone du métré doit avoir un identifiant distinct." });

export type TakeoffPlanArea = z.infer<typeof takeoffPlanAreaSchema>;

export function areasForPlan(areas: readonly TakeoffPlanArea[] | undefined, documentId: string, sourceSha256: string | null) {
  return (areas ?? []).filter((area) => area.document_id === documentId && area.source_sha256 === sourceSha256);
}
