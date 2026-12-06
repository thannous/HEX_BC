import "server-only";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { AuthenticatedTakeoffContext } from "./job-read-server";

export type VisibleSurface = { pageId: string; revision: number; net_m2: number };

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
  visibleGeometry: ReadonlyMap<string, VisibleSurface>,
) {
  const labels = new Map<string, string>();
  if (!visibleGeometry.size) return labels;
  const memberRows = () =>
    context.supabase.from("takeoff_items")
      .select("id,designation,updated_at,quantity,geometry_id:metadata->surface_deductions->>geometry_id,page_id:metadata->surface_deductions->>page_id,revision:metadata->surface_deductions->>revision", { count: "exact" })
      .eq("tenant_id", context.tenantId).eq("job_id", jobId)
      .eq("is_excluded", false).is("quantity_entry_category", null);
  const visible = await readAllRowsInChunks([...visibleGeometry.keys()], (chunk) =>
    memberRows().in("metadata->surface_deductions->>geometry_id", chunk),
  );
  if (visible.error) throw mapSupabaseError(visible.error, "Lecture des contributions de surface impossible.");
  type Contribution = NonNullable<typeof visible.data>[number];
  const matchesSheet = (row: Contribution) => {
    const sheet = typeof row.geometry_id === "string" && visibleGeometry.get(row.geometry_id);
    return sheet && sheet.pageId === row.page_id && String(sheet.revision) === row.revision && sheet.net_m2 === row.quantity;
  };
  const contributions = new Map((visible.data ?? []).filter(matchesSheet).map((r) => [r.id, r]));
  const pages = [...new Set([...contributions.values()].map((row) => row.page_id as string))];
  const accepted = new Map<string, string>();
  for (let start = 0; start < pages.length; start += 6) {
    const batch = await Promise.all(pages.slice(start, start + 6).map((pageId) =>
      readAllRows(() => currentSurfaceBindings(context.tenantId, jobId, pageId), { primaryKey: "geometry_id" })));
    for (const result of batch) {
      if (result.error) throw mapSupabaseError(result.error, "Lecture des surfaces retenues impossible.");
      for (const binding of result.data ?? []) {
        const row = contributions.get(binding.contribution_id);
        if (row && row.geometry_id === binding.geometry_id) accepted.set(row.id, binding.geometry_id);
      }
    }
  }
  // Bracket the strict binding lookup with the member's snapshot: a concurrent relink
  // must never qualify an older outline, even if the contribution keeps its ID.
  if (!accepted.size) return labels;
  const confirmed = await readAllRowsInChunks([...accepted.keys()], (chunk) => memberRows().in("id", chunk));
  if (confirmed.error) throw mapSupabaseError(confirmed.error, "Vérification des contributions de surface impossible.");
  for (const row of confirmed.data ?? []) {
    const id = accepted.get(row.id);
    if (id && row.geometry_id === id && row.updated_at === contributions.get(row.id)?.updated_at && matchesSheet(row))
      labels.set(id, row.designation);
  }
  return labels;
}
