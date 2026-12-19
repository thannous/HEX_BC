import "server-only";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { AWAITING_REVIEW_STATES } from "@/lib/estimates/assembly-review";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";

/**
 * How many ouvrages of the active company wait for a validation, for a member who may validate them (the roles the
 * review route accepts); 0 for the others, whom the notice would send to a control they cannot make. A failed count
 * shows no notice: the notifications page is not held back by it.
 */
export async function countAssembliesAwaitingReview(): Promise<number> {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedTenantContext();
  if (!canWriteEstimateWorkflows(tenantRole)) return 0;
  const { count, error } = await supabase.from("estimate_assemblies")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId).in("review_state", [...AWAITING_REVIEW_STATES]);
  if (error) {
    console.error("assembly_review.awaiting_count_failed");
    return 0;
  }
  return count ?? 0;
}
