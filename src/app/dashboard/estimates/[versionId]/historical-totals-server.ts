import { notFound } from "next/navigation";

import {
  computeLiveVersionTotals,
  computeReadOnlyTotals,
  computeStoredDiscountCents,
  type EstimateTotals,
} from "@/lib/estimate-calculations";
import type { CalcEngineVersion } from "@/lib/estimates/engine/capabilities";
import {
  loadMarginTiersForTotals,
  resolveRenderMarginMode,
} from "@/lib/estimates/margin-tiers-loader";
import type { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Database } from "@/types/database";

/** Pied d'une version du moteur historique et taux horaires lus pour le calculer, communs à la fiche et à l'impression. */
export async function loadHistoricalTotals({
  supabase,
  version,
  items,
  calcEngineVersion,
  preserveStoredSnapshot,
  isLaborSplitEnabled,
}: {
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  version: Database["public"]["Tables"]["estimate_versions"]["Row"];
  items: Database["public"]["Tables"]["estimate_items"]["Row"][];
  calcEngineVersion: CalcEngineVersion;
  preserveStoredSnapshot: boolean;
  isLaborSplitEnabled: boolean;
}): Promise<{ laborRateById: Record<string, number>; totals: EstimateTotals }> {
  if (preserveStoredSnapshot) {
    return {
      laborRateById: {},
      totals: computeReadOnlyTotals({
        items,
        version,
        discountCents: computeStoredDiscountCents(version, items),
        laborRateById: new Map(),
        isLaborSplitEnabled: false,
        calcEngineVersion,
      }),
    };
  }

  const laborRoleIds = Array.from(
    new Set(
      items
        .flatMap((item) => [
          item.labor_role_id,
          item.labor_role_atelier_id,
          item.labor_role_chantier_id,
        ])
        .filter((value): value is string => Boolean(value))
    )
  );
  const laborRateById = new Map<string, number>();

  if (laborRoleIds.length > 0) {
    const laborRolesResult = await supabase
      .from("labor_roles")
      .select("id, hourly_rate_cents")
      .in("id", laborRoleIds);

    if (laborRolesResult.error) {
      notFound();
    }

    (laborRolesResult.data ?? []).forEach((role) => {
      laborRateById.set(role.id, role.hourly_rate_cents ?? 0);
    });
  }

  // EST-E26 (T6, étape 6) : injecter le barème du tenant (marginTiers requis).
  // Hors brouillon, le mode est figé sur "fixed" : un devis transmis affiche
  // la marge qu'il a persistée, pas le barème du jour (cf. resolveRenderMarginMode).
  const marginMode = resolveRenderMarginMode(version.status, version.margin_mode);
  const marginTiers =
    marginMode === "tiered"
      ? await loadMarginTiersForTotals({ supabase, tenantId: version.tenant_id })
      : [];
  return {
    laborRateById: Object.fromEntries(laborRateById),
    totals: computeLiveVersionTotals({
      version,
      items,
      laborRateById,
      marginMode,
      marginTiers,
      isLaborSplitEnabled,
    }),
  };
}
