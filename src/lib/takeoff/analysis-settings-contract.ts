import { z } from "zod";
import { takeoffCombinedObjectiveSchema, takeoffSingleObjectiveSchema } from "./preparation";

export const takeoffAnalysisMethodSchema = z.object({
  objective: takeoffSingleObjectiveSchema.nullable(),
  objectives: takeoffCombinedObjectiveSchema.optional(),
  basis: z.enum(["dimensioned", "calibrated", "documented", "documentary_evidence"]).nullable(),
  unit: z.string().nullable(),
  level: z.enum(["A", "B", "C"]),
});

export const takeoffAnalysisReviewSchema = z.object({
  measured: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  notMeasured: z.number().int().nonnegative(),
  points: z.array(z.object({
    id: z.string(),
    label: z.string(),
    quantity: z.number().nullable(),
    unit: z.string().nullable(),
    reason: z.string(),
  })).max(3),
});

export type TakeoffAnalysisReview = z.infer<typeof takeoffAnalysisReviewSchema>;

export const takeoffAnalysisSettingsSchema = z.object({
  methods: z.array(takeoffAnalysisMethodSchema),
  models: z.array(z.string()),
  engines: z.array(z.string()),
  review: takeoffAnalysisReviewSchema.nullable(),
  reviewUnavailable: z.boolean(),
  list: z.object({
    revision: z.number().int().positive(),
    itemCount: z.number().int().nonnegative(),
    source: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("template"),
        title: z.string(),
        version: z.number().int().positive(),
        families: z.array(z.object({ title: z.string(), lines: z.array(z.object({
          label: z.string(),
          unit: z.string().nullable(),
        })) })).nullable(),
      }),
      z.object({ kind: z.literal("dpgf"), filename: z.string().nullable() }),
      z.object({ kind: z.literal("unknown") }),
    ]),
  }).nullable(),
});

export type TakeoffAnalysisSettings = z.infer<typeof takeoffAnalysisSettingsSchema>;
