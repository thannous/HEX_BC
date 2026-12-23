import { computeEstimateLineValues } from "@/lib/estimate-calculations";
import type { EstimateItemInsertPayload } from "@/lib/estimates/editor-items";
import type { EstimateSettingsState } from "@/lib/estimates/editor-settings-state";

export const BLANK_LABOR_SPLIT = {
  h_mo_atelier: 0,
  k_mo_atelier: 1,
  labor_role_atelier_id: null,
  h_mo_chantier: 0,
  k_mo_chantier: 1,
  labor_role_chantier_id: null,
} as const;

/** Calculation inputs of a blank line, its tax rate aside. */
export const BLANK_LINE_INPUTS = {
  quantity: 1,
  unit_price_ht_cents: 0,
  k_fo: 1,
  h_mo: 0,
  h_mo_majoration: 1,
  k_mo: 1,
  pu_ht_cents: 0,
  labor_role_hourly_rate_cents: 0,
  ...BLANK_LABOR_SPLIT,
  labor_role_atelier_hourly_rate_cents: 0,
  labor_role_chantier_hourly_rate_cents: 0,
} as const;

/** The line « + Ligne » and « insert below » create; the server sets the K FO base of a v3 line. */
export function buildBlankEstimateLine({ versionId, parentId, position, settings, isLaborSplitEnabled }: {
  versionId: string;
  parentId: string | null;
  position: number;
  settings: Pick<EstimateSettingsState, "margin_multiplier" | "tax_rate_bp" | "contractor_role">;
  isLaborSplitEnabled: boolean;
}) {
  const lineValues = computeEstimateLineValues(
    { ...BLANK_LINE_INPUTS, tax_rate_bp: settings.tax_rate_bp },
    {
      marginMultiplier: settings.margin_multiplier,
      taxRateBp: settings.contractor_role === "subcontractor" ? 0 : settings.tax_rate_bp,
      isLaborSplitEnabled,
    }
  );
  return {
    version_id: versionId,
    parent_id: parentId,
    item_type: "line",
    position,
    title: "Nouvelle ligne",
    description: null,
    quantity: 1,
    unit_price_ht_cents: 0,
    tax_rate_bp: settings.tax_rate_bp,
    k_fo: 1,
    h_mo: 0,
    h_mo_majoration: 1,
    k_mo: 1,
    pu_ht_cents: lineValues.puHtCents,
    labor_role_id: null,
    category_id: null,
    supply_type_id: null,
    product_id: null,
    selected_supplier_price_id: null,
    line_total_ht_cents: lineValues.saleLineCents,
    line_tax_cents: lineValues.taxLineCents,
    line_total_ttc_cents: lineValues.ttcLineCents,
    ...(isLaborSplitEnabled ? BLANK_LABOR_SPLIT : {}),
  } satisfies EstimateItemInsertPayload;
}
