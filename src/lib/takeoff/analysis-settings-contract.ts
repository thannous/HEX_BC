import { z } from "zod";

export const takeoffAnalysisMethodSchema = z.object({
  objective: z.enum([
    "measure_all", "count", "measure_length", "measure_area", "extract_quantities",
    "compare_dpgf", "prepare_purchase", "estimate",
  ]).nullable(),
  basis: z.enum(["dimensioned", "calibrated", "documented", "documentary_evidence"]).nullable(),
  unit: z.string().nullable(),
  level: z.enum(["A", "B", "C"]),
});

export const takeoffAnalysisSettingsSchema = z.object({
  methods: z.array(takeoffAnalysisMethodSchema),
  models: z.array(z.string()),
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
