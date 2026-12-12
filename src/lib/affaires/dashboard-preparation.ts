import "server-only";

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { listDirectionOwnerOptions } from "@/lib/direction/server";

export type DashboardPreparation = {
  lot: string | null;
  deadline: string | null;
  owner: string | null;
};

/** A single page of visible ids. Only return labels, never a directory or pricing. */
export async function dashboardPreparation(ids: string[]): Promise<Record<string, DashboardPreparation>> {
  if (!ids.length) return {};
  const { supabase, tenantId, userId, tenantRole } = await getAuthenticatedContext();
  const manager = tenantRole === "admin" || tenantRole === "director";
  const request = supabase.from("estimate_projects")
    .select("id, user_id, lot_name, submission_deadline_at")
    .eq("tenant_id", tenantId).eq("is_archived", false).in("id", ids);
  const [{ data, error }, owners] = await Promise.all([
    manager ? request : request.eq("user_id", userId),
    tenantRole === "admin" ? listDirectionOwnerOptions().catch(() => []) : [],
  ]);
  if (error || !data) return {};
  const names = new Map(owners.map(member => [member.userId, member.label]));
  if (tenantRole === "director") {
    const profiles = await supabase.from("profiles").select("id, full_name").in("id", [...new Set(data.map(row => row.user_id))]);
    for (const profile of profiles.data ?? []) if (profile.full_name) names.set(profile.id, profile.full_name);
  }
  return Object.fromEntries(data.map(row => [row.id, {
    lot: row.lot_name, deadline: row.submission_deadline_at,
    owner: row.user_id === userId ? "Vous" : names.get(row.user_id) ?? null,
  }]));
}
