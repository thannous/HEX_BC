import type { SupabaseClient } from "@supabase/supabase-js";

import { computeAssemblyMetrics } from "@/lib/estimates/assembly-metrics";
import { mapSupabaseError } from "@/lib/http/api-response";
import { quantityAmountCents } from "@/lib/money";
import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { Database } from "@/types/database";

type Tables = Database["public"]["Tables"];
type CostItem = Pick<Tables["estimate_assembly_items"]["Row"],
  "assembly_id" | "default_quantity" | "unit_cost_ht_cents" | "cost_type" | "h_mo" | "k_fo" | "k_mo" | "labor_role_id">;
type CostMember = Pick<Tables["estimate_assembly_members"]["Row"], "parent_assembly_id" | "child_assembly_id" | "quantity">;

/**
 * What the lines of these ouvrages cost today, their sub-ouvrages included, as a quote takes them
 * (public.materialize_estimate_assembly_tree): a line without a quantity counts for one, where the recorded cost
 * (refresh_estimate_assembly_rollup) leaves it out. Null where it cannot be said: a labour rate the reader may not see.
 */
export function assemblyLineCosts(ids: readonly string[], items: readonly CostItem[], members: readonly CostMember[],
  rates: ReadonlyMap<string, number>) {
  const itemsOf = Map.groupBy(items, (item) => item.assembly_id);
  const membersOf = Map.groupBy(members, (member) => member.parent_assembly_id);
  const costs = new Map<string, number | null>();
  const costOf = (id: string): number | null => {
    const known = costs.get(id);
    if (known !== undefined) return known;
    const lines = itemsOf.get(id) ?? [];
    const unseenRate = lines.some((item) => item.h_mo > 0 && item.labor_role_id !== null && !rates.has(item.labor_role_id));
    let cost: number | null = unseenRate ? null
      : computeAssemblyMetrics(
        lines.map((item) => ({ ...item, default_quantity: item.default_quantity ?? 1 })), rates).directCostCents;
    for (const member of membersOf.get(id) ?? []) {
      const child = costOf(member.child_assembly_id);
      cost = cost === null || child === null ? null : cost + quantityAmountCents(member.quantity, child);
    }
    costs.set(id, cost);
    return cost;
  };
  return new Map(ids.map((id) => [id, costOf(id)]));
}

export async function loadAssemblyLineCosts({ supabase, tenantId, assemblyIds }: {
  supabase: SupabaseClient<Database>; tenantId: string; assemblyIds: string[];
}) {
  const fail = (error: Parameters<typeof mapSupabaseError>[0]) => mapSupabaseError(error, "Impossible de recalculer le coût des ouvrages.");
  const members: CostMember[] = [];
  const tree = new Set(assemblyIds);
  for (let level = assemblyIds; level.length;) {
    const { data, error } = await readAllRowsInChunks(level, (ids) => supabase
      .from("estimate_assembly_members")
      .select("id, parent_assembly_id, child_assembly_id, quantity", { count: "exact" })
      .eq("tenant_id", tenantId)
      .in("parent_assembly_id", ids));
    if (error) throw fail(error);
    const rows = data ?? [];
    members.push(...rows);
    level = [...new Set(rows.map((row) => row.child_assembly_id))].filter((id) => !tree.has(id));
    level.forEach((id) => tree.add(id));
  }
  const { data: items, error } = await readAllRowsInChunks([...tree], (ids) => supabase
    .from("estimate_assembly_items")
    .select("id, assembly_id, default_quantity, unit_cost_ht_cents, cost_type, h_mo, k_fo, k_mo, labor_role_id", { count: "exact" })
    .eq("tenant_id", tenantId)
    .in("assembly_id", ids));
  if (error) throw fail(error);
  const lines = items ?? [];
  const roleIds = lines.flatMap((item) => item.h_mo > 0 && item.labor_role_id ? [item.labor_role_id] : []);
  const { data: roles, error: rolesError } = await readAllRowsInChunks(roleIds, (ids) => supabase
    .from("labor_roles").select("id, hourly_rate_cents", { count: "exact" }).eq("tenant_id", tenantId).in("id", ids));
  if (rolesError) throw fail(rolesError);
  return assemblyLineCosts(assemblyIds, lines, members, new Map((roles ?? []).map((role) => [role.id, role.hourly_rate_cents])));
}
