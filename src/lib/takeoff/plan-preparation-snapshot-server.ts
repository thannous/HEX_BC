import "server-only";
import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { TakeoffPreparationSnapshot } from "./preparation";

/** Called after checking the member's access to this affaire. The SQL gate also serves admission. */
export async function readPlanPreparationSnapshot(tenantId: string, projectId: string, revision: number) {
  const { data, error } = await createServiceRoleClient().rpc("read_takeoff_plan_preparation", {
    p_tenant_id: tenantId, p_project_id: projectId, p_revision: revision,
  });
  // While the application deploys before the migration, the existing confirmation path still works.
  if (error?.code === "PGRST202") return null;
  if (error) throw mapSupabaseError(error, "Impossible de lire la préparation confirmée dans le brief.");
  return data as unknown as TakeoffPreparationSnapshot | null;
}

/** A plan retained in the dossier, skipped only for the launch that confirmed these options. */
export function hasSkippedPlan(seal: TakeoffPreparationSnapshot | null) {
  return seal?.preparation.sources.some((source) => source.selected_in_plan_set === true) ?? false;
}
