import { mapSupabaseError } from "@/lib/http/api-response";
import { applyTakeoffArrivalSelection } from "@/lib/takeoff/arrival-selection-server";
import {
  TakeoffErrorCode,
  toTakeoffError,
} from "@/lib/takeoff/errors";
import type { NormalizedTakeoffItemForInsert } from "@/lib/takeoff/exchange-normalization";
import type { TakeoffJobProcessingRow } from "@/lib/takeoff/job-lifecycle";
import type { buildLevelCRunMetricRows } from "@/lib/takeoff/level-c-chunk-metrics";
import { publicTakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import { TAKEOFF_LEVEL_A, type ProcessableTakeoffLevel, type Supabase } from "@/lib/takeoff/processing-context";
import {
  annotateAtomicPersistenceRollbackError,
  buildProcessingStatusConflictError,
  fetchCurrentTakeoffJobStatus,
} from "@/lib/takeoff/processing-job-state";
import type { TakeoffExchange } from "@/lib/takeoff/types";
import { saveQuestionSheets } from "@/lib/takeoff/vectors/question-sheets-server";
import { buildTakeoffVectorPersistence, vectorPageWarnings } from "@/lib/takeoff/vectors/worker-persistence-server";
import { writableRuleInputs } from "@/lib/takeoff/rules/contracts";
import { ruleInputsFromDesignation } from "@/lib/takeoff/rules/inputs";
import { hypothesisPreselection } from "@/lib/takeoff/hypothesis";
import { CONTROL_HOLD, interruptedControl } from "./control-hold";
import { isTakeoffRulesEnabled, recomputeTakeoffRulesQuietly } from "@/lib/takeoff/rules/recompute-server";
import type { VectorPageOutcome } from "@/lib/takeoff/vectors/worker-server";

export async function finalizeTakeoffResult(input: {
  supabase: Supabase;
  job: TakeoffJobProcessingRow;
  exchange: TakeoffExchange;
  itemsForInsert: NormalizedTakeoffItemForInsert[];
  tokenCount: number;
  costCents: number;
  durationMs: number;
  totalDurationMs: number;
  completedAt: Date;
  model: string;
  promptVersion: string;
  providerMeta: Record<string, unknown>;
  level: ProcessableTakeoffLevel;
  vector?: readonly VectorPageOutcome[];
  runMetrics?: ReturnType<typeof buildLevelCRunMetricRows>;
}) {
  const withRules = isTakeoffRulesEnabled() && input.level !== TAKEOFF_LEVEL_A;
  const items = input.itemsForInsert.map((item) => {
    const ruleInputs = withRules ? writableRuleInputs(ruleInputsFromDesignation({
      designation: item.designation, unit: item.unit, quantity: item.quantity, evidence: item.evidence,
      category: typeof item.metadata.category === "string" ? item.metadata.category : null,
    })) : null;
    const held = interruptedControl(item.metadata);
    const metadata = { ...item.metadata,
      ...(ruleInputs ? { rule_inputs: ruleInputs } : {}),
      ...(input.level === TAKEOFF_LEVEL_A || held ? {} : { arrival_policy_version: 1 }),
    };
    const preselection = held ? { is_excluded: true, exclusion_reason: CONTROL_HOLD } : hypothesisPreselection({ metadata });
    return {
      ...item,
      id: crypto.randomUUID(),
      metadata,
      is_excluded: preselection?.is_excluded ?? false,
      exclusion_reason: preselection?.exclusion_reason ?? null,
      rules_stale: ruleInputs !== null,
    };
  });
  // The pages a file left unread are only told: a job that read none sends no vector reading.
  const vectorPages = input.vector?.filter((outcome) => !outcome.unreadPages);
  const vector = vectorPages?.length ? buildTakeoffVectorPersistence(vectorPages, items, { arrivalPolicy: true }) : null;
  const warnings = [...input.exchange.warnings, ...vectorPageWarnings(input.vector ?? [])];
  const { data, error } = await input.supabase.rpc("finalize_local_takeoff_result" as never, {
    p_job_id: input.job.id,
    p_tenant_id: input.job.tenant_id,
    p_lease_token: input.job.processing_lease_token,
    p_completed_at: input.completedAt.toISOString(),
    p_model: input.model,
    p_prompt_version: input.promptVersion,
    p_result: {
      extracted_json: input.exchange,
      warnings,
      tables: input.exchange.tables ?? [],
      provider_meta: {
        ...input.providerMeta,
        ...(input.job.preparation_snapshot ? { preparation_snapshot: publicTakeoffPreparationSnapshot(input.job.preparation_snapshot) } : {}),
      },
      confidence: input.exchange.confidence ?? null,
      token_count: input.tokenCount,
      cost_cents: input.costCents,
      duration_ms: input.durationMs,
      job_duration_ms: input.totalDurationMs,
      run_metrics: input.runMetrics,
    },
    p_items: items,
    ...(vector ? { p_vector: vector } : {}),
  } as never);
  if (error) {
    const failure = toTakeoffError(mapSupabaseError(error, "Impossible de finaliser le résultat takeoff."), {
      fallbackCode: TakeoffErrorCode.INTERNAL_ERROR, retryable: false, jobId: input.job.id, level: input.level,
    });
    throw input.level === TAKEOFF_LEVEL_A ? annotateAtomicPersistenceRollbackError(failure) : failure;
  }
  if (typeof data !== "string") {
    const currentStatus = await fetchCurrentTakeoffJobStatus(input);
    throw buildProcessingStatusConflictError({
      jobId: input.job.id, currentStatus, operation: "complete_job", level: input.level,
    });
  }

  if (input.level !== TAKEOFF_LEVEL_A) {
    const selected = new Set(vector?.choices.filter(choice => choice.origin === "vector" && !choice.excluded).map(choice => choice.id));
    if (withRules && vector?.items.some(item => selected.has(item.id) && "arrival_evidence" in item.metadata && item.metadata.arrival_evidence === true)) {
      await applyTakeoffArrivalSelection({ supabase: input.supabase, job: input.job });
    }
    await saveQuestionSheets({ supabase: input.supabase, job: input.job, resultId: data, outcomes: input.vector ?? [] });
    await refreshTakeoffRulesAfterResult(input);
  }
  return { resultId: data, itemsCount: input.itemsForInsert.length, warningsCount: warnings.length };
}

/**
 * Once a result and its notice have committed: the rules refreshed, best effort; a job without a version refreshes the
 * rules of its own affaire's job. The same for both measuring orders.
 */
export async function refreshTakeoffRulesAfterResult(input: {
  supabase: Supabase;
  job: Pick<TakeoffJobProcessingRow, "id" | "tenant_id" | "estimate_version_id" | "project_id">;
}) {
  const { estimate_version_id, project_id, id } = input.job;
  const scope = estimate_version_id !== null
    ? { estimateVersionId: estimate_version_id }
    : project_id ? { projectId: project_id, jobId: id } : null;
  if (scope) await recomputeTakeoffRulesQuietly({
    tenantId: input.job.tenant_id, ...scope, context: "worker", supabase: input.supabase,
  });
}
