import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { mapSupabaseError } from "@/lib/http/api-response";
import type { Database } from "@/types/database";
import { readAnalysisJobRow, readAnalysisLaunchRequestRow } from "./analysis-job-rows-server";
import type { TakeoffLinkJobFacts } from "./review-link";
import { UUID_PATTERN as UUID } from "@/lib/value-guards";

/**
 * What the server proves of a link's job, with the member's session (the rules of the jobs, their requests, the answers
 * and the send's targets: every reader of the affaire reads them), after the review's own access check. A job is read
 * against the list when its launch request sealed the affaire's list (`item_list_revision_id`, recorded at its
 * admission). Nothing here is a right: it only decides which screen shows what the member may already read.
 */

type Client = SupabaseClient<Database>;

const CHUNK = 200;

function readFailure(error: { code?: string; message: string }): never {
  throw mapSupabaseError({ ...error, code: error.code ?? "UNKNOWN" }, "Impossible de retrouver l’analyse de ce lien.");
}

const chunks = <T,>(values: readonly T[]) => Array.from({ length: Math.ceil(values.length / CHUNK) },
  (_, index) => values.slice(index * CHUNK, (index + 1) * CHUNK));

/** The jobs among these that were read against their affaire's list, as the member reads them (two reads per 200 jobs). */
export async function readTakeoffJobsReadingList(supabase: Client, tenantId: string, jobIds: readonly (string | null)[]) {
  const ids = [...new Set(jobIds.filter((id): id is string => typeof id === "string" && UUID.test(id)).map((id) => id.toLowerCase()))];
  const reading = new Set<string>();
  for (const part of chunks(ids)) {
    const { data: jobs, error } = await supabase.from("takeoff_jobs").select("id, launch_request_id")
      .eq("tenant_id", tenantId).in("id", part).not("launch_request_id", "is", null);
    if (error) readFailure(error);
    const requests = [...new Set((jobs ?? []).map((job) => job.launch_request_id!.toLowerCase()))];
    if (!requests.length) continue;
    const { data: lists, error: listError } = await supabase.from("takeoff_launch_requests").select("id")
      .eq("tenant_id", tenantId).in("id", requests).not("item_list_revision_id", "is", null);
    if (listError) readFailure(listError);
    const sealed = new Set((lists ?? []).map((request) => request.id.toLowerCase()));
    for (const job of jobs ?? []) if (sealed.has(job.launch_request_id!.toLowerCase())) reading.add(job.id.toLowerCase());
  }
  return reading;
}

/**
 * The same, for a screen that only builds links from it (the radar, the approvals queue, the notifications): a read that
 * fails classifies nothing, and each link keeps today's address, which the review's resolver redirects for a job read
 * against the list. The screen never falls with this optional read.
 */
export async function readTakeoffJobsReadingListOrNone(supabase: Client, tenantId: string, jobIds: readonly (string | null)[]) {
  try {
    return await readTakeoffJobsReadingList(supabase, tenantId, jobIds);
  } catch {
    return new Set<string>();
  }
}

/** Whether these launch requests sealed their affaire's list, as the member reads them. */
export async function readTakeoffRequestsReadingList(supabase: Client, tenantId: string, requestIds: readonly (string | null)[]) {
  const ids = [...new Set(requestIds.filter((id): id is string => typeof id === "string" && UUID.test(id)).map((id) => id.toLowerCase()))];
  const sealed = new Set<string>();
  for (const part of chunks(ids)) {
    const { data, error } = await supabase.from("takeoff_launch_requests").select("id")
      .eq("tenant_id", tenantId).in("id", part).not("item_list_revision_id", "is", null);
    if (error) readFailure(error);
    for (const request of data ?? []) sealed.add(request.id.toLowerCase());
  }
  return sealed;
}

/**
 * The facts of a review link's job, once the review's access check passed for this affaire, job and version: whether it
 * read the list, the plan it read (the logical identity its answers name, as the table names plans), and for an estimate
 * line of the link's version the item the send by item wrote it from (its live target), with whether this job answered
 * that item and whether the affaire's latest list still holds it. A line that is not an identifier, or that no live
 * target of this tenant, affaire and version names, names no item.
 */
export async function readTakeoffReviewLinkFacts(input: { supabase: Client; tenantId: string; projectId: string; jobId: string;
  versionId: string | null; line: string | null }): Promise<TakeoffLinkJobFacts> {
  const { supabase, tenantId, projectId } = input;
  if (!UUID.test(input.jobId)) return { readsList: false };
  const jobId = input.jobId.toLowerCase();
  // The rows the review's scope and the analysis's opening read too, shared within the request (analysis-job-rows-server.ts).
  const { data: job, error: jobError } = await readAnalysisJobRow(supabase, tenantId, jobId);
  if (jobError) readFailure(jobError);
  if (!job?.launch_request_id) return { readsList: false };
  const { data: request, error: requestError } = await readAnalysisLaunchRequestRow(supabase, tenantId,
    job.launch_request_id.toLowerCase());
  if (requestError) readFailure(requestError);
  if (!request?.item_list_revision_id) return { readsList: false };
  const { data: answers, error } = await supabase.from("takeoff_item_answers").select("plan_logical_id")
    .eq("tenant_id", tenantId).eq("project_id", projectId).eq("job_id", jobId).limit(1);
  if (error) readFailure(error);
  const planKey = answers?.[0]?.plan_logical_id?.toLowerCase() ?? null;
  if (!input.line || !UUID.test(input.line) || !input.versionId) return { readsList: true, planKey, line: null };
  const { data: target, error: targetError } = await supabase.from("takeoff_item_send_targets").select("item_id")
    .eq("tenant_id", tenantId).eq("project_id", projectId).eq("version_id", input.versionId)
    .eq("estimate_item_id", input.line.toLowerCase()).maybeSingle();
  if (targetError) readFailure(targetError);
  if (!target) return { readsList: true, planKey, line: null };
  const itemId = target.item_id.toLowerCase();
  const [{ data: answered, error: answeredError }, { data: latest, error: latestError }] = await Promise.all([
    supabase.from("takeoff_item_answers").select("id")
      .eq("tenant_id", tenantId).eq("project_id", projectId).eq("job_id", jobId).eq("item_id", itemId).limit(1),
    // The affaire's latest list, the one the table and the detail read: an item withdrawn since it was sent is not there.
    supabase.from("takeoff_list_revisions").select("id")
      .eq("tenant_id", tenantId).eq("project_id", projectId).order("revision", { ascending: false }).limit(1),
  ]);
  if (answeredError) readFailure(answeredError);
  if (latestError) readFailure(latestError);
  const revisionId = latest?.[0]?.id ?? null;
  let listed = false;
  if (revisionId) {
    const { data: entry, error: entryError } = await supabase.from("takeoff_list_revision_entries").select("item_id")
      .eq("tenant_id", tenantId).eq("project_id", projectId).eq("revision_id", revisionId).eq("item_id", itemId).limit(1);
    if (entryError) readFailure(entryError);
    listed = Boolean(entry?.length);
  }
  return { readsList: true, planKey, line: { itemId, answered: Boolean(answered?.length), withdrawn: !listed } };
}

/** The same for requests, for the notifications: a read that fails classifies nothing (today's link). */
export async function readTakeoffRequestsReadingListOrNone(supabase: Client, tenantId: string, requestIds: readonly (string | null)[]) {
  try {
    return await readTakeoffRequestsReadingList(supabase, tenantId, requestIds);
  } catch {
    return new Set<string>();
  }
}
