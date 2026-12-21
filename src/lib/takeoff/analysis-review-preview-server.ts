import { PLAN_SELECTION_LIMIT } from "@/lib/takeoff/plan-selection-limit";
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { mapSupabaseError } from "@/lib/http/api-response";
import { HAND_ANALYSIS_ITEM_STATE, HAND_ANALYSIS_REASON } from "@/lib/takeoff/hand-analysis-contracts";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { readAllRows } from "@/lib/supabase/read-all";
import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import { ITEM_LINE_DECISIONS, ITEM_REVIEW_LIMITS } from "@/lib/takeoff/item-table";
import { getPlanFileDisplayName } from "@/lib/takeoff/plan-file-display-name";
import { asRecord } from "@/lib/value-guards";
import type { PlanAnchor } from "./plan-reading-provenance";
import type { Database } from "@/types/database";

import type { TakeoffAnalysisPlanReview, TakeoffAnalysisReview } from "./analysis-settings-contract";

type Scope = { tenantId: string; projectId: string; jobIds: readonly string[]; sourceName?: string; file?: PlanAnchor | null };
const PREVIEW_SIZE = 3;
const READ_FAILURE = "Impossible de lire les postes de cette analyse.";
const REVIEW_READ_CONCURRENCY = 2;

/** Plan files are read through the member's policy, never through the service role. */
async function readPlanNames(client: SupabaseClient<Database>, tenantId: string, fileIds: readonly string[]) {
  const { data, error } = await selectInChunks(fileIds, (ids) =>
    client.from("plan_files").select("id,file_name,metadata").eq("tenant_id", tenantId).in("id", ids));
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  return new Map(data.map(({ id, file_name, metadata }) =>
    [id, getPlanFileDisplayName({ file_name, metadata: asRecord(metadata) })]));
}

async function readListReview(client: SupabaseClient<Database>, scope: Scope, revisionId: string): Promise<TakeoffAnalysisReview | null> {
  const { tenantId, projectId, jobIds } = scope;
  // These are the outcomes sealed by this reading, counted on each plan.
  const [measured, pending, notMeasured] = await Promise.all([
    client.from("takeoff_item_answers").select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId).eq("project_id", projectId).eq("list_revision_id", revisionId)
      .in("job_id", jobIds).eq("comparison_only", false).eq("outcome", "measured"),
    client.from("takeoff_item_answers").select("id, item_id, job_id, plan_file_id, candidate_quantity, candidate_unit, reason_code", { count: "exact" })
      .eq("tenant_id", tenantId).eq("project_id", projectId).eq("list_revision_id", revisionId)
      .in("job_id", jobIds).eq("comparison_only", false).eq("outcome", "uncertain").order("item_id").order("id").limit(PREVIEW_SIZE),
    client.from("takeoff_item_answers").select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId).eq("project_id", projectId).eq("list_revision_id", revisionId)
      .in("job_id", jobIds).eq("comparison_only", false).eq("outcome", "not_found"),
  ]);
  const error = measured.error ?? pending.error ?? notMeasured.error;
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  const counts = { measured: measured.count ?? 0, pending: pending.count ?? 0, notMeasured: notMeasured.count ?? 0 };
  if (counts.measured + counts.pending + counts.notMeasured === 0) return null;

  const sample = pending.data ?? [];
  if (sample.length === 0) return { ...counts, points: [] };
  const [{ data: entries, error: entriesError }, planNames] = await Promise.all([
    client.from("takeoff_list_revision_entries").select("item_id, label")
      .eq("tenant_id", tenantId).eq("project_id", projectId).eq("revision_id", revisionId).in("item_id", sample.map((row) => row.item_id)),
    readPlanNames(client, tenantId, sample.map((row) => row.plan_file_id)).catch(() => new Map<string, string>()),
  ]);
  if (entriesError) throw mapSupabaseError(entriesError, READ_FAILURE);
  const labels = new Map((entries ?? []).map(({ item_id, label }) => [item_id, label]));

  return {
    ...counts,
    points: sample.flatMap((row) => {
      const label = labels.get(row.item_id);
      const planName = planNames.get(row.plan_file_id);
      return label ? [{ id: row.id, label, quantity: row.candidate_quantity, unit: row.candidate_unit,
        ...(planName ? { planName } : {}),
        target: { kind: "answer", itemId: row.item_id, answerId: row.id, jobId: row.job_id },
        // A plan opened by hand was never read: its postes are to measure, not a reading's doubt.
        reason: row.reason_code === HAND_ANALYSIS_REASON ? HAND_ANALYSIS_ITEM_STATE : "Quantité à confirmer ou à remesurer" }] : [];
    }),
  };
}

async function readFreeReview(client: SupabaseClient<Database>, { tenantId, jobIds, sourceName, file }: Scope): Promise<TakeoffAnalysisReview | null> {
  const measuredQuery = client.from("takeoff_items").select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId).eq("is_excluded", false).in("job_id", jobIds).eq("is_verified", true).eq("rules_stale", false);
  const pendingQuery = client.from("takeoff_items").select("id, job_id, designation, quantity, unit, rules_stale, metadata, is_excluded, exclusion_reason", { count: "exact" })
    .eq("tenant_id", tenantId).in("job_id", jobIds)
    .or("and(is_excluded.eq.false,or(is_verified.eq.false,rules_stale.eq.true)),and(is_excluded.eq.true,metadata->arrival_review.not.is.null)")
    .order("id").limit(PREVIEW_SIZE);
  if (file) {
    const id = `metadata->source_document->>plan_file_id.eq.${file.id}`;
    const filter = file.name ? `${id},and(metadata->source_document->>plan_file_id.is.null,source_file_name.eq.${JSON.stringify(file.name)})` : id;
    measuredQuery.or(filter);
    pendingQuery.or(filter);
  }
  const [measured, pending] = await Promise.all([
    sourceName ? measuredQuery.eq("source_file_name",sourceName) : measuredQuery,
    sourceName ? pendingQuery.eq("source_file_name",sourceName) : pendingQuery,
  ]);
  const error = measured.error ?? pending.error;
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  if (!measured.count && !pending.count) return null;
  return {
    measured: measured.count ?? 0,
    pending: pending.count ?? 0,
    notMeasured: 0,
    points: (pending.data ?? []).map((row) => ({
      id: row.id, label: row.designation, quantity: row.quantity, unit: row.unit,
      target: { kind: "item", itemId: row.id, jobId: row.job_id },
      reason: takeoffArrivalReview(row)?.reason ?? (row.rules_stale ? "Contrôles à actualiser" : "Quantité proposée à vérifier"),
    })),
  };
}

/** A read-only preview of the results of these jobs, with the member's session. */
export async function readTakeoffAnalysisReview(client: SupabaseClient<Database>, scope: Scope, revisionId: string | null) {
  if (scope.jobIds.length === 0) return null;
  return revisionId ? readListReview(client, scope, revisionId) : readFreeReview(client, scope);
}

type PlanAnswer = { id: string; item_id: string; job_id: string; plan_logical_id: string; plan_file_id: string; outcome: string };
type PlanReviewJob = { id: string; sent: boolean };
type ReviewCounts = Pick<TakeoffAnalysisPlanReview, "total" | "toDecide">;
const UNKNOWN_COUNTS: ReviewCounts = { total: null, toDecide: null };

async function currentPlanReviewCounts(client: SupabaseClient<Database>, scope: Omit<Scope, "jobIds">,
  plan: Omit<TakeoffAnalysisPlanReview, keyof ReviewCounts>, answers: readonly PlanAnswer[]): Promise<ReviewCounts> {
  if (plan.sent) return { total: null, toDecide: 0 };
  if (answers.length > ITEM_REVIEW_LIMITS.items) return UNKNOWN_COUNTS;
  const byItem = new Map(answers.map((answer) => [answer.item_id, answer]));
  if (byItem.size !== answers.length) return UNKNOWN_COUNTS;
  // The same SQL decision as the Atelier, limited to the postes this job answered. An entry, withdrawn acceptance or
  // stale verified count is already considered by the table's effective decision. Readings are used only to prove scope.
  const { data, error } = await client.rpc("read_takeoff_item_table", {
    p_tenant_id: scope.tenantId, p_project_id: scope.projectId, p_plan_logical_id: plan.planKey,
    p_item_ids: [...byItem.keys()], p_offset: 0, p_limit: byItem.size,
  }).select("item_id,decision,readings");
  if (error || data?.length !== byItem.size) return UNKNOWN_COUNTS;
  let total = 0;
  let toDecide = 0;
  for (const row of data) {
    const sealed = byItem.get(row.item_id);
    const current = Array.isArray(row.readings) && row.readings.some((reading) => {
      const value = asRecord(reading);
      const answer = asRecord(value?.answer);
      return value?.plan_logical_id === plan.planKey && answer?.job_id === plan.jobId && answer?.answer_id === sealed?.id;
    });
    if (!sealed || !current || !ITEM_LINE_DECISIONS.some((decision) => decision === row.decision)) return UNKNOWN_COUNTS;
    byItem.delete(row.item_id);
    if (sealed.outcome === "not_found") continue;
    total++;
    if (row.decision === "pending") toDecide++;
  }
  return { total, toDecide };
}

/** Current human decisions separately from the immutable, historical IA outcomes above. */
export async function readAnalysisPlanReviews(client: SupabaseClient<Database>, scope: Omit<Scope, "jobIds">,
  revisionId: string, jobs: readonly PlanReviewJob[]): Promise<TakeoffAnalysisPlanReview[]> {
  // This is an optional overview of one set of plans, not a bulk historical audit across large legacy requests.
  if (!jobs.length || jobs.length > PLAN_SELECTION_LIMIT) return [];
  const maximumAnswers = PLAN_SELECTION_LIMIT * ITEM_REVIEW_LIMITS.items;
  const { data, error, count } = await readAllRows(() =>
    client.from("takeoff_item_answers").select("id,item_id,job_id,plan_logical_id,plan_file_id,outcome", { count: "exact" })
      .eq("tenant_id", scope.tenantId).eq("project_id", scope.projectId).eq("list_revision_id", revisionId)
      .eq("comparison_only", false).in("job_id", jobs.map(({ id }) => id)), { limit: maximumAnswers });
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  if (count == null || count > maximumAnswers) return [];
  const grouped = new Map<string, PlanAnswer[]>();
  for (const answer of data ?? []) {
    const plan = grouped.get(answer.job_id) ?? [];
    plan.push(answer);
    grouped.set(answer.job_id, plan);
  }
  const singlePlans = jobs.flatMap(({ id, sent }) => {
    const answers = grouped.get(id);
    const first = answers?.[0];
    if (!first || !answers || answers.some((answer) => answer.plan_file_id !== first.plan_file_id
      || answer.plan_logical_id !== first.plan_logical_id)) return [];
    return [{ jobId: id, sent, planKey: first.plan_logical_id, fileId: first.plan_file_id, answers }];
  });
  const names = await readPlanNames(client, scope.tenantId, singlePlans.map(({ fileId }) => fileId));
  const plans = singlePlans.flatMap(({ fileId, answers, ...plan }) => {
    const planName = names.get(fileId);
    return planName ? [{ plan: { ...plan, planName }, answers }] : [];
  });
  const followUp: TakeoffAnalysisPlanReview[] = [];
  for (let offset = 0; offset < plans.length; offset += REVIEW_READ_CONCURRENCY) {
    const batch = await Promise.all(plans.slice(offset, offset + REVIEW_READ_CONCURRENCY).map(async ({ plan, answers }) => ({
      ...plan, ...await currentPlanReviewCounts(client, scope, plan, answers),
    })));
    followUp.push(...batch);
  }
  return followUp;
}
