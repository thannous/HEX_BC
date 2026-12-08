import "server-only";

import type { EstimateImposedPuLine } from "@/lib/estimate-quality";
import type { EstimateItemRecord } from "@/lib/estimate-calculations";
import { computeEstimateV3LinesAlone } from "@/lib/estimates/engine-v3";
import { buildEstimateV3Input, type EstimateV3LineRecord } from "@/lib/estimates/v3-persistence";
import { resolveEstimateV3LineContext } from "@/lib/estimates/version-totals";

// Contrôle d'envoi d'un moteur 3 : le PU calculé et le déboursé des seules lignes chiffrées à PU imposé, pour signaler un
// PU imposé sous le PU calculé ou sous le déboursé. Ces valeurs de ligne ne dépendent ni des autres lignes, ni de la
// remise, ni de l'arrondi, ni de la TVA : chaque ligne est calculée seule, sans pied ni limite de totaux (une remise ou
// une autoliquidation qui garde la version valide ne fait pas déborder un pied fictif). Une ligne qui déborde à elle
// seule n'a pas de signal ; l'aide ne lève jamais d'erreur de montant.

type Supabase = Parameters<typeof resolveEstimateV3LineContext>[0]["supabase"];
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
  const config = {
    tax_rate_bp: version.tax_rate_bp, sale_coefficient_fo: version.sale_coefficient_fo,
    sale_coefficient_mo: version.sale_coefficient_mo, margin_multiplier: 1, margin_mode: "fixed" as const, discount_bp: 0,
    discount_amount_cents: null, discount_mode: "simple" as const, discount_steps: [], global_coefficient: 1,
    rounding_mode: "none" as const, rounding_step_cents: 1, contractor_role: "principal",
  };
  const lineItems = imposed.map((item) => ({ ...item, parent_id: null }));
  const { laborRatesById, laborSplitEnabled } = await resolveEstimateV3LineContext({
    supabase: input.supabase, tenantId: input.tenantId, projectUserId, version: config, lineItems,
  });
  const lines = computeEstimateV3LinesAlone(
    buildEstimateV3Input({ version: config, lines: lineItems, laborRatesById, laborSplitEnabled })
  );
  return new Map([...lines].flatMap(([id, line]) => (line ? [[id, line] as const] : [])));
}
