import "server-only";

import type { ServerSupabaseClient } from "@/lib/auth/tenant-context";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { DownloadedTakeoffFile } from "@/lib/takeoff/source-loader";
import { NETWORK_CODES, type NetworkCode } from "@/lib/takeoff/trade-keys";
import type { ReviewAnswer } from "@/lib/takeoff/vectors/review-questions";

// The pens members said of a plan file's pages (« cette couleur est l’EF », user-correspondence-server.ts; « ce n’est pas
// du tuyau », review-questions-server.ts), for a new reading of the same files: the worker reads each page with its plan
// page's kept answers, as source « user » (worker-server.ts). A row withdrawn, or of a network the reader no longer
// knows, is left out.

/** Plan file id → page (1-based) → reading group id → what a member said of it: a network, or « autre », no pipe. */
export type PlanCorrespondences = ReadonlyMap<string, ReadonlyMap<number, ReadonlyMap<string, ReviewAnswer>>>;

type PlanPens = Map<string, Map<number, Map<string, ReviewAnswer>>>;

const NETWORKS = new Set<string>(NETWORK_CODES);

type Row = { id: string; plan_file_id: string; source_page: number; group_id: string; network: string };

function keep(byPlan: PlanPens, row: Omit<Row, "id" | "network">, answer: ReviewAnswer) {
  const pages = byPlan.get(row.plan_file_id) ?? new Map<number, Map<string, ReviewAnswer>>();
  byPlan.set(row.plan_file_id, pages);
  const pens = pages.get(row.source_page) ?? new Map<string, ReviewAnswer>();
  pages.set(row.source_page, pens);
  pens.set(row.group_id, answer);
}

export async function readPlanCorrespondences(supabase: ServerSupabaseClient, tenantId: string,
  planFileIds: readonly string[]): Promise<PlanPens> {
  const byPlan: PlanPens = new Map();
  if (planFileIds.length === 0) return byPlan;
  const read = await readAllRowsInChunks(planFileIds, (ids) => supabase.from("takeoff_vector_correspondences")
    .select("id,plan_file_id,source_page,group_id,network", { count: "exact" })
    .eq("tenant_id", tenantId).in("plan_file_id", ids).is("removed_at", null));
  if (read.error) throw mapSupabaseError(read.error, "Impossible de lire les couleurs associées du plan.");
  for (const row of (read.data ?? []) as Row[]) {
    if (NETWORKS.has(row.network)) keep(byPlan, row, row.network as NetworkCode);
  }
  return byPlan;
}

/** The pens said to be no pipe, beside the networks: read apart, so that a database without them yet still gives these. */
async function readPlanDismissals(supabase: ServerSupabaseClient, tenantId: string, planFileIds: readonly string[]) {
  const read = await readAllRowsInChunks(planFileIds, (ids) => supabase.from("takeoff_vector_dismissals")
    .select("id,plan_file_id,source_page,group_id", { count: "exact" })
    .eq("tenant_id", tenantId).in("plan_file_id", ids).is("removed_at", null));
  if (read.error) throw mapSupabaseError(read.error, "Impossible de lire les tracés écartés du plan.");
  return read.data ?? [];
}

/** What members said of the pens of these plan files, networks and « autre » together. A read that fails throws, unlike a job's. */
export async function readPlanAnswers(supabase: ServerSupabaseClient, tenantId: string, planFileIds: readonly string[]): Promise<PlanCorrespondences> {
  const [answers, dismissals] = await Promise.all([readPlanCorrespondences(supabase, tenantId, planFileIds), readPlanDismissals(supabase, tenantId, planFileIds)]);
  for (const row of dismissals) keep(answers, row, "autre");
  return answers;
}

/**
 * The kept pens of a job's plan files, as readTakeoffVectorPages takes them: none for a job without plan file. A read
 * that fails (a database without the migration yet) reads the pages without them, as before, and says so in the log.
 */
export async function keptPensOfJob(supabase: ServerSupabaseClient, job: { id: string; tenant_id: string },
  source: Pick<DownloadedTakeoffFile, "originalPdfSources">): Promise<{ correspondences?: PlanCorrespondences }> {
  const planFileIds = [...new Set((source.originalPdfSources ?? [])
    .flatMap(({ document }) => document.kind === "plan_file" ? [document.plan_file_id] : []))];
  if (planFileIds.length === 0) return {};
  const unread = (what: "correspondences" | "dismissals", error: unknown) => {
    console.error(`takeoff.vector.${what}_unread`, { job_id: job.id, tenant_id: job.tenant_id,
      message: (error instanceof Error ? error.message : String(error)).slice(0, 500) });
  };
  const [networks, dismissals] = await Promise.allSettled([readPlanCorrespondences(supabase, job.tenant_id, planFileIds),
    readPlanDismissals(supabase, job.tenant_id, planFileIds)]);
  if (networks.status === "rejected") {
    unread("correspondences", networks.reason);
    return {};
  }
  if (dismissals.status === "rejected") unread("dismissals", dismissals.reason);
  else for (const row of dismissals.value) keep(networks.value, row, "autre");
  return { correspondences: networks.value };
}
