import { z } from "zod";
import { takeoffCombinedObjectiveSchema, takeoffSingleObjectiveSchema } from "./preparation";

export const takeoffAnalysisMethodSchema = z.object({
  objective: takeoffSingleObjectiveSchema.nullable(),
  objectives: takeoffCombinedObjectiveSchema.optional(),
  basis: z.enum(["dimensioned", "calibrated", "documented", "documentary_evidence"]).nullable(),
  unit: z.string().nullable(),
  level: z.enum(["A", "B", "C"]),
});

const analysisPointTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answer"), itemId: z.uuid(), answerId: z.uuid(), jobId: z.uuid() }),
  z.object({ kind: z.literal("item"), itemId: z.uuid(), jobId: z.uuid() }),
]);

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
    planName: z.string().optional().describe("Nom du plan exact ayant fourni le point, si le membre peut lire sa copie."),
    target: analysisPointTargetSchema,
  })).max(3),
});

export type TakeoffAnalysisReview = z.infer<typeof takeoffAnalysisReviewSchema>;
export type TakeoffAnalysisPoint = TakeoffAnalysisReview["points"][number];

export type TakeoffAnalysisTarget = { kind: "request" | "job"; id: string };

export type TakeoffAnalysisPointProof = {
  label: string;
  page: { jobId: string; fileId: string; name: string; number: number; vectorItemIds: string[] } | null;
  unavailable: boolean;
};

export const takeoffAnalysisPlanReviewSchema = z.object({
  jobId: z.uuid(),
  planKey: z.uuid(),
  planName: z.string(),
  toDecide: z.number().int().nonnegative().nullable().describe(
    "Décisions encore attendues dans la liste initialement visible de l’Atelier, sans les postes non trouvés. Null si la lecture actuelle ne correspond plus, est incomplète ou ne peut pas être vérifiée.",
  ),
  total: z.number().int().nonnegative().nullable().describe("Postes initialement visibles dans l’Atelier, sans les postes non trouvés."),
  sent: z.boolean().describe("L’analyse de ce plan a effectivement été reportée au devis."),
});
export type TakeoffAnalysisPlanReview = z.infer<typeof takeoffAnalysisPlanReviewSchema>;

export const takeoffAnalysisSettingsSchema = z.object({
  methods: z.array(takeoffAnalysisMethodSchema),
  models: z.array(z.string()),
  engines: z.array(z.string()),
  review: takeoffAnalysisReviewSchema.nullable(),
  reviewUnavailable: z.boolean(),
  planReviews: z.array(takeoffAnalysisPlanReviewSchema).optional(),
  list: z.object({
    revision: z.number().int().positive(),
    itemCount: z.number().int().nonnegative(),
    source: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("template"),
        scope: z.enum(["personal", "company"]).optional(),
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
