import { z } from "zod";

import type { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import type { TakeoffApplyOverrideItemState } from "@/lib/takeoff/apply-override-state";
import type { ForcedItem } from "@/lib/takeoff/force-reasons";
import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffErrorCode, toTakeoffError } from "@/lib/takeoff/errors";
import { forcedItemSchema, forcedJustificationSchema } from "@/lib/takeoff/schemas";
import type { Database, Json } from "@/types/database";

type Supabase = Awaited<ReturnType<typeof getAuthenticatedContext>>["supabase"];
type AuditLogInsert = Database["public"]["Tables"]["audit_logs"]["Insert"];

export const TAKEOFF_AUDIT_ACTIONS = [
  "takeoff.job.processing",
  "takeoff.job.completed",
  "takeoff.job.failed",
  "takeoff.job.resubmitted",
  "takeoff.job.canceled",
  "takeoff.item.excluded",
  "takeoff.item.modified",
  "takeoff.dpgf.review_decision",
  "takeoff.apply.started",
  "takeoff.apply.override",
  "takeoff.apply.completed",
  "takeoff.apply.failed",
  "takeoff.mapping.applied",
] as const;

export type TakeoffAuditAction = (typeof TAKEOFF_AUDIT_ACTIONS)[number];
export type TakeoffAuditResilienceMode = "fail-hard" | "non-blocking";

const nonNegativeIntSchema = z.number().int().nonnegative();
const positiveIntSchema = z.number().int().positive();
const nullableReasonSchema = z.string().trim().min(1).max(500).nullable();
const nullableCodeSchema = z.string().trim().min(1).max(120).nullable();
const nullableMessageSchema = z.string().trim().min(1).max(4000).nullable();
const nullableUuidSchema = z.string().uuid().nullable();
const takeoffDpgfDecisionSchema = z.enum([
  "keep_dpgf",
  "keep_takeoff",
  "manual_fix",
  "out_of_scope",
]);
const takeoffApplyOverrideItemStateSchema = z
  .object({
    item_id: z.string().uuid(),
    quantity: z.number().finite(),
    unit: z.string(),
    updated_at: z.string().min(1),
    rule_failures: z.array(z.string()),
    rules_stale: z.boolean(),
    designation: z.string(),
    evidence: z.string().nullable(),
    source_page: z.number().int().nullable(),
    is_verified: z.boolean(),
    quantity_entered_by: z.string().uuid().nullable(),
  })
  .strict();

const jsonSchema: z.ZodType<Json> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonSchema),
    z.record(z.string(), jsonSchema),
  ])
);

const takeoffAuditMetadataSchemas = {
  "takeoff.job.processing": z
    .object({
      status: z.literal("processing").default("processing"),
      attempt: positiveIntSchema.default(1),
      reason: nullableReasonSchema.default(null),
    })
    .strict(),
  "takeoff.job.completed": z
    .object({
      status: z.literal("completed").default("completed"),
      result_id: z.string().uuid().nullable().default(null),
      items_total: nonNegativeIntSchema.nullable().default(null),
      warnings_total: nonNegativeIntSchema.nullable().default(null),
      duration_ms: nonNegativeIntSchema.nullable().default(null),
    })
    .strict(),
  "takeoff.job.failed": z
    .object({
      status: z.literal("failed").default("failed"),
      attempt: positiveIntSchema.default(1),
      error_code: nullableCodeSchema.default(null),
      error_message: nullableMessageSchema.default(null),
      retryable: z.boolean().default(false),
    })
    .strict(),
  "takeoff.job.resubmitted": z
    .object({
      status: z.literal("resubmitted").default("resubmitted"),
      from_attempt: positiveIntSchema.default(1),
      to_attempt: positiveIntSchema.default(2),
      reason: nullableReasonSchema.default(null),
      requested_by_role: z.enum(["admin", "engineer"]).nullable().default(null),
      from_status: nullableCodeSchema.default(null),
      from_provider_batch_state: nullableCodeSchema.default(null),
      outcome: z.enum(["applied", "noop"]).default("applied"),
    })
    .strict(),
  "takeoff.job.canceled": z
    .object({
      status: z.literal("canceled").default("canceled"),
      reason: nullableReasonSchema.default(null),
      canceled_by: z.enum(["user", "system", "admin"]).default("user"),
    })
    .strict(),
  "takeoff.item.excluded": z
    .object({
      item_id: z.string().uuid(),
      is_excluded: z.literal(true).default(true),
      reason: nullableReasonSchema.default(null),
    })
    .strict(),
  "takeoff.item.modified": z
    .object({
      item_id: z.string().uuid(),
      field: z.string().trim().min(1).max(120),
      previous_value: jsonSchema.nullable().default(null),
      next_value: jsonSchema.nullable().default(null),
      reason: nullableReasonSchema.default(null),
    })
    .strict(),
  "takeoff.dpgf.review_decision": z
    .object({
      estimate_item_id: z.string().uuid(),
      review_reference: z.string().trim().min(1).max(500),
      previous_decision: takeoffDpgfDecisionSchema.nullable().default(null),
      next_decision: takeoffDpgfDecisionSchema,
      previous_reason: nullableReasonSchema.default(null),
      next_reason: nullableReasonSchema.default(null),
    })
    .strict(),
  "takeoff.apply.started": z
    .object({
      estimate_version_id: z.string().uuid(),
      selected_items_count: nonNegativeIntSchema.default(0),
    })
    .strict(),
  "takeoff.apply.override": z
    .object({
      estimate_version_id: z.string().uuid(),
      threshold: z.number().min(0).max(1),
      blocked_item_ids: z.array(z.string().uuid()),
      blocked_items_count: nonNegativeIntSchema.default(0),
      // TI-677 (PR D): each lifted line's state; the apply trigger refuses the override once one of them changed.
      blocked_items_state: z.array(takeoffApplyOverrideItemStateSchema),
      // TI-686 D10 (H7, H10): each blocked line's coded reason, its justification stored once; no job-level
      // justification any more (the trigger refuses the former format).
      forced_justifications: z.array(forcedJustificationSchema).min(1),
      forced_items: z.array(forcedItemSchema),
    })
    .strict()
    .superRefine((metadata, ctx) => {
      const blocked = new Set(metadata.blocked_item_ids);
      const forced = new Set<string>();
      metadata.forced_items.forEach((entry, index) => {
        if (!blocked.has(entry.item_id) || forced.has(entry.item_id)) {
          ctx.addIssue({ code: "custom", message: "Une entrée forcée par ligne bloquée.", path: ["forced_items", index, "item_id"] });
        }
        forced.add(entry.item_id);
        if (entry.justification_index >= metadata.forced_justifications.length) {
          ctx.addIssue({ code: "custom", message: "justification_index hors des justifications.",
            path: ["forced_items", index, "justification_index"] });
        }
      });
      if (forced.size !== blocked.size) {
        ctx.addIssue({ code: "custom", message: "Chaque ligne bloquée a son entrée forcée.", path: ["forced_items"] });
      }
    }),
  "takeoff.apply.completed": z
    .object({
      estimate_version_id: z.string().uuid(),
      applied_items_count: nonNegativeIntSchema.default(0),
      excluded_items_count: nonNegativeIntSchema.default(0),
    })
    .strict(),
  "takeoff.apply.failed": z
    .object({
      estimate_version_id: z.string().uuid(),
      error_code: nullableCodeSchema.default(null),
      error_message: nullableMessageSchema.default(null),
      retryable: z.boolean().default(false),
    })
    .strict(),
  "takeoff.mapping.applied": z
    .object({
      job_id: z.string().uuid(),
      item_id: z.string().uuid(),
      rule_id: nullableUuidSchema.default(null),
      action: z.enum([
        "rename",
        "set_price",
        "set_category",
        "apply_assembly",
        "skip",
      ]),
      estimate_item_id: nullableUuidSchema.default(null),
    })
    .strict(),
} as const satisfies {
  [Action in TakeoffAuditAction]: z.ZodTypeAny;
};

export type TakeoffAuditMetadataByAction = {
  [Action in TakeoffAuditAction]: z.infer<
    (typeof takeoffAuditMetadataSchemas)[Action]
  >;
};

export type BuildTakeoffAuditMetadataInputByAction = {
  "takeoff.job.processing": {
    attempt?: number;
    reason?: string | null;
  };
  "takeoff.job.completed": {
    result_id?: string | null;
    items_total?: number | null;
    warnings_total?: number | null;
    duration_ms?: number | null;
  };
  "takeoff.job.failed": {
    attempt?: number;
    error_code?: string | null;
    error_message?: string | null;
    retryable?: boolean;
  };
  "takeoff.job.resubmitted": {
    from_attempt?: number;
    to_attempt?: number;
    reason?: string | null;
    requested_by_role?: "admin" | "engineer" | null;
    from_status?: string | null;
    from_provider_batch_state?: string | null;
    outcome?: "applied" | "noop";
  };
  "takeoff.job.canceled": {
    reason?: string | null;
    canceled_by?: "user" | "system" | "admin";
  };
  "takeoff.item.excluded": {
    item_id: string;
    reason?: string | null;
  };
  "takeoff.item.modified": {
    item_id: string;
    field: string;
    previous_value?: Json | null;
    next_value?: Json | null;
    reason?: string | null;
  };
  "takeoff.dpgf.review_decision": {
    estimate_item_id: string;
    review_reference: string;
    previous_decision?: "keep_dpgf" | "keep_takeoff" | "manual_fix" | "out_of_scope" | null;
    next_decision: "keep_dpgf" | "keep_takeoff" | "manual_fix" | "out_of_scope";
    previous_reason?: string | null;
    next_reason?: string | null;
  };
  "takeoff.apply.started": {
    estimate_version_id: string;
    selected_items_count?: number;
  };
  "takeoff.apply.override": {
    estimate_version_id: string;
    threshold: number;
    blocked_item_ids: string[];
    blocked_items_count?: number;
    blocked_items_state: TakeoffApplyOverrideItemState[];
    forced_justifications: string[];
    forced_items: ForcedItem[];
  };
  "takeoff.apply.completed": {
    estimate_version_id: string;
    applied_items_count?: number;
    excluded_items_count?: number;
  };
  "takeoff.apply.failed": {
    estimate_version_id: string;
    error_code?: string | null;
    error_message?: string | null;
    retryable?: boolean;
  };
  "takeoff.mapping.applied": {
    job_id: string;
    item_id: string;
    rule_id?: string | null;
    action: "rename" | "set_price" | "set_category" | "apply_assembly" | "skip";
    estimate_item_id?: string | null;
  };
};

type TakeoffAuditMetadataBuilders = {
  [Action in TakeoffAuditAction]: (
    input: BuildTakeoffAuditMetadataInputByAction[Action]
  ) => TakeoffAuditMetadataByAction[Action];
};

function normalizeNullableString(value: string | null | undefined) {
  if (value === null || value === undefined) {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export const takeoffAuditMetadataBuilders: TakeoffAuditMetadataBuilders = {
  "takeoff.job.processing": (input) =>
    takeoffAuditMetadataSchemas["takeoff.job.processing"].parse({
      status: "processing",
      attempt: input.attempt,
      reason: normalizeNullableString(input.reason),
    }),
  "takeoff.job.completed": (input) =>
    takeoffAuditMetadataSchemas["takeoff.job.completed"].parse({
      status: "completed",
      result_id: input.result_id ?? null,
      items_total: input.items_total ?? null,
      warnings_total: input.warnings_total ?? null,
      duration_ms: input.duration_ms ?? null,
    }),
  "takeoff.job.failed": (input) =>
    takeoffAuditMetadataSchemas["takeoff.job.failed"].parse({
      status: "failed",
      attempt: input.attempt,
      error_code: normalizeNullableString(input.error_code),
      error_message: normalizeNullableString(input.error_message),
      retryable: input.retryable,
    }),
  "takeoff.job.resubmitted": (input) =>
    takeoffAuditMetadataSchemas["takeoff.job.resubmitted"].parse({
      status: "resubmitted",
      from_attempt: input.from_attempt,
      to_attempt: input.to_attempt,
      reason: normalizeNullableString(input.reason),
      requested_by_role: input.requested_by_role ?? null,
      from_status: normalizeNullableString(input.from_status),
      from_provider_batch_state: normalizeNullableString(
        input.from_provider_batch_state
      ),
      outcome: input.outcome ?? "applied",
    }),
  "takeoff.job.canceled": (input) =>
    takeoffAuditMetadataSchemas["takeoff.job.canceled"].parse({
      status: "canceled",
      reason: normalizeNullableString(input.reason),
      canceled_by: input.canceled_by,
    }),
  "takeoff.item.excluded": (input) =>
    takeoffAuditMetadataSchemas["takeoff.item.excluded"].parse({
      item_id: input.item_id,
      is_excluded: true,
      reason: normalizeNullableString(input.reason),
    }),
  "takeoff.item.modified": (input) =>
    takeoffAuditMetadataSchemas["takeoff.item.modified"].parse({
      item_id: input.item_id,
      field: input.field,
      previous_value: input.previous_value ?? null,
      next_value: input.next_value ?? null,
      reason: normalizeNullableString(input.reason),
    }),
  "takeoff.dpgf.review_decision": (input) =>
    takeoffAuditMetadataSchemas["takeoff.dpgf.review_decision"].parse({
      estimate_item_id: input.estimate_item_id,
      review_reference: input.review_reference,
      previous_decision: input.previous_decision ?? null,
      next_decision: input.next_decision,
      previous_reason: normalizeNullableString(input.previous_reason),
      next_reason: normalizeNullableString(input.next_reason),
    }),
  "takeoff.apply.started": (input) =>
    takeoffAuditMetadataSchemas["takeoff.apply.started"].parse({
      estimate_version_id: input.estimate_version_id,
      selected_items_count: input.selected_items_count,
    }),
  // The whole input reaches the strict schema: a key it does not know (the former justification) is refused.
  "takeoff.apply.override": (input) =>
    takeoffAuditMetadataSchemas["takeoff.apply.override"].parse({
      ...input,
      blocked_items_count:
        input.blocked_items_count ?? input.blocked_item_ids.length,
    }),
  "takeoff.apply.completed": (input) =>
    takeoffAuditMetadataSchemas["takeoff.apply.completed"].parse({
      estimate_version_id: input.estimate_version_id,
      applied_items_count: input.applied_items_count,
      excluded_items_count: input.excluded_items_count,
    }),
  "takeoff.apply.failed": (input) =>
    takeoffAuditMetadataSchemas["takeoff.apply.failed"].parse({
      estimate_version_id: input.estimate_version_id,
      error_code: normalizeNullableString(input.error_code),
      error_message: normalizeNullableString(input.error_message),
      retryable: input.retryable,
    }),
  "takeoff.mapping.applied": (input) =>
    takeoffAuditMetadataSchemas["takeoff.mapping.applied"].parse({
      job_id: input.job_id,
      item_id: input.item_id,
      rule_id: normalizeNullableString(input.rule_id),
      action: input.action,
      estimate_item_id: normalizeNullableString(input.estimate_item_id),
    }),
};

type TakeoffAuditAfterData<Action extends TakeoffAuditAction> = {
  schema_version: 1;
  action: Action;
  job_id: string;
  tenant_id: string;
  user_id: string;
  metadata: TakeoffAuditMetadataByAction[Action];
};

export type LogTakeoffAuditEventInput<Action extends TakeoffAuditAction> = {
  supabase: Supabase;
  tenantId: string;
  userId: string;
  jobId: string;
  action: Action;
  metadata: TakeoffAuditMetadataByAction[Action];
  estimateVersionId?: string | null;
  tableName?: string;
  mode?: TakeoffAuditResilienceMode;
};

function normalizeTakeoffAuditMetadata<Action extends TakeoffAuditAction>(
  action: Action,
  metadata: TakeoffAuditMetadataByAction[Action]
) {
  const parsed = (takeoffAuditMetadataSchemas[action] as z.ZodTypeAny).safeParse(
    metadata
  );

  if (!parsed.success) {
    throw parsed.error;
  }

  return parsed.data as TakeoffAuditMetadataByAction[Action];
}

function handleTakeoffAuditFailure(input: {
  mode: TakeoffAuditResilienceMode;
  action: TakeoffAuditAction;
  tenantId: string;
  jobId: string;
  error: unknown;
}) {
  const normalizedError = toTakeoffError(input.error, {
    fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
    fallbackMessage: "Impossible d'enregistrer l'audit takeoff.",
    retryable: false,
    jobId: input.jobId,
    logUnexpected: false,
  });

  if (input.mode === "non-blocking") {
    console.error("Takeoff audit logging failed (non-blocking)", {
      action: input.action,
      tenantId: input.tenantId,
      jobId: input.jobId,
      error: normalizedError,
    });
    return;
  }

  throw normalizedError;
}

export async function logTakeoffAuditEvent<Action extends TakeoffAuditAction>(
  input: LogTakeoffAuditEventInput<Action>
) {
  const mode = input.mode ?? "fail-hard";

  try {
    const metadata = normalizeTakeoffAuditMetadata(input.action, input.metadata);
    const afterData: TakeoffAuditAfterData<Action> = {
      schema_version: 1,
      action: input.action,
      job_id: input.jobId,
      tenant_id: input.tenantId,
      user_id: input.userId,
      metadata,
    };

    const payload: AuditLogInsert = {
      tenant_id: input.tenantId,
      user_id: input.userId,
      table_name: input.tableName ?? "takeoff_jobs",
      record_id: input.jobId,
      estimate_version_id: input.estimateVersionId ?? null,
      action: input.action,
      after_data: afterData as Json,
    };

    // The Data API policy forbids user-authored takeoff audit rows. Only this
    // authorized server path can emit evidence consumed by the apply guard.
    const { error } = await createServiceRoleClient().from("audit_logs").insert(payload);

    if (!error) {
      return;
    }

    throw toTakeoffError(
      mapSupabaseError(error, "Impossible d'enregistrer l'audit takeoff."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
        jobId: input.jobId,
      }
    );
  } catch (error) {
    handleTakeoffAuditFailure({
      mode,
      action: input.action,
      tenantId: input.tenantId,
      jobId: input.jobId,
      error,
    });
  }
}
