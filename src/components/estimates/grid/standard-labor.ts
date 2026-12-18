import { hasActiveLaborSplitPayload } from "@/lib/estimate-calculations";
import type { EstimateItem } from "../components/estimate-editor-row/shared";

/** A split-enabled quote can still contain lines priced from their standard labor fields.
 * Editing these as site labor would activate the split and discard the standard labor cost. */
export function usesStandardLabor(item: EstimateItem, perUnit: boolean) {
  const standard = (perUnit ? item.h_mo_per_unit : item.h_mo) ?? 0;
  if (!item.labor_role_id && standard <= 0 && (item.k_mo ?? 1) === 1) return false;
  return !hasActiveLaborSplitPayload({
    h_mo_atelier: perUnit ? item.h_mo_atelier_per_unit : item.h_mo_atelier,
    h_mo_chantier: perUnit ? item.h_mo_chantier_per_unit : item.h_mo_chantier,
    labor_role_atelier_id: item.labor_role_atelier_id,
    labor_role_chantier_id: item.labor_role_chantier_id,
    k_mo_atelier: item.k_mo_atelier,
    k_mo_chantier: item.k_mo_chantier,
  });
}
