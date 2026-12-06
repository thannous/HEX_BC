import "server-only";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { AuthenticatedTakeoffContext } from "./job-read-server";

export function currentSurfaceBindings(tenantId: string, jobId: string, pageId: string) {
  return createServiceRoleClient().rpc("takeoff_geometry_price_bindings", {
    p_tenant: tenantId, p_job: jobId, p_page: pageId,
  }, { count: "exact" });
}

/** Match only geometry, contribution IDs and designations already visible to this member.
 * The database validates the revision, dossier stamp, net quantity and unique association. */
export async function retainedSurfaceLabels(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  visibleGeometry: ReadonlyMap<string, string>,
) {
  const labels = new Map<string, string>();
  if (!visibleGeometry.size) return labels;
  const visible = await readAllRowsInChunks([...visibleGeometry.keys()], (chunk) =>
    context.supabase.from("takeoff_items")
      .select("id,designation,geometry_id:metadata->surface_deductions->>geometry_id,page_id:metadata->surface_deductions->>page_id", { count: "exact" })
      .eq("tenant_id", context.tenantId).eq("job_id", jobId)
      .eq("is_excluded", false).is("quantity_entry_category", null)
      .in("metadata->surface_deductions->>geometry_id", chunk),
  );
  if (visible.error) throw mapSupabaseError(visible.error, "Lecture des contributions de surface impossible.");
  const contributions = new Map((visible.data ?? [])
    .filter((r) => typeof r.geometry_id === "string" && visibleGeometry.get(r.geometry_id) === r.page_id)
    .map((r) => [r.id, r]));
  const pages = [...new Set([...contributions.values()].map((row) => row.page_id as string))];
  for (let start = 0; start < pages.length; start += 6) {
    const batch = await Promise.all(pages.slice(start, start + 6).map((pageId) =>
      readAllRows(() => currentSurfaceBindings(context.tenantId, jobId, pageId), { primaryKey: "geometry_id" })));
    for (const result of batch) {
      if (result.error) throw mapSupabaseError(result.error, "Lecture des surfaces retenues impossible.");
      for (const binding of result.data ?? []) {
        const row = contributions.get(binding.contribution_id);
        if (row && row.geometry_id === binding.geometry_id) labels.set(binding.geometry_id, row.designation);
      }
    }
  }
  return labels;
}
