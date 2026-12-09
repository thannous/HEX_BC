import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { requestMemo } from "@/lib/supabase/request-memo";
import type { Database } from "@/types/database";

/**
 * The two rows of one analysis that the review's checks each read, with the member's session: the job (its affaire, its
 * version, its launch request, the name and dates the review shows, the measurement basis its preparation recorded) and
 * its launch request (its affaire, the list it sealed). Read once per server request for the same member's client and
 * shared by the review's scope (version-access-server.ts), its link's facts (review-link-server.ts) and the analysis's
 * opening (analysis-review-server.ts), each applying its own conditions to them as it did on its own read: nothing here
 * is a check. A failed read is never kept (requestMemo).
 */

type Client = SupabaseClient<Database>;

const failed = (answer: { error: unknown }) => Boolean(answer.error);

// One literal, so that the client types the row; the preparation's one field the review shows, not the whole snapshot.
const JOB_COLUMNS = "id,project_id,estimate_version_id,launch_request_id,source_file_name,created_at,completed_at,measurement_basis:preparation_snapshot->preparation->conventions->>measurement_basis";

/** The job, in the member's tenant, as `{ data, error }`. */
export const readAnalysisJobRow = requestMemo(async (supabase: Client, tenantId: string, jobId: string) =>
  await supabase.from("takeoff_jobs").select(JOB_COLUMNS).eq("tenant_id", tenantId).eq("id", jobId).maybeSingle(), { failed });

/** The job's launch request, in the member's tenant, as `{ data, error }`. */
export const readAnalysisLaunchRequestRow = requestMemo(async (supabase: Client, tenantId: string, requestId: string) =>
  await supabase.from("takeoff_launch_requests").select("id,project_id,item_list_revision_id")
    .eq("tenant_id", tenantId).eq("id", requestId).maybeSingle(), { failed });
