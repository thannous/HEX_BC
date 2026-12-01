import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { forbidden, mapSupabaseError, ok, toErrorResponse } from "@/lib/http/api-response";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { TAKEOFF_HIGH_SCORE_THRESHOLD } from "@/lib/takeoff/pilot-metrics";
import {
  buildTakeoffMetricsStatsPayload,
  parseTakeoffMetricsQuery,
  type TakeoffMetricsAggregates,
} from "@/lib/takeoff/stats";

export async function GET(request: Request) {
  try {
    const { supabase, tenantId, tenantRole } = await getAuthenticatedTenantContext();
    if (tenantRole !== "admin") {
      throw forbidden("Accès réservé aux administrateurs.");
    }

    const now = new Date();
    const { period, level, cutoff } = parseTakeoffMetricsQuery(new URL(request.url).searchParams, now);
    const [killSwitchEnabled, { data, error }] = await Promise.all([
      isTakeoffEnabled(tenantId, { supabase }),
      supabase.rpc("read_takeoff_pilot_metrics", {
        p_tenant_id: tenantId,
        p_cutoff: cutoff,
        p_high_score: TAKEOFF_HIGH_SCORE_THRESHOLD,
        ...(level ? { p_level: level } : {}),
      }),
    ]);
    if (error) {
      throw mapSupabaseError(error, "Impossible de charger les indicateurs du pilote métré.");
    }

    return ok(buildTakeoffMetricsStatsPayload({
      tenantId,
      killSwitchEnabled,
      period,
      aggregates: data as unknown as TakeoffMetricsAggregates,
      now,
    }));
  } catch (error) {
    return toErrorResponse(error);
  }
}
