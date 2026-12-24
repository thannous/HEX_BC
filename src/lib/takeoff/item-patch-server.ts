import "server-only";

import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { getTakeoffVerificationReadiness } from "@/lib/takeoff/guards";
import { takeoffHypothesisCause } from "@/lib/takeoff/hypothesis";
import {
  getAuthenticatedTakeoffContext,
  getTakeoffJobDetailByIdOrThrow,
  normalizeTakeoffItemRow,
  TAKEOFF_ITEMS_SELECT,
} from "@/lib/takeoff/job-read-server";
import { recomputeTakeoffRulesQuietly } from "@/lib/takeoff/rules/recompute-server";
import { boundedRuleStates, RULE_STATE_INLINE_MAX } from "@/lib/takeoff/rules/patch-state-budget";
import {
  prepareTakeoffItemPatch,
  takeoffItemBatchPatchSchema,
} from "@/lib/takeoff/item-patch-preparation";
import {
  readTakeoffItemForPatch,
  updateTakeoffItemWithExpectedTimestamp,
} from "@/lib/takeoff/item-patch-repository";
import {
  takeoffItemRuleStateSchema,
  type TakeoffItemRuleState,
} from "@/lib/takeoff/item-response-contracts";
import { takeoffJobIdSchema } from "@/lib/takeoff/schemas";
import {
  assertTakeoffOperatorActionRole,
  parseWithSchema,
} from "@/lib/takeoff/server-helpers";
import type {
  TakeoffItemBatchPatchResponse,
  TakeoffItemBulkSelection,
  TakeoffItemPatchResult,
  TakeoffJobItem,
} from "@/lib/takeoff/types";
import { asRecord } from "@/lib/value-guards";
import { selectColumns } from "@/lib/supabase/select-columns";

/** The saved lines as they stand after the rules ran; a line that cannot be read back keeps its saved answer. */
async function readTakeoffItemsAfterRules(input: {
  supabase: Awaited<ReturnType<typeof getAuthenticatedTakeoffContext>>["supabase"];
  tenantId: string;
  jobId: string;
  itemIds: readonly string[];
}) {
  const { data, error } = await input.supabase.from("takeoff_items").select(TAKEOFF_ITEMS_SELECT)
    .eq("tenant_id", input.tenantId).eq("job_id", input.jobId).in("id", input.itemIds);
  if (error) {
    console.error("takeoff.item_patch.items_after_rules_failed", { job_id: input.jobId, code: error.code ?? null });
    return new Map<string, unknown>();
  }
  return new Map(((data ?? []) as Array<{ id: string }>).map((row) => [row.id, row as unknown]));
}

/** A line's state the review shows and saves from, read with its rule state (TI-677 PR D). */
const TAKEOFF_RULE_STATE_LINE = ["designation", "quantity", "unit", "source_page", "is_excluded", "exclusion_reason", "is_verified",
  "verified_at", "verified_by", "verification_justification", "evidence", "updated_at", "quantity_entered_at", "quantity_entered_by",
  "quantity_entry_category", "quantity_entry_note", "quantity_reductions"] as const;

/**
 * The rule state of every line of the job the rules read (evaluated, or stale awaiting the server), read after the
 * computation: the lines whose rules read the saved ones moved with them (TI-664 L5c). With each line's state and its
 * save (updated_at) as stored (TI-677 PR D): the computation may have reopened a partner (its verification withdrawn)
 * or moved one whose failures grew, and the review saves it from the state it now shows. Null when it cannot be read
 * whole (an error, an unreadable result, more than TAKEOFF_ITEM_RULE_STATES_MAX lines): the review then keeps what
 * it has, and the apply guard still decides on the stored state.
 */
async function readTakeoffRuleStates(input: {
  supabase: Awaited<ReturnType<typeof getAuthenticatedTakeoffContext>>["supabase"];
  tenantId: string;
  jobId: string;
}): Promise<TakeoffItemRuleState[] | null> {
  type Row = Record<string, unknown> & { id: string; rule_results: unknown; rules_evaluated_at: string | null; rules_stale: boolean };
  let rows: Row[];
  try {
    // Every page, checked against the exact count (a short page of the server's max_rows never ends the read).
    const { data, error, count } = await input.supabase.from("takeoff_items")
      .select(selectColumns("id", "rule_results", "rules_evaluated_at", "rules_stale", ...TAKEOFF_RULE_STATE_LINE), { count: "exact" })
      .eq("tenant_id", input.tenantId).eq("job_id", input.jobId)
      .range(0, RULE_STATE_INLINE_MAX);
    if (error) console.error("takeoff.item_patch.rule_states_failed", { job_id: input.jobId, code: error.code ?? null });
    if (error || !Array.isArray(data)) return null;
    if (typeof count !== "number" || count !== data.length || data.length > RULE_STATE_INLINE_MAX) return null;
    rows = data as Row[];
  } catch {
    return null;
  }
  const states: TakeoffItemRuleState[] = [];
  for (const row of rows) {
    if (row.rules_evaluated_at === null && row.rules_stale !== true) continue;
    const state = takeoffItemRuleStateSchema.safeParse({ item_id: row.id, rule_results: row.rule_results,
      rules_evaluated_at: row.rules_evaluated_at, rules_stale: row.rules_stale === true,
      ...Object.fromEntries(TAKEOFF_RULE_STATE_LINE.map((field) => [field, row[field]])) });
    if (!state.success) return null;
    states.push(state.data);
  }
  return boundedRuleStates(states);
}

function bulkInclusionError(item: TakeoffJobItem, selection: TakeoffItemBulkSelection, level: string) {
  const pending = takeoffArrivalReview(item);
  const inputs = asRecord(asRecord(item.metadata)?.rule_inputs);
  const cause = takeoffHypothesisCause(item);
  if (pending && item.quantity_entry_category == null && (cause === "non_observable"
    || (typeof inputs?.non_observable === "string" && inputs.non_observable !== "")
    || item.rule_results?.some(({ code }) => code === "NON_OBSERVABLE_TO_ENTER"))) {
    return "Saisissez la quantité et sa justification dans la revue.";
  }
  if (!pending || ((selection === "estimate" || pending.category === "hypothesis") && cause !== "estimated")) {
    return "Cette ligne n’attend pas d’inclusion dans cette sélection.";
  }
  if (level === "C" && !getTakeoffVerificationReadiness(item).canVerify) {
    return "Renseignez la page source et une preuve avant d’inclure la ligne.";
  }
  return null;
}

export async function batchUpdateTakeoffItems(
  jobId: string,
  body: unknown,
  controlStep?: "record" | "verify"
): Promise<TakeoffItemBatchPatchResponse> {
  const { supabase, tenantId, userId, tenantRole } =
    await getAuthenticatedTakeoffContext();
  assertTakeoffOperatorActionRole(tenantRole);
  const normalizedJobId = parseWithSchema(
    takeoffJobIdSchema,
    jobId,
    "Identifiant job invalide."
  );
  const request = parseWithSchema(
    takeoffItemBatchPatchSchema,
    body,
    "Payload de mise à jour invalide."
  );
  const jobRow = await getTakeoffJobDetailByIdOrThrow({
    supabase,
    tenantId,
    jobId: normalizedJobId,
  });

  if (jobRow.status !== "completed") {
    throw new TakeoffError({
      status: 409,
      code: TakeoffErrorCode.CONFLICT,
      message: "Le job doit être en statut completed pour modifier les items.",
      details: {
        current_status: jobRow.status,
        allowed_statuses: ["completed"],
      },
      retryable: false,
      jobId: normalizedJobId,
    });
  }

  const results: TakeoffItemPatchResult[] = [];
  for (const entry of request.items) {
    try {
      const scope = { supabase, tenantId, jobId: normalizedJobId, itemId: entry.item_id };
      const current = await readTakeoffItemForPatch(scope);
      if (!current.success) {
        results.push({ item_id: entry.item_id, success: false, error: current.error });
        continue;
      }

      const currentItem = normalizeTakeoffItemRow(current.item);
      // The progress panel did not present rule failures for acceptance. Even
      // a normally acceptable overlap must be examined in the full review.
      if (controlStep === "verify" && (currentItem.rules_stale ||
        currentItem.rule_results?.some(rule => rule.status === "fail"))) {
        results.push({ item_id: entry.item_id, success: false, error: "Vérifiez les alertes dans la revue." });
        continue;
      }
      if (request.selection) {
        const error = bulkInclusionError(currentItem, request.selection, jobRow.level);
        if (error) {
          results.push({ item_id: entry.item_id, success: false, error });
          continue;
        }
      }

      const plan = prepareTakeoffItemPatch({
        currentItem,
        entry,
        level: jobRow.level,
        userId,
        updatedAt: new Date().toISOString(),
      });
      if (!plan.success) {
        results.push({ item_id: entry.item_id, success: false, error: plan.error });
        continue;
      }

      const updated = await updateTakeoffItemWithExpectedTimestamp({
        ...scope,
        expectedUpdatedAt: entry.updated_at,
        expectedRulesEvaluatedAt: controlStep === "verify"
          ? currentItem.rules_evaluated_at ?? undefined : entry.expected_rules_evaluated_at,
        selection: request.selection,
        updatePayload: plan.updatePayload,
      });
      if (!updated.success) {
        results.push({ item_id: entry.item_id, success: false, error: updated.error });
        continue;
      }
      // The database journaled each change with the save (audit_takeoff_item_decisions, TI-677 PR D): a save never
      // succeeds without its trace.
      const updatedItem = normalizeTakeoffItemRow(updated.item);
      results.push({ item_id: entry.item_id, success: true, item: updatedItem });
    } catch {
      results.push({
        item_id: entry.item_id,
        success: false,
        error: "Erreur interne lors de la mise à jour de l'item.",
      });
    }
  }

  // The fixed rules read the quantity, its entry, the exclusion and the page (TI-664): computed again for the version, then
  // the saved lines read back with their results and verification (writing them moves updated_at only when it reopens a
  // verified line, TI-677 PR D).
  const saved = results.flatMap((result) => (result.success ? [result.item_id] : []));
  let ruleStates: TakeoffItemRuleState[] | null = null;
  let ruleStatesRefresh = false;
  if (saved.length > 0) {
    const scope = jobRow.estimate_version_id === null
      ? { jobId: jobRow.id, projectId: jobRow.project_id }
      : { estimateVersionId: jobRow.estimate_version_id };
    const outcome = await recomputeTakeoffRulesQuietly({ tenantId, ...scope, context: "item_patch" });
    // A follow-up verification must use the exact revision returned by the locked
    // write. A refresh after the rules could instead pick up another user's edit.
    if (controlStep === "record") return {
      results, succeeded: saved.length, failed: results.length - saved.length,
      rule_states_refresh_required: !outcome || outcome.skipped > 0,
    };
    if (outcome && outcome.lines > 0) {
      const fresh = await readTakeoffItemsAfterRules({ supabase, tenantId, jobId: normalizedJobId, itemIds: saved });
      for (const [index, result] of results.entries()) {
        const item = result.success ? fresh.get(result.item_id) : undefined;
        if (item) results[index] = { item_id: result.item_id, success: true, item: normalizeTakeoffItemRow(item) };
      }
    }
    // The partners of the saved lines too, whether the computation ran or not (a failed one leaves them stale). A
    // version no rule reads (outcome.lines 0) has no rule state to read.
    if (!outcome || outcome.lines > 0) {
      ruleStates = await readTakeoffRuleStates({ supabase, tenantId, jobId: normalizedJobId });
      ruleStatesRefresh = ruleStates === null;
    }
  }

  return {
    results,
    succeeded: results.filter((result) => result.success).length,
    failed: results.filter((result) => !result.success).length,
    ...(ruleStates ? { rule_states: ruleStates } : {}),
    ...(ruleStatesRefresh ? { rule_states_refresh_required: true } : {}),
  };
}
