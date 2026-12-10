import "server-only";

import type { ServerSupabaseClient } from "@/lib/auth/tenant-context";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import { NETWORK_CODES, type NetworkCode } from "@/lib/takeoff/trade-keys";

// The pens members said of a plan file's pages (« cette couleur est l’EF », user-correspondence-server.ts), for a new
// reading of the same files: the worker reads each page with its plan page's kept correspondences, as source « user »
// (worker-server.ts). A row withdrawn, or of a network the reader no longer knows, is left out.

/** Plan file id → page (1-based) → reading group id → network. */
export type PlanCorrespondences = ReadonlyMap<string, ReadonlyMap<number, ReadonlyMap<string, NetworkCode>>>;

const NETWORKS = new Set<string>(NETWORK_CODES);

type Row = { id: string; plan_file_id: string; source_page: number; group_id: string; network: string };

export async function readPlanCorrespondences(supabase: ServerSupabaseClient, tenantId: string,
  planFileIds: readonly string[]): Promise<PlanCorrespondences> {
  const byPlan = new Map<string, Map<number, Map<string, NetworkCode>>>();
  if (planFileIds.length === 0) return byPlan;
  const read = await readAllRowsInChunks(planFileIds, (ids) => supabase.from("takeoff_vector_correspondences")
    .select("id,plan_file_id,source_page,group_id,network", { count: "exact" })
    .eq("tenant_id", tenantId).in("plan_file_id", ids).is("removed_at", null));
  if (read.error) throw mapSupabaseError(read.error, "Impossible de lire les couleurs associées du plan.");
  for (const row of (read.data ?? []) as Row[]) {
    if (!NETWORKS.has(row.network)) continue;
    const pages = byPlan.get(row.plan_file_id) ?? new Map<number, Map<string, NetworkCode>>();
    byPlan.set(row.plan_file_id, pages);
    const pens = pages.get(row.source_page) ?? new Map<string, NetworkCode>();
    pages.set(row.source_page, pens);
    pens.set(row.group_id, row.network as NetworkCode);
  }
  return byPlan;
}
