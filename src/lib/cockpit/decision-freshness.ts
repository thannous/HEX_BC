import "server-only";

import { createHash } from "node:crypto";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { readAllRows } from "@/lib/supabase/read-all";

/** Fresh DB stamps bypass React caches and Next's same-request GET deduplication. */
export async function readCockpitDecisionFingerprint(context: AuthenticatedTenantContext, projectId: string): Promise<string | null> {
  const { supabase, tenantId, userId } = context;
  const exact = { count: "exact" } as const;
  const specifications = [
    { table: "estimate_projects", stamps: () => supabase.from("estimate_projects")
      .select("id,updated_at", exact).eq("tenant_id", tenantId).eq("id", projectId) },
    { table: "estimate_versions", stamps: () => supabase.from("estimate_versions")
      .select("id,updated_at,content_revision,status", exact).eq("tenant_id", tenantId).eq("project_id", projectId) },
    { table: "affaire_intake_documents", stamps: () => supabase.from("affaire_intake_documents")
      .select("id,updated_at", exact).eq("tenant_id", tenantId).eq("project_id", projectId) },
    { table: "affaire_intake_uploads", stamps: () => supabase.from("affaire_intake_uploads")
      .select("id,updated_at", exact).eq("tenant_id", tenantId).eq("project_id", projectId) },
    { table: "affaire_briefs", stamps: () => supabase.from("affaire_briefs")
      .select("id,updated_at", exact).eq("tenant_id", tenantId).eq("project_id", projectId) },
    { table: "affaire_register_entries", stamps: () => supabase.from("affaire_register_entries")
      .select("id,updated_at", exact).eq("tenant_id", tenantId).eq("project_id", projectId) },
    { table: "plan_sets", stamps: () => supabase.from("plan_sets")
      .select("id,updated_at", exact).eq("tenant_id", tenantId).eq("project_id", projectId) },
    { table: "plan_files", stamps: () => supabase.from("plan_files")
      .select("id,updated_at,plan_sets!inner(project_id)", exact).eq("tenant_id", tenantId).eq("plan_sets.project_id", projectId) },
    { table: "takeoff_jobs", stamps: () => supabase.from("takeoff_jobs")
      .select("id,updated_at,estimate_versions!inner(project_id)", exact).eq("tenant_id", tenantId).eq("estimate_versions.project_id", projectId) },
    { table: "cockpit_command_preferences", stamps: () => supabase.from("cockpit_command_preferences")
      .select("id,updated_at", exact).eq("tenant_id", tenantId).eq("project_id", projectId).eq("user_id", userId) },
    { table: "tenant_memberships", stamps: () => supabase.from("tenant_memberships")
      .select("id,updated_at,tenants!inner(is_active)", exact).eq("tenant_id", tenantId).eq("user_id", userId) },
    { table: "feature_flags", stamps: () => supabase.from("feature_flags")
      .select("id,updated_at", exact).eq("tenant_id", tenantId) },
  ];
  try {
    const rows = await Promise.all(specifications.map(async (specification) => {
      const result = await readAllRows<unknown, unknown>(() => specification.stamps().abortSignal(new AbortController().signal));
      if (result.error || (specification.table === "estimate_projects" || specification.table === "tenant_memberships") && !result.data?.length) {
        throw new Error("Le contexte du cockpit n’est plus accessible.");
      }
      return { table: specification.table, rows: result.data };
    }));
    return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  } catch {
    // An incomplete or inaccessible state cannot validate a stale recommendation.
    return null;
  }
}
