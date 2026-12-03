import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { mapSupabaseError } from "@/lib/http/api-response";
import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import type { Database } from "@/types/database";

import type { TakeoffAnalysisReview } from "./analysis-settings-contract";

type Scope = { tenantId: string; projectId: string; jobIds: readonly string[] };
const PREVIEW_SIZE = 3;
const READ_FAILURE = "Impossible de lire les postes de cette analyse.";

async function readListReview(client: SupabaseClient<Database>, scope: Scope, revisionId: string): Promise<TakeoffAnalysisReview | null> {
  const { tenantId, projectId, jobIds } = scope;
  // These are the outcomes sealed by this reading, counted on each plan.
  const [measured, pending, notMeasured] = await Promise.all([
    client.from("takeoff_item_answers").select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId).eq("project_id", projectId).eq("list_revision_id", revisionId)
      .in("job_id", jobIds).eq("comparison_only", false).eq("outcome", "measured"),
    client.from("takeoff_item_answers").select("id, item_id, job_id, candidate_quantity, candidate_unit", { count: "exact" })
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
  const { data: entries, error: entriesError } = await client.from("takeoff_list_revision_entries").select("item_id, label")
    .eq("tenant_id", tenantId).eq("project_id", projectId).eq("revision_id", revisionId).in("item_id", sample.map((row) => row.item_id));
  if (entriesError) throw mapSupabaseError(entriesError, READ_FAILURE);
  const labels = new Map((entries ?? []).map(({ item_id, label }) => [item_id, label]));

  return {
    ...counts,
    points: sample.flatMap((row) => {
      const label = labels.get(row.item_id);
      return label ? [{ id: row.id, label, quantity: row.candidate_quantity, unit: row.candidate_unit,
        target: { kind: "answer", itemId: row.item_id, answerId: row.id, jobId: row.job_id },
        reason: "Quantité à confirmer ou à remesurer" }] : [];
    }),
  };
}

async function readFreeReview(client: SupabaseClient<Database>, { tenantId, jobIds }: Scope): Promise<TakeoffAnalysisReview | null> {
  const [measured, pending] = await Promise.all([
    client.from("takeoff_items").select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId).eq("is_excluded", false).in("job_id", jobIds).eq("is_verified", true).eq("rules_stale", false),
    client.from("takeoff_items").select("id, job_id, designation, quantity, unit, rules_stale, metadata, is_excluded, exclusion_reason", { count: "exact" })
      .eq("tenant_id", tenantId).in("job_id", jobIds)
      .or("and(is_excluded.eq.false,or(is_verified.eq.false,rules_stale.eq.true)),and(is_excluded.eq.true,metadata->arrival_review.not.is.null)")
      .order("id").limit(PREVIEW_SIZE),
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
