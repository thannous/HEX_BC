import { z } from "zod";

import {
  PLAN_TRACE_READ_ONLY_REASONS,
  planTraceCommandPageSchema,
  planTraceValueSchema,
  planTraceViewSchema,
} from "@/lib/takeoff/plan-traces/api-contracts";
import {
  PLAN_TRACE_LIMITS,
  planTraceHandScaleSchema,
  planTracePageSchema,
  planTracePointSchema,
  planTraceShapeSchema,
} from "@/lib/takeoff/plan-traces/contracts";
import {
  takeoffResponseCountSchema as count,
  takeoffResponseUuidSchema as uuid,
} from "@/lib/takeoff/response-contracts";
import { VectorPageRecordSchema } from "@/lib/takeoff/vectors/persistence";

/**
 * Shared Zod contracts for transferring manual plan traces (`takeoff_plan_traces`)
 * from one plan revision (Indice A) to a newer revision (Indice B).
 */

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const pageNumber = z.number().int().min(1).max(100_000);
const queryPageNumber = z.coerce.number().int().min(1).max(100_000);

export const planTraceRevisionTransferQuerySchema = z.object({
  sourceSha256: sha256,
  sourcePage: queryPageNumber,
  targetSha256: sha256,
  targetPage: queryPageNumber,
  sourceDocumentId: uuid.optional(),
  targetDocumentId: uuid.optional(),
});
export type PlanTraceRevisionTransferQuery = z.infer<typeof planTraceRevisionTransferQuerySchema>;

export const planTraceRevisionTransferSourceTraceSchema = z.strictObject({
  id: uuid,
  itemId: uuid,
  itemLabel: z.string(),
  expectedUnit: z.string().nullable(),
  kind: z.enum(["length", "surface"]),
  origin: z.enum(["hand", "drawing"]),
  points: z.array(planTracePointSchema),
  value: planTraceValueSchema,
  sourcePageSize: z.strictObject({
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  }),
  sourcePlanLogicalId: uuid,
  sourcePlanFileId: uuid,
});
export type PlanTraceRevisionTransferSourceTrace = z.infer<
  typeof planTraceRevisionTransferSourceTraceSchema
>;

export const planTraceRevisionTransferTargetSchema = z.strictObject({
  planLogicalId: uuid,
  planFileId: uuid,
  planGeneration: z.string().nullable(),
  planContentSha256: sha256,
  page: pageNumber,
  seenRevision: count,
  registeredGeometry: planTracePageSchema.shape.geometry.nullable(),
  scale: VectorPageRecordSchema.shape.scale.nullable(),
  handScale: planTraceHandScaleSchema.nullable(),
  existingTraces: z.array(planTraceViewSchema),
  sentItemIds: z.array(uuid),
  edit: z.strictObject({
    allowed: z.boolean(),
    reason: z.enum(PLAN_TRACE_READ_ONLY_REASONS).nullable(),
  }),
});
export type PlanTraceRevisionTransferTarget = z.infer<
  typeof planTraceRevisionTransferTargetSchema
>;

export const planTraceRevisionTransferPreviewSchema = z.strictObject({
  sourceSha256: sha256,
  sourcePage: pageNumber,
  targetSha256: sha256,
  targetPage: pageNumber,
  sourceTraces: z.array(planTraceRevisionTransferSourceTraceSchema),
  target: planTraceRevisionTransferTargetSchema.nullable(),
});
export type PlanTraceRevisionTransferPreview = z.infer<
  typeof planTraceRevisionTransferPreviewSchema
>;

export const planTraceRevisionTransferTraceSchema = z
  .strictObject({
    id: uuid,
    itemId: uuid,
    kind: z.enum(["length", "surface"]),
    origin: z.enum(["hand", "drawing"]),
    points: z.array(planTracePointSchema).max(PLAN_TRACE_LIMITS.points),
  })
  .superRefine((trace, context) => {
    const shape = planTraceShapeSchema.safeParse({ kind: trace.kind, points: trace.points });
    for (const issue of shape.error?.issues ?? []) {
      context.addIssue({ code: "custom", path: ["points"], message: issue.message });
    }
  });
export type PlanTraceRevisionTransferTrace = z.infer<typeof planTraceRevisionTransferTraceSchema>;

export const planTraceRevisionTransferApplySchema = z
  .strictObject({
    intentKey: uuid,
    target: planTraceCommandPageSchema,
    seenRevision: z.number().int().min(0).max(999_999),
    traces: z
      .array(planTraceRevisionTransferTraceSchema)
      .min(1)
      .max(PLAN_TRACE_LIMITS.tracesPerPage),
  })
  .superRefine((payload, context) => {
    const ids = payload.traces.map((trace) => trace.id.toLowerCase());
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: "custom",
        path: ["traces"],
        message: "Deux tracés à reporter portent le même identifiant.",
      });
    }
    const totalPoints = payload.traces.reduce((sum, trace) => sum + trace.points.length, 0);
    if (totalPoints > PLAN_TRACE_LIMITS.pagePoints) {
      context.addIssue({
        code: "custom",
        path: ["traces"],
        message:
          "Les tracés à reporter sur cette page sont trop détaillés pour être gardés : simplifiez-les.",
      });
    }
  });
export type PlanTraceRevisionTransferApplyInput = z.infer<
  typeof planTraceRevisionTransferApplySchema
>;

export const planTraceRevisionTransferApplyResultSchema = z.strictObject({
  outcome: z.enum(["applied", "stale", "replayed"]),
  revision: count,
  appliedCount: count,
});
export type PlanTraceRevisionTransferApplyResult = z.infer<
  typeof planTraceRevisionTransferApplyResultSchema
>;
