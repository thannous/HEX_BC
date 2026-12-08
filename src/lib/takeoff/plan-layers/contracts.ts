import { z } from "zod";

const uuidSchema = z.string().uuid();
const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/i);

export const PLAN_LAYERS_LIMITS = {
  countMarksPerPage: 1500,
  roomsPerPage: 300,
} as const;

export const planLayersQuerySchema = z.object({
  plan: uuidSchema,
  empreinte: sha256Schema,
  page: z.coerce.number().int().min(1).max(100_000),
  planFileId: uuidSchema.optional(),
});

export type PlanLayersQuery = z.infer<typeof planLayersQuerySchema>;

export const planLayerPointSchema = z.object({
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
});

export type PlanLayerPoint = z.infer<typeof planLayerPointSchema>;

export const planLayerTraceValueSchema = z.object({
  value: z.number().finite().nonnegative(),
  unit: z.enum(["m", "m2"]),
});

export const planLayerTraceSchema = z.object({
  id: uuidSchema,
  itemId: uuidSchema,
  kind: z.enum(["length", "surface"]),
  origin: z.enum(["hand", "drawing"]),
  points: z.array(planLayerPointSchema).min(2),
  value: planLayerTraceValueSchema.nullable(),
});

export type PlanLayerTrace = z.infer<typeof planLayerTraceSchema>;

export const planLayerCountMarkSchema = z.object({
  id: uuidSchema,
  itemId: uuidSchema,
  answerId: uuidSchema,
  state: z.enum(["retained", "proposed", "to_attribute"]),
  origin: z.enum(["machine", "manual"]),
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
});

export type PlanLayerCountMark = z.infer<typeof planLayerCountMarkSchema>;

export const planLayerRoomSchema = z.object({
  itemId: uuidSchema,
  jobId: uuidSchema,
  designation: z.string().min(1),
  finishTag: z.string().nullable(),
  areaM2: z.number().finite().positive(),
  points: z.array(planLayerPointSchema).min(3),
  holes: z.array(z.array(planLayerPointSchema).min(3)),
});

export type PlanLayerRoom = z.infer<typeof planLayerRoomSchema>;

export const planLayerItemSummarySchema = z.object({
  itemId: uuidSchema,
  label: z.string().min(1),
  expectedUnit: z.string().nullable(),
  countMarks: z.number().int().nonnegative(),
  retainedCountMarks: z.number().int().nonnegative(),
  lengthTraceCount: z.number().int().nonnegative(),
  lengthM: z.number().finite().nonnegative().nullable(),
  surfaceTraceCount: z.number().int().nonnegative(),
  surfaceM2: z.number().finite().nonnegative().nullable(),
});

export type PlanLayerItemSummary = z.infer<typeof planLayerItemSummarySchema>;

export const planLayersResponseSchema = z.object({
  planLogicalId: uuidSchema,
  planContentSha256: sha256Schema,
  page: z.number().int().min(1),
  items: z.array(planLayerItemSummarySchema),
  traces: z.array(planLayerTraceSchema),
  countMarks: z.array(planLayerCountMarkSchema),
  rooms: z.array(planLayerRoomSchema),
  truncated: z.object({
    countMarks: z.boolean(),
    rooms: z.boolean(),
  }),
});

export type PlanLayersResponse = z.infer<typeof planLayersResponseSchema>;

/** Design-token palette assigned deterministically per poste ID (never raw hex/rgb). */
export const PLAN_LAYER_PALETTE = [
  "var(--color-chart-1)",
  "var(--color-chart-2)",
  "var(--color-chart-3)",
  "var(--color-chart-4)",
  "var(--color-chart-5)",
  "var(--color-info)",
  "var(--color-success)",
  "var(--color-warning)",
] as const;

export function planLayerColorForItem(itemId: string): string {
  const normalized = itemId.toLowerCase();
  let hash = 2166136261;
  for (let index = 0; index < normalized.length; index += 1) {
    hash ^= normalized.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return PLAN_LAYER_PALETTE[(hash >>> 0) % PLAN_LAYER_PALETTE.length]!;
}

const FR_MEASURE = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });

/** Concise French summary of what a poste carries on the displayed sheet page. */
export function formatPlanLayerPosteTotals(item: PlanLayerItemSummary): string {
  const parts: string[] = [];
  if (item.countMarks > 0) {
    parts.push(
      item.retainedCountMarks === item.countMarks
        ? `${item.countMarks}\u00a0u`
        : `${item.retainedCountMarks}/${item.countMarks}\u00a0u`,
    );
  }
  if (item.lengthTraceCount > 0) {
    parts.push(
      item.lengthM !== null
        ? `${FR_MEASURE.format(item.lengthM)}\u00a0ml`
        : `${item.lengthTraceCount} ${item.lengthTraceCount > 1 ? "tracés" : "tracé"}`,
    );
  }
  if (item.surfaceTraceCount > 0) {
    parts.push(
      item.surfaceM2 !== null
        ? `${FR_MEASURE.format(item.surfaceM2)}\u00a0m²`
        : `${item.surfaceTraceCount} ${item.surfaceTraceCount > 1 ? "surfaces" : "surface"}`,
    );
  }
  return parts.join(" · ");
}
