import { z } from "zod";

export const SURFACE_DEDUCTION_LIMITS = { zones: 24, vertices: 96, reason: 500 } as const;

export function hasExplicitNetFloorBasis(value: string | null | undefined) {
  return ["sol net", "surface nette au sol", "surface nette de sol"].includes((value ?? "").trim().toLowerCase().replace(/\s+/gu, " "));
}

export const surfacePointSchema = z.tuple([z.number().nonnegative(), z.number().nonnegative()]);
export const surfaceOutlineSchema = z.array(surfacePointSchema).min(3).max(SURFACE_DEDUCTION_LIMITS.vertices);
const surfaceZoneSchema = z.object({
  id: z.uuid(),
  reason: z.string().trim().min(1).max(SURFACE_DEDUCTION_LIMITS.reason),
  outline: surfaceOutlineSchema,
}).strict();

const revision = z.number().int().min(0).max(2_147_483_647);
const target = { item_id: z.uuid(), page_id: z.uuid() };
export const surfaceDeductionTargetSchema = z.strictObject(target);
const mutation = { ...target, revision, intent: z.uuid() };
export const surfaceDeductionCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("propose"), ...target, point: surfacePointSchema }).strict(),
  z.strictObject({ action: z.literal("link_net"), ...target, revision, answer_id: z.uuid(), contribution_id: z.uuid() }),
  z.object({ action: z.literal("save"), ...mutation, zone: surfaceZoneSchema }).strict(),
  z.object({ action: z.literal("remove"), ...mutation, zone_id: z.uuid() }).strict(),
]);
export type SurfaceDeductionCommand = z.infer<typeof surfaceDeductionCommandSchema>;
export type SurfacePoint = z.infer<typeof surfacePointSchema>;
export type SurfaceZone = z.infer<typeof surfaceZoneSchema>;

export const surfaceDeductionSheetSchema = z.object({
  name: z.string(),
  index: z.string().nullable(),
  retained: z.boolean(),
  can_edit: z.boolean(),
  scale_usable: z.boolean(),
}).strict();

export const surfaceDeductionReportSchema = z.object({
  revision,
  gross_m2: z.number().nonnegative(),
  deducted_m2: z.number().nonnegative(),
  net_m2: z.number().nonnegative(),
  zones: z.array(surfaceZoneSchema.extend({
    inside_m2: z.number().nonnegative(),
    deducted_m2: z.number().nonnegative(),
  })).max(SURFACE_DEDUCTION_LIMITS.zones),
}).strict();
export type SurfaceDeductionReport = z.infer<typeof surfaceDeductionReportSchema>;
export const surfaceDeductionRecordSchema = surfaceDeductionReportSchema.extend({
  last_intent: z.uuid(),
  last_command_sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type SurfaceDeductionRecord = z.infer<typeof surfaceDeductionRecordSchema>;

export function savedSurfaceDeductionReport(record: SurfaceDeductionRecord): SurfaceDeductionReport {
  return { revision: record.revision, gross_m2: record.gross_m2, deducted_m2: record.deducted_m2,
    net_m2: record.net_m2, zones: record.zones };
}

export const surfaceDeductionResponseSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("propose"), outline: surfaceOutlineSchema.nullable(), revision,
    proposed_net_m2: z.number().nonnegative().nullable() }).strict(),
  z.strictObject({ action: z.literal("linked") }),
  z.object({ action: z.literal("saved"), report: surfaceDeductionReportSchema }).strict(),
]);
