import "server-only";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { mapSupabaseError } from "@/lib/http/api-response";
import { toTakeoffNoticeOutcome } from "@/lib/takeoff/completion-outcome";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { readTakeoffRequestsReadingListOrNone } from "@/lib/takeoff/review-link-server";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { ServerSupabaseClient } from "@/lib/auth/tenant-context";
import { CONTROL_HOLD } from "./control-hold";

const PAGE_SIZE = 30;

// A historical completion and the work still waiting now are different. Count only the jobs
// readable under this viewer's RLS and belonging to these notices, never the whole affaire.
async function openControls(supabase: ServerSupabaseClient, tenantId: string,
  notices: { job_id: string | null; request_id: string | null }[]) {
  const requests = notices.flatMap(row => row.request_id ? [row.request_id] : []);
  const ids = notices.flatMap(row => row.job_id ? [row.job_id] : []);
  const totals = new Map<string, number>();
  const read = async (column: "id" | "launch_request_id", values: string[]) => {
    if (!values.length) return;
    const result = await readAllRows(() => supabase.from("takeoff_jobs")
      .select("id,launch_request_id,held:takeoff_items!takeoff_items_job_id_fkey(count)", { count: "exact" })
      .eq("tenant_id", tenantId).eq("status", "completed").in(column, values)
      .eq("held.is_excluded", true).eq("held.exclusion_reason", CONTROL_HOLD)
      .not("held.metadata->>interrupted_control", "is", null));
    if (result.error) throw result.error;
    const jobs = result.data ?? [];
    const gaps = await readAllRowsInChunks(jobs.map(job => job.id), chunk => supabase.from("takeoff_poste_holds")
      .select("id,job_id", { count: "exact" }).eq("tenant_id", tenantId).in("job_id", chunk));
    if (gaps.error) throw gaps.error;
    const missing = new Map<string, number>();
    for (const { job_id } of gaps.data ?? []) {
      if (job_id) missing.set(job_id, (missing.get(job_id) ?? 0) + 1);
    }
    for (const job of jobs) {
      const key = job[column];
      if (key) totals.set(key, (totals.get(key) ?? 0) + (job.held[0]?.count ?? 0) + (missing.get(job.id) ?? 0));
    }
  };
  await Promise.all([read("id", ids), read("launch_request_id", requests)]);
  return totals;
}

export async function listTakeoffCompletionNotifications(page: number) {
  const { supabase, tenantId } = await getAuthenticatedTenantContext();
  const { data, error } = await supabase.from("takeoff_completion_notifications")
    .select(`id, outcome, finished_at, read_at, delivery_state, project_id,
      job_id, subject_kind, request_id, reason_code,
      project:estimate_projects!takeoff_completion_project_fkey(name),
      job:takeoff_jobs!takeoff_completion_job_fkey(estimate_version_id, error_code)`)
    .eq("tenant_id", tenantId)
    .order("finished_at", { ascending: false }).order("id", { ascending: false })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (error) throw mapSupabaseError(error, "Impossible de charger vos notifications.");
  const rows = data ?? [];
  const shown = rows.slice(0, PAGE_SIZE);
  // The requests that read the affaire's list (lot 4): their end opens the table of items. When that read fails, the
  // notifications are listed as they are, each request's end with today's link.
  const [readingList, holds] = await Promise.all([
    readTakeoffRequestsReadingListOrNone(supabase, tenantId,
      shown.map((row) => (row.subject_kind === "request" ? row.request_id : null))),
    openControls(supabase, tenantId, shown).catch(() => null),
  ]);
  const notifications = shown.flatMap((row) => {
    // A launch request's end may be partial: some of its plans were read.
    const outcome = toTakeoffNoticeOutcome(row.outcome);
    const key = (row.subject_kind === "request" ? row.request_id : row.job_id) ?? "";
    return outcome ? [{ ...row, outcome, pendingControls: holds ? holds.get(key) ?? 0 : null,
      readsList: Boolean(row.request_id && readingList.has(row.request_id.toLowerCase())) }] : [];
  });
  return { notifications, hasOlder: rows.length > PAGE_SIZE, takeoffEnabled: await isTakeoffEnabled(tenantId) };
}
