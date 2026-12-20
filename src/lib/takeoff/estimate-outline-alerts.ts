import "server-only";
import { canWriteAffaireItemList } from "@/lib/affaires/access-server";
import type { AnalysisProgress } from "@/lib/affaires/analysis-progress-contract";
import { createOptionalServiceRoleClient } from "@/lib/supabase/service-role";

export async function readOutlineAlerts(tenantId: string, userId: string): Promise<NonNullable<AnalysisProgress["questions"]>> {
  try {
    const client = createOptionalServiceRoleClient();
    if (!client) return [];
    const { data, error } = await client.rpc("takeoff_outline_alerts", {
      p_tenant_id: tenantId, p_actor: userId,
    }).abortSignal(AbortSignal.timeout(2500));
    if (error || !Array.isArray(data)) return [];
    const alerts = data as NonNullable<AnalysisProgress["questions"]>;
    const projects = [...new Set(alerts.map(q => q.projectId))];
    const allowed = new Set((await Promise.all(projects.map(async id => await canWriteAffaireItemList(id) ? id : null))));
    return alerts.filter(q => allowed.has(q.projectId));
  } catch {
    // A missing extension during rollout must not interrupt unrelated progress.
    return [];
  }
}
