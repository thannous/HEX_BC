import "server-only";

import type { EstimateImposedPuLine } from "@/lib/estimate-quality";
import type { EstimateItemRecord } from "@/lib/estimate-calculations";
import type { EstimateV3LineRecord } from "@/lib/estimates/v3-persistence";
import { calculateEstimateV3SnapshotForItems } from "@/lib/estimates/version-totals";

// Contrôle d'envoi d'un moteur 3 : le PU calculé et le déboursé des seules lignes chiffrées à PU imposé, pour signaler un
// PU imposé sous le PU calculé ou sous le déboursé. Le PU et le déboursé d'une ligne ne dépendent ni des autres lignes,
// ni de la remise, ni de l'arrondi du pied : seules ces lignes sont calculées.

type Supabase = Parameters<typeof calculateEstimateV3SnapshotForItems>[0]["supabase"];
type ReviewItem = EstimateItemRecord & EstimateV3LineRecord & { pricing_status?: string | null };

export async function readImposedPuLines(input: {
  supabase: Supabase;
  tenantId: string;
  versionId: string;
  projectUserId: string | null | undefined;
  items: readonly ReviewItem[];
}): Promise<Map<string, EstimateImposedPuLine>> {
  const imposed = input.items.filter((item) => item.item_type === "line" && (item.pricing_status ?? "priced") === "priced" &&
    item.imposed_pu_ht_cents != null);
  if (imposed.length === 0) return new Map();
  const { data: version, error } = await input.supabase.from("estimate_versions")
    .select("tax_rate_bp, sale_coefficient_fo, sale_coefficient_mo, project_id")
    .eq("tenant_id", input.tenantId).eq("id", input.versionId).maybeSingle();
  if (error || !version) return new Map();
  let projectUserId = input.projectUserId ?? null;
  if (!projectUserId) {
    const project = await input.supabase.from("estimate_projects").select("user_id")
      .eq("tenant_id", input.tenantId).eq("id", version.project_id).maybeSingle();
    projectUserId = project.data?.user_id ?? null;
  }
  if (!projectUserId) return new Map();
  const { breakdown } = await calculateEstimateV3SnapshotForItems({
    supabase: input.supabase,
    tenantId: input.tenantId,
    projectUserId,
    version: {
      tax_rate_bp: version.tax_rate_bp, sale_coefficient_fo: version.sale_coefficient_fo,
      sale_coefficient_mo: version.sale_coefficient_mo, margin_multiplier: 1, margin_mode: "fixed", discount_bp: 0,
      discount_amount_cents: null, discount_mode: "simple", discount_steps: [], global_coefficient: 1,
      rounding_mode: "none", rounding_step_cents: 1, contractor_role: "principal",
    },
    lineItems: imposed.map((item) => ({ ...item, parent_id: null })),
  });
  return new Map(breakdown.lines.map((line) => [line.id, line]));
}
