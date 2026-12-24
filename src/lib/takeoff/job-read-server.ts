import { quantityReductionsSchema } from "@/lib/takeoff/quantity-reductions";
import { verificationJustificationReadSchema } from "@/lib/takeoff/rules/verification";
import { TAKEOFF_JOB_STATUSES, TAKEOFF_LEVELS as TAKEOFF_RESPONSE_LEVELS } from "@/lib/takeoff/enums";
import { JOB_REVIEW_PAGES, jobReviewResultSchema, type TakeoffJobReviewPage } from "@/lib/takeoff/job-response-contracts";
import { parseTakeoffResponse } from "@/lib/takeoff/response-contracts";
import "server-only";

import { parseWithSchema } from "@/lib/takeoff/server-helpers";

import { z } from "zod";

import { TakeoffRuleResultsSchema } from "@/lib/takeoff/rules/contracts";

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";

import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows } from "@/lib/supabase/read-all";

import { TakeoffError, TakeoffErrorCode, toTakeoffError } from "@/lib/takeoff/errors";

import {
  resolveTakeoffOperatorState,
  toTakeoffOperatorStateInput,
  type TakeoffOperatorStateRow,
  type TakeoffResumeViewer,
} from "@/lib/takeoff/operator-state";

import { readTakeoffResumeViewers } from "@/lib/takeoff/resume-viewer-server";

import {
  MAX_TAKEOFF_JOB_ITEMS_OFFSET,
  takeoffJobIdSchema,
  type GetTakeoffJobDetailsQuery,
  type ListTakeoffJobsQuery,
} from "@/lib/takeoff/schemas";

import { assertTakeoffEnabled } from "@/lib/takeoff/feature-flags";

import {
  type TakeoffProcessingStrategy,
  type TakeoffProviderBatchState,
  type TakeoffJobDetailResponse,
  type TakeoffJobItem,
  type TakeoffJobListResponse,
  type TakeoffJobResult,
  type TakeoffJobStatusCounters,
  type TakeoffJobSummary,
  type TakeoffJobListPeriod,
  type TakeoffDispatchOutcome,
  type TakeoffDispatchStatus,
} from "@/lib/takeoff/types";
import { columnsOf, selectColumns, type SelectList } from "@/lib/supabase/select-columns";

const DEFAULT_TAKEOFF_JOBS_LIST_LIMIT = 20;

const DEFAULT_TAKEOFF_JOB_ITEMS_LIMIT = 50;

const TAKEOFF_PROJECT_VERSIONS_BATCH_SIZE = 1000;

const TAKEOFF_JOB_LIST_PERIOD_DAYS: Record<string, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
} satisfies Record<TakeoffJobListPeriod, number>;

const TAKEOFF_JOB_LIST_SELECT = selectColumns(
  "id",
  "estimate_version_id",
  "project_id",
  "status",
  "level",
  "execution_provider",
  "analysis_outcome",
  "processing_strategy",
  "provider_batch_id",
  "provider_batch_state",
  "provider_batch_updated_at",
  "source_file_name",
  "source_file_type",
  "source_file_size_bytes",
  "plan_set_id",
  "prompt_version",
  "schema_version",
  "model",
  "thinking_level",
  "media_resolution",
  "retry_count",
  "next_retry_at",
  "last_error_at",
  "dispatch_status",
  "dispatch_outcome",
  "dispatch_trigger",
  "dispatch_correlation_id",
  "dispatch_status_code",
  "dispatch_updated_at",
  "provider_reconcile_due_at",
  "provider_reconcile_attempt_count",
  "provider_reconcile_lease_expires_at",
  "token_count",
  "cost_cents",
  "duration_ms",
  "started_at",
  "completed_at",
  "error_code",
  "error_message",
  "created_at",
  "updated_at",
  // Read by the resume policy only; the response contract never returns them.
  "created_by",
  "execution_host_id",
);

export const TAKEOFF_JOB_DETAIL_SELECT = selectColumns(
  TAKEOFF_JOB_LIST_SELECT,
  "source_file_path",
);

const TAKEOFF_RESULT_SELECT = [
  "id",
  "extracted_json",
  "warnings",
  "tables",
  "provider_meta",
  "raw_response",
  "confidence",
  "token_count",
  "cost_cents",
  "duration_ms",
  "created_at",
  "updated_at",
].join(", ");

export const TAKEOFF_ITEMS_SELECT = selectColumns(
  "id",
  "designation",
  "quantity",
  "unit",
  "confidence",
  "evidence",
  "source_file_name",
  "source_page",
  "metadata",
  "is_excluded",
  "exclusion_reason",
  "is_verified",
  "verified_at",
  "verified_by",
  "created_at",
  "updated_at",
  "verification_justification",
  "rule_results",
  "rules_evaluated_at",
  "rules_stale",
  "quantity_entered_at",
  "quantity_entered_by",
  "quantity_entry_category",
  "quantity_entry_note",
  "quantity_reductions",
);

export const jsonRecordSchema = z.record(z.string(), z.unknown());

const takeoffJobSummarySchema: z.ZodType<TakeoffJobSummary> = z
  .object({
    id: z.string().uuid(),
    estimate_version_id: z.string().uuid().nullable(),
    project_id: z.string().uuid().optional(),
    status: z.enum(TAKEOFF_JOB_STATUSES),
    level: z.enum(TAKEOFF_RESPONSE_LEVELS),
    processing_strategy: z.enum(["sync", "batch"]).nullable().optional(),
    provider_batch_id: z.string().nullable().optional(),
    provider_batch_state: z
      .enum([
        "submitted",
        "pending",
        "running",
        "succeeded",
        "failed",
        "cancelled",
        "expired",
        "unknown",
      ])
      .nullable()
      .optional(),
    provider_batch_updated_at: z.string().nullable().optional(),
    source_file_name: z.string().nullable(),
    source_file_type: z.string().nullable(),
    source_file_size_bytes: z.number().int().nonnegative().nullable(),
    plan_set_id: z.string().uuid().nullable().optional(),
    prompt_version: z.string().nullable(),
    schema_version: z.string().nullable(),
    model: z.string().nullable(),
    thinking_level: z.string().nullable(),
    media_resolution: z.string().nullable(),
    retry_count: z.number().int().nonnegative(),
    error_code: z.string().nullable(),
    error_message: z.string().nullable(),
    next_retry_at: z.string().nullable().optional(),
    last_error_at: z.string().nullable().optional(),
    dispatch_status: z
      .enum(["started", "queued", "trigger_failed"])
      .nullable()
      .optional(),
    dispatch_outcome: z
      .enum([
        "accepted",
        "configuration_missing",
        "http_error",
        "timeout",
        "network_error",
      ])
      .nullable()
      .optional(),
    dispatch_trigger: z
      .enum(["create", "retry", "manual", "reconcile"])
      .nullable()
      .optional(),
    dispatch_correlation_id: z.string().uuid().nullable().optional(),
    dispatch_status_code: z.number().int().min(100).max(599).nullable().optional(),
    dispatch_updated_at: z.string().nullable().optional(),
    provider_reconcile_due_at: z.string().nullable().optional(),
    provider_reconcile_attempt_count: z.number().int().nonnegative().nullable().optional(),
    provider_reconcile_lease_expires_at: z.string().nullable().optional(),
    started_at: z.string().nullable(),
    completed_at: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
    items_count: z.number().int().nonnegative().nullable().optional(),
    token_count: z.number().int().nonnegative().nullable(),
    cost_cents: z.number().int().nonnegative().nullable(),
    duration_ms: z.number().int().nonnegative().nullable(),
  })
  .transform((row, context) => {
    const summary = {
      id: row.id,
      status: row.status,
      level: row.level,
      processing_strategy: row.processing_strategy ?? null,
      provider_batch_id: row.provider_batch_id ?? null,
      provider_batch_state: row.provider_batch_state ?? null,
      provider_batch_updated_at: row.provider_batch_updated_at ?? null,
      source_file_name: row.source_file_name,
      source_file_type: row.source_file_type,
      source_file_size_bytes: row.source_file_size_bytes,
      plan_set_id: row.plan_set_id ?? null,
      prompt_version: row.prompt_version,
      schema_version: row.schema_version,
      model: row.model,
      thinking_level: row.thinking_level,
      media_resolution: row.media_resolution,
      retry_count: row.retry_count,
      error_code: row.error_code,
      error_message: row.error_message,
      next_retry_at: row.next_retry_at ?? null,
      last_error_at: row.last_error_at ?? null,
      dispatch_status: row.dispatch_status ?? null,
      dispatch_outcome: row.dispatch_outcome ?? null,
      dispatch_trigger: row.dispatch_trigger ?? null,
      dispatch_correlation_id: row.dispatch_correlation_id ?? null,
      dispatch_status_code: row.dispatch_status_code ?? null,
      dispatch_updated_at: row.dispatch_updated_at ?? null,
      provider_reconcile_due_at: row.provider_reconcile_due_at ?? null,
      provider_reconcile_attempt_count: row.provider_reconcile_attempt_count ?? 0,
      provider_reconcile_lease_expires_at:
        row.provider_reconcile_lease_expires_at ?? null,
      started_at: row.started_at,
      completed_at: row.completed_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
      items_count: row.items_count ?? null,
      metrics: {
        token_count: row.token_count,
        cost_cents: row.cost_cents,
        duration_ms: row.duration_ms,
      },
    };
    if (row.estimate_version_id !== null) {
      return { ...summary, estimate_version_id: row.estimate_version_id, project_id: row.project_id };
    }
    if (!row.project_id) {
      context.addIssue({ code: "custom", path: ["project_id"], message: "L’affaire est requise pour un métré sans devis." });
      return z.NEVER;
    }
    return { ...summary, estimate_version_id: null, project_id: row.project_id };
  });

const takeoffJobResultSchema: z.ZodType<TakeoffJobResult> = z.object({
  id: z.string().uuid(),
  extracted_json: z.unknown(),
  warnings: z.array(z.unknown()),
  tables: z.array(z.unknown()),
  provider_meta: jsonRecordSchema,
  raw_response: z.unknown().nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  token_count: z.number().int().nonnegative().nullable(),
  cost_cents: z.number().int().nonnegative().nullable(),
  duration_ms: z.number().int().nonnegative().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const takeoffJobItemSchema = z.object({
  id: z.string().uuid(),
  designation: z.string(),
  quantity: z.number(),
  unit: z.string(),
  confidence: z.number().min(0).max(1).nullable(),
  evidence: z.string().nullable(),
  source_file_name: z.string().nullable(),
  source_page: z.number().int().positive().nullable(),
  metadata: jsonRecordSchema,
  is_excluded: z.boolean(),
  exclusion_reason: z.string().nullable(),
  is_verified: z.boolean(),
  verified_at: z.string().nullable(),
  verified_by: z.string().uuid().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  verification_justification: verificationJustificationReadSchema.nullable().optional(),
  rule_results: TakeoffRuleResultsSchema.optional(),
  rules_evaluated_at: z.string().nullable().optional(),
  rules_stale: z.boolean().optional(),
  quantity_entered_at: z.string().nullable().optional(),
  quantity_entered_by: z.string().uuid().nullable().optional(),
  quantity_entry_category: z.string().nullable().optional(),
  quantity_entry_note: z.string().nullable().optional(),
  quantity_reductions: quantityReductionsSchema.optional(),
});

// DPGF matching uses eligibility, provenance and rules, but never the history
// of manual entries. Keep the same field validators as a complete revision.
const dpgfSourceSchema = takeoffJobItemSchema.pick({
  id: true, designation: true, quantity: true, unit: true, confidence: true, evidence: true,
  source_file_name: true, source_page: true, metadata: true, is_excluded: true, rule_results: true,
  created_at: true, // required for PostgREST to order the result of the RPC
  updated_at: true, // the quantity policy must reject a source changed after review
});
const DPGF_SOURCE_SELECT = columnsOf<"takeoff_items">(dpgfSourceSchema.keyof().options);

// The assistant and the earlier-analysis view display the current lines, without
// the extraction, rule evaluations or edit history kept for the review.
const lineSummarySchema = takeoffJobItemSchema.pick({
  id: true, designation: true, quantity: true, unit: true, confidence: true, evidence: true,
  source_file_name: true, source_page: true, is_verified: true, is_excluded: true, exclusion_reason: true,
  created_at: true, // keep the RPC order stable, including across page boundaries
});
const lineSummary = {
  columns: columnsOf<"takeoff_items">(lineSummarySchema.keyof().options),
  parse: (row: unknown) => parseWithSchema(lineSummarySchema, row, "Données takeoff_items invalides en base."),
} satisfies ItemProjection<unknown>;
const fullItem = { columns: TAKEOFF_ITEMS_SELECT, parse: normalizeTakeoffItemRow } satisfies ItemProjection<unknown>;

export type TakeoffJobDetailRow = {
  id: string;
  /** hand: a plan opened for measuring by hand (no reading, no engine). */
  execution_provider?: "gemini" | "chatgpt_local" | "hand";
  execution_host_id?: string | null;
  analysis_outcome?: string | null;
  estimate_version_id: string | null;
  project_id: string;
  status: (typeof TAKEOFF_JOB_STATUSES)[number];
  level: string;
  processing_strategy: TakeoffProcessingStrategy | null;
  provider_batch_id: string | null;
  provider_batch_state: TakeoffProviderBatchState | null;
  provider_batch_updated_at: string | null;
  source_file_name: string | null;
  source_file_type: string | null;
  source_file_size_bytes: number | null;
  source_file_path: string | null;
  plan_set_id?: string | null;
  prompt_version: string | null;
  schema_version: string | null;
  model: string | null;
  thinking_level: string | null;
  media_resolution: string | null;
  retry_count: number | null;
  next_retry_at: string | null;
  last_error_at: string | null;
  dispatch_status: TakeoffDispatchStatus | null;
  dispatch_outcome: TakeoffDispatchOutcome | null;
  dispatch_trigger: "create" | "retry" | "manual" | "reconcile" | null;
  dispatch_correlation_id: string | null;
  dispatch_status_code: number | null;
  dispatch_updated_at: string | null;
  provider_reconcile_due_at: string | null;
  provider_reconcile_attempt_count: number | null;
  provider_reconcile_lease_token?: string | null;
  provider_reconcile_lease_expires_at: string | null;
  token_count: number | null;
  cost_cents: number | null;
  duration_ms: number | null;
  started_at: string | null;
  completed_at: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
};

export type TakeoffItemRow = {
  id: string;
  designation: string;
  quantity: number;
  unit: string;
  confidence: number | null;
  evidence: string | null;
  source_file_name: string | null;
  source_page: number | null;
  metadata: unknown;
  is_excluded: boolean;
  exclusion_reason: string | null;
  is_verified: boolean;
  verified_at: string | null;
  verified_by: string | null;
  created_at: string;
  updated_at: string;
  rule_results?: unknown;
  rules_evaluated_at?: string | null;
  rules_stale?: boolean;
  quantity_entered_at?: string | null;
  quantity_entered_by?: string | null;
  quantity_entry_category?: string | null;
  quantity_entry_note?: string | null;
  quantity_reductions?: unknown;
};

export type AuthenticatedTakeoffContext = Awaited<
  ReturnType<typeof getAuthenticatedContext>
>;

function decorateTakeoffJobSummaryWithOperatorState(
  job: TakeoffJobSummary,
  row: TakeoffOperatorStateRow,
  viewer: TakeoffResumeViewer,
): TakeoffJobSummary {
  const operatorState = resolveTakeoffOperatorState(toTakeoffOperatorStateInput(row, viewer));

  return {
    ...job,
    operator_state: operatorState.state,
    operator_state_label: operatorState.label,
    can_cancel: operatorState.canCancel,
    can_resubmit: operatorState.canResubmit,
    resume: {
      action: operatorState.resume.action,
      reason: operatorState.resume.reason,
      available_at: operatorState.resume.availableAt,
    },
  };
}

/**
 * A job summary with the resume decision of the member who reads it. Without a viewer (a caller that did not read the
 * member's rights on the affaire), the decision is the one of a member who cannot act.
 */
export function normalizeTakeoffJobSummaryRow(
  row: unknown,
  tenantRole?: string | null,
  viewer?: TakeoffResumeViewer,
): TakeoffJobSummary {
  const job = parseTakeoffResponse(takeoffJobSummarySchema, row);
  return decorateTakeoffJobSummaryWithOperatorState(job, row as TakeoffOperatorStateRow,
    viewer ?? { userId: null, tenantRole: tenantRole ?? null, canWriteAffaire: false, executionHostId: null, planStatus: null });
}



function normalizeTakeoffResultRow(row: unknown): TakeoffJobResult {
  return parseWithSchema(
    takeoffJobResultSchema,
    row,
    "Données takeoff_results invalides en base."
  );
}

export function normalizeTakeoffItemRow(row: unknown): TakeoffJobItem {
  return parseWithSchema(
    takeoffJobItemSchema,
    row,
    "Données takeoff_items invalides en base."
  );
}

export async function getAuthenticatedTakeoffContext(): Promise<AuthenticatedTakeoffContext> {
  const context = await getAuthenticatedContext();
  await assertTakeoffEnabled(context.tenantId, { supabase: context.supabase });
  return context;
}

async function getTakeoffJobDetailById(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  jobId: string;
  projectId?: string;
}): Promise<TakeoffJobDetailRow | null> {
  const query = input.supabase
    .from("takeoff_jobs")
    .select(TAKEOFF_JOB_DETAIL_SELECT)
    .eq("tenant_id", input.tenantId)
    .eq("id", input.jobId);
  if (input.projectId) query.eq("project_id", input.projectId);
  const { data, error } = await query.maybeSingle();

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger le job takeoff."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
        jobId: input.jobId,
      }
    );
  }

  return (data ?? null) as TakeoffJobDetailRow | null;
}

export async function getTakeoffJobDetailByIdOrThrow(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  jobId: string;
  projectId?: string;
}): Promise<TakeoffJobDetailRow> {
  const row = await getTakeoffJobDetailById(input);

  if (row) {
    return row;
  }

  throw new TakeoffError({
    status: 404,
    code: TakeoffErrorCode.TAKEOFF_JOB_NOT_FOUND,
    message: "Job takeoff introuvable.",
    details: {
      job_id: input.jobId,
    },
    retryable: false,
    jobId: input.jobId,
  });
}

type ResultProjection<T> = { columns: SelectList<"takeoff_results">; parse: (value: unknown) => T };
type ItemProjection<T> = { columns: SelectList<"takeoff_items">; parse: (value: unknown) => T };

async function getTakeoffResultByJobId<T>(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  jobId: string;
}, projection: ResultProjection<T>): Promise<T | null> {
  const { data, error } = await input.supabase
    .from("takeoff_results")
    .select(projection.columns)
    .eq("tenant_id", input.tenantId)
    .eq("job_id", input.jobId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger le résultat du job takeoff."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
        jobId: input.jobId,
      }
    );
  }

  if (!data) {
    return null;
  }

  return projection.parse(data);
}

export function readTakeoffApplyItems(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  jobId: string;
}) {
  return input.supabase.rpc("read_takeoff_apply_items", {
    p_tenant_id: input.tenantId,
    p_job_id: input.jobId,
  }, { count: "exact" });
}

type JobItemsInput = Parameters<typeof readTakeoffApplyItems>[0];

/** Revision, conversion and DPGF comparisons need all items in chronological order.
 * The authenticated reader checks this job's scope once per statement
 * and each item's result membership (like the takeoff_items select policy). */
async function loadJobItems(input: JobItemsInput, columns: SelectList<"takeoff_items">) {
  // readAllRows appends id as the tie-breaker and checks exact counts and unique IDs.
  const { data, error } = await readAllRows(
    () => readTakeoffApplyItems(input).select(columns).order("created_at", { ascending: true }),
    { pageSize: 1000 }
  );
  if (error) {
    throw toTakeoffError(mapSupabaseError(error, "Impossible de charger les items du job takeoff."), {
      fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
      retryable: false,
      jobId: input.jobId,
    });
  }
  return data ?? [];
}

export async function listAllTakeoffItemsByJobId(input: JobItemsInput) {
  return (await loadJobItems(input, TAKEOFF_ITEMS_SELECT)).map(normalizeTakeoffItemRow);
}

export async function readDpgfSourceItems(input: JobItemsInput) {
  return (await loadJobItems(input, DPGF_SOURCE_SELECT)).map(row =>
    parseWithSchema(dpgfSourceSchema, row, "Données takeoff_items invalides en base.")
  );
}

type ItemPage = JobItemsInput & { limit: number; offset: number };

export function listTakeoffLineSummaries(input: ItemPage) {
  return readItemPage(input, lineSummary);
}

async function readItemPage<Row>(input: ItemPage, projection: ItemProjection<Row>) {
  const { data, count, error } = await readTakeoffApplyItems(input)
    .select(projection.columns)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .range(input.offset, input.offset + input.limit - 1);

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger les items du job takeoff."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
        jobId: input.jobId,
      }
    );
  }

  if (count === null || !Number.isSafeInteger(count) || count < 0 ||
    (data?.length ?? 0) !== Math.min(input.limit, Math.max(0, count - input.offset))) {
    throw new Error("Lecture incomplète ou modifiée : compte des lignes incohérent.");
  }
  return { data: (data ?? []).map(projection.parse), total: count };
}

function resolveTakeoffJobsPeriodStart(
  period: string | null | undefined
): string | null {
  if (!period) return null;
  const periodDays = TAKEOFF_JOB_LIST_PERIOD_DAYS[period];
  if (!periodDays) return null;
  return new Date(Date.now() - periodDays * 24 * 60 * 60 * 1000).toISOString();
}

export async function resolveVersionIdsForProject(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  projectId: string;
}): Promise<Array<{ id: string; version_number: number }>> {
  const versions: Array<{ id: string; version_number: number }> = [];
  let offset = 0;

  while (true) {
    const end = offset + TAKEOFF_PROJECT_VERSIONS_BATCH_SIZE - 1;
    const { data, error } = await input.supabase
      .from("estimate_versions")
      .select("id, version_number")
      .eq("tenant_id", input.tenantId)
      .eq("project_id", input.projectId)
      .order("version_number", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, end);

    if (error) {
      throw toTakeoffError(
        mapSupabaseError(error, "Impossible de résoudre les versions du projet."),
        {
          fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
          retryable: false,
        }
      );
    }

    const rows = (data ?? []) as Array<{ id: string; version_number: number }>;
    if (rows.length === 0) {
      break;
    }

    versions.push(...rows);
    offset += rows.length;
  }

  return versions;
}

type TakeoffJobsListFilterQuery = {
  eq: (column: string, value: string) => TakeoffJobsListFilterQuery;
  gte: (column: string, value: string) => TakeoffJobsListFilterQuery;
  in: (column: string, values: string[]) => TakeoffJobsListFilterQuery;
};

type TakeoffJobsListFilterInput = {
  project_id?: string | null;
  estimate_version_id?: string | null;
  status?: string | null;
  level?: string | null;
  period?: string | null;
  version_ids?: string[];
};

export function applyTakeoffJobsListFilters<TQuery extends TakeoffJobsListFilterQuery>(
  query: TQuery,
  input: TakeoffJobsListFilterInput
): TQuery {
  let scopedQuery = input.project_id ? query.eq("project_id", input.project_id) as TQuery : query;

  if (input.version_ids && input.version_ids.length > 0) {
    scopedQuery = scopedQuery.in(
      "estimate_version_id",
      input.version_ids
    ) as TQuery;
  } else if (input.estimate_version_id) {
    scopedQuery = scopedQuery.eq(
      "estimate_version_id",
      input.estimate_version_id
    ) as TQuery;
  }

  if (input.status) {
    scopedQuery = scopedQuery.eq("status", input.status) as TQuery;
  }

  if (input.level) {
    scopedQuery = scopedQuery.eq("level", input.level) as TQuery;
  }

  const periodStart = resolveTakeoffJobsPeriodStart(input.period);
  if (periodStart) {
    scopedQuery = scopedQuery.gte("created_at", periodStart) as TQuery;
  }

  return scopedQuery;
}

type TakeoffJobsCounterStatus = Exclude<keyof TakeoffJobStatusCounters, "total">;

async function countTakeoffJobs(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  filters: Pick<ListTakeoffJobsQuery, "estimate_version_id" | "project_id" | "level" | "period"> & {
    version_ids?: string[];
  };
  status?: TakeoffJobsCounterStatus;
}): Promise<number> {
  const query = applyTakeoffJobsListFilters(
    input.supabase
      .from("takeoff_jobs")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", input.tenantId),
    {
      project_id: input.filters.project_id,
      estimate_version_id: input.filters.estimate_version_id,
      version_ids: input.filters.version_ids,
      level: input.filters.level,
      period: input.filters.period,
      status: input.status,
    }
  );

  const { count, error } = await query;

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de calculer les compteurs de jobs takeoff."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  return count ?? 0;
}

async function buildTakeoffJobsStatusCounters(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  filters: Pick<ListTakeoffJobsQuery, "estimate_version_id" | "project_id" | "level" | "period"> & {
    version_ids?: string[];
  };
}): Promise<TakeoffJobStatusCounters> {
  const [total, processing, completed, failed, canceled] = await Promise.all([
    countTakeoffJobs({
      supabase: input.supabase,
      tenantId: input.tenantId,
      filters: input.filters,
    }),
    countTakeoffJobs({
      supabase: input.supabase,
      tenantId: input.tenantId,
      filters: input.filters,
      status: "processing",
    }),
    countTakeoffJobs({
      supabase: input.supabase,
      tenantId: input.tenantId,
      filters: input.filters,
      status: "completed",
    }),
    countTakeoffJobs({
      supabase: input.supabase,
      tenantId: input.tenantId,
      filters: input.filters,
      status: "failed",
    }),
    countTakeoffJobs({
      supabase: input.supabase,
      tenantId: input.tenantId,
      filters: input.filters,
      status: "canceled",
    }),
  ]);

  return {
    total,
    processing,
    completed,
    failed,
    canceled,
  };
}

/**
 * The lines of a page of jobs, counted by the database in one statement (the legacy count embed, which works with
 * aggregates disabled): one consistent read, never one request per job nor line rows read in pages that a concurrent
 * write could make add up to a count that never existed. The lines are counted under their own read rule.
 */
export async function countTakeoffItemsByJobId(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  jobIds: string[];
}): Promise<Map<string, number>> {
  const counts = new Map(input.jobIds.map((jobId) => [jobId, 0]));
  if (input.jobIds.length === 0) return counts;

  const { data, error } = await input.supabase
    .from("takeoff_jobs")
    .select("id, items:takeoff_items!takeoff_items_job_id_fkey(count)")
    .eq("tenant_id", input.tenantId)
    .in("id", input.jobIds);

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de compter les items du job takeoff."),
      { fallbackCode: TakeoffErrorCode.INTERNAL_ERROR, retryable: false }
    );
  }

  for (const row of (data ?? []) as Array<{ id: string; items?: Array<{ count?: number | null }> | null }>) {
    if (counts.has(row.id)) counts.set(row.id, row.items?.[0]?.count ?? 0);
  }
  return counts;
}

export async function listTakeoffJobs(
  input: ListTakeoffJobsQuery
): Promise<TakeoffJobListResponse> {
  const { supabase, tenantId, tenantRole, userId } = await getAuthenticatedTakeoffContext();
  const limit = input.limit ?? DEFAULT_TAKEOFF_JOBS_LIST_LIMIT;
  const offset = input.offset ?? 0;
  const rangeEnd = offset + limit - 1;

  let versionNumberMap: Map<string, number> | undefined;

  if (input.project_id) {
    const versions = await resolveVersionIdsForProject({
      supabase,
      tenantId,
      projectId: input.project_id,
    });
    versionNumberMap = new Map(versions.map((v) => [v.id, v.version_number]));
  } else if (input.estimate_version_id) {
    const { data: singleVersion, error: versionError } = await supabase
      .from("estimate_versions")
      .select("id, version_number")
      .eq("id", input.estimate_version_id)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (versionError) {
      throw toTakeoffError(
        mapSupabaseError(
          versionError,
          "Impossible de résoudre le numéro de version."
        ),
        {
          fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
          retryable: false,
        }
      );
    }
    if (singleVersion) {
      versionNumberMap = new Map([
        [singleVersion.id, singleVersion.version_number as number],
      ]);
    }
  }

  const filterInput: TakeoffJobsListFilterInput = {
    estimate_version_id: input.estimate_version_id,
    project_id: input.project_id,
    status: input.status,
    level: input.level,
    period: input.period,
  };

  const countersPromise = buildTakeoffJobsStatusCounters({
    supabase,
    tenantId,
    filters: {
      estimate_version_id: input.estimate_version_id,
      project_id: input.project_id,
      level: input.level,
      period: input.period,
    },
  });

  const query = applyTakeoffJobsListFilters(
    supabase
      .from("takeoff_jobs")
      .select(TAKEOFF_JOB_LIST_SELECT, { count: "exact" })
      .eq("tenant_id", tenantId),
    filterInput
  )
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(offset, rangeEnd);

  const [{ data, count, error }, counted] = await Promise.all([
    query,
    countersPromise,
  ]);

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de lister les jobs takeoff."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  // The page and each counter are read apart: a job that starts or changes state meanwhile is in one and not in the other,
  // or in two of them. The total covers them all, so that the list stays readable.
  const counters = { ...counted, total: Math.max(counted.total, count ?? 0,
    counted.processing + counted.completed + counted.failed + counted.canceled) };

  const rows = (data ?? []) as TakeoffJobDetailRow[];
  const viewerOf = await readTakeoffResumeViewers({
    supabase, tenantId, member: { userId, tenantRole }, projectIds: rows.map((row) => row.project_id),
  });
  const jobs = rows.map((row) => normalizeTakeoffJobSummaryRow(row, tenantRole, viewerOf(row.project_id)));
  const uniqueJobIds = Array.from(new Set(jobs.map((job) => job.id)));
  const itemCountByJobId = await countTakeoffItemsByJobId({
    supabase,
    tenantId,
    jobIds: uniqueJobIds,
  });

  return {
    jobs: jobs.map((job) => ({
      ...job,
      items_count: itemCountByJobId.get(job.id) ?? 0,
      version_number: job.estimate_version_id ? versionNumberMap?.get(job.estimate_version_id) ?? null : null,
    })),
    counters,
    pagination: {
      limit,
      offset,
      total: input.status ? count ?? 0 : counters.total,
    },
  };
}

export async function getTakeoffJobDetails(
  jobId: string,
  input: GetTakeoffJobDetailsQuery
): Promise<TakeoffJobDetailResponse> {
  return readJobPage(jobId, input, { columns: TAKEOFF_RESULT_SELECT, parse: normalizeTakeoffResultRow }, fullItem);
}

export async function getTakeoffJobLines(jobId: string, input: GetTakeoffJobDetailsQuery) {
  const { job, items } = await readJobPage(jobId, input, null, lineSummary);
  return { job, items };
}

// The review uses live items. Its warnings, tables and preparation are read once, on the first page.
// Neither the original exchange (a second copy of the measurements) nor a failed provider's raw reply is displayed.
export async function getTakeoffJobReviewPage(jobId: string, input: GetTakeoffJobDetailsQuery): Promise<TakeoffJobReviewPage> {
  const offset = input.items_offset ?? 0;
  const limit = input.items_limit ?? DEFAULT_TAKEOFF_JOB_ITEMS_LIMIT;
  // Same page boundaries and maximum offset as the original reader, in a
  // single ordered query (at most 1,000 live rows, as for the comparison).
  const count = Math.min(JOB_REVIEW_PAGES, 1 + Math.floor((MAX_TAKEOFF_JOB_ITEMS_OFFSET - offset) / limit));
  const { job, result, items } = await readJobPage(jobId, { ...input, items_limit: limit * count }, offset === 0 ? {
    columns: "confidence,tables,warnings,provider_meta",
    parse: value => parseWithSchema(jobReviewResultSchema, value, "Résultat du métré invalide en base."),
  } : null, fullItem);
  const review: TakeoffJobReviewPage = offset === 0
    ? { projection: "review", job, result, pages: [] }
    : { projection: "review-items", job_id: job.id, pages: [] };
  const canGroup = items.data.length > limit;
  let bytes = canGroup ? Buffer.byteLength(JSON.stringify({ ok: true, data: review })) : 0;
  for (let start = 0; start === 0 || start < items.data.length; start += limit) {
    const data = items.data.slice(start, start + limit);
    const page = { data, pagination: { offset: offset + start, limit, total: items.pagination.total } };
    // Always deliver the requested page. Stop before a large evidence payload
    // would exceed the review budget. Resume at the next unsent offset.
    if (canGroup) bytes += Buffer.byteLength(JSON.stringify(page)) + (start ? 1 : 0); // comma between pages
    if (start && bytes > 3 * 1024 * 1024) break;
    review.pages.push(page);
  }
  return review;
}

function parsedJobId(jobId: string) {
  return parseWithSchema(takeoffJobIdSchema, jobId, "Identifiant job invalide.");
}

export async function readTakeoffJobSummary(auth: AuthenticatedTakeoffContext, jobId: string) {
  const { supabase, tenantId, tenantRole, userId } = auth;
  const row = await getTakeoffJobDetailByIdOrThrow({ supabase, tenantId, jobId: parsedJobId(jobId) });
  const viewerOf = await readTakeoffResumeViewers({
    supabase, tenantId, member: { userId, tenantRole }, projectIds: [row.project_id],
  });
  return normalizeTakeoffJobSummaryRow(row, tenantRole, viewerOf(row.project_id));
}

async function readJobPage<T, Row>(
  jobId: string,
  input: GetTakeoffJobDetailsQuery,
  resultProjection: ResultProjection<T> | null,
  itemProjection: ItemProjection<Row>
) {
  const auth = await getAuthenticatedTakeoffContext();
  const limit = input.items_limit ?? DEFAULT_TAKEOFF_JOB_ITEMS_LIMIT;
  const offset = input.items_offset ?? 0;
  const scope = { supabase: auth.supabase, tenantId: auth.tenantId, jobId: parsedJobId(jobId) };
  const [job, result, items] = await Promise.all([
    readTakeoffJobSummary(auth, scope.jobId),
    resultProjection && getTakeoffResultByJobId(scope, resultProjection),
    readItemPage({ ...scope, limit, offset }, itemProjection),
  ]);
  return { job, result, items: { data: items.data, pagination: { limit, offset, total: items.total } } };
}
