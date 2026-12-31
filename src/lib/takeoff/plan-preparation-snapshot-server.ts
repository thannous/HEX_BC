import "server-only";
import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { canOutlinePage } from "./scope-restrictions";
import type { TakeoffPreparationSnapshot } from "./preparation";

/** Called after checking the member's access to this affaire. The SQL gate also serves admission. */
export async function readPlanPreparationSnapshot(tenantId: string, projectId: string, revision: number, saved?: TakeoffPreparationSnapshot | null) {
  const { data, error } = await createServiceRoleClient().rpc("read_takeoff_plan_preparation", {
    p_tenant_id: tenantId, p_project_id: projectId, p_revision: revision,
  });
  // While the application deploys before the migration, the existing confirmation path still works.
  if (error?.code === "PGRST202") return null;
  if (error) throw mapSupabaseError(error, "Impossible de lire la préparation confirmée dans le brief.");
  const snapshot = data as unknown as TakeoffPreparationSnapshot | null;
  if (!snapshot || !saved || !hasSkippedPlan(saved)) return snapshot;
  // SQL attests the bytes, scales and pages. A view's role also depends on its name. Keep a
  // previously skipped plan aside when an outline now falls on a section or a detail.
  const skipped = new Map(saved.preparation.sources.filter(source => source.kind === "plan" && !source.active &&
    source.selected_in_plan_set).map(source => [source.document_id, source]));
  const { preparation } = snapshot;
  const sources = preparation.sources.map(source => {
    const original = skipped.get(source.document_id);
    if (!original || !source.active || source.kind !== "plan") return source;
    return preparation.scope.plan_areas?.some(area => area.document_id === source.document_id && !canOutlinePage(source, area.page))
      ? original : source;
  });
  return { ...snapshot, preparation: { ...preparation, sources } };
}

/** A plan retained in the dossier, skipped only for the launch that confirmed these options. */
export function hasSkippedPlan(seal: TakeoffPreparationSnapshot | null) {
  return seal?.preparation.sources.some((source) => source.selected_in_plan_set === true) ?? false;
}
