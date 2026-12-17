import { usesStandardLabor } from "@/components/estimates/grid/standard-labor";
import type { PublishedColumns } from "./grid-column-context";
import { effectiveKfoValue } from "@/lib/estimates/unified-kfo";
import { readLaborSplitFields } from "@/lib/estimates/editor-items";
import type { EstimateItem } from "@/lib/estimates/editor-read-client";
import type { useEstimateEditorState } from "@/hooks/useEstimateEditorState";
import { computeEstimateLineMargin } from "@/lib/estimates/line-margin";
import { formatCurrency } from "@/lib/money";
import { selectedGridOffer, type GridOfferCache } from "./selected-grid-offer";

export type ReadyEstimateEditor = Extract<ReturnType<typeof useEstimateEditorState>["meta"], { kind: "ready" }>;

export function quoteLineDetail(item: EstimateItem, meta: ReadyEstimateEditor, visible: PublishedColumns, comparison?: GridOfferCache[string]) {
  const money = (value: number | null | undefined) => value == null ? null : formatCurrency(value, meta.summaryBarProps.currency);
  const table = meta.editorTableProps;
  const grid = meta.v3Grid;
  const calculated = grid?.lines.get(item.id);
  const cost = grid ? calculated?.cost_ht_cents : computeEstimateLineMargin({
    item, laborRoles: table.laborRoles, isLaborSplitEnabled: Boolean(table.isLaborSplitEnabled),
  }).costCents;
  const split = readLaborSplitFields(item);
  const standard = !visible.has("workshop") && usesStandardLabor(item, Boolean(grid));
  const labor = table.isLaborSplitEnabled && !standard ? {
    ...(visible.has("workshop") && {
      coefficient_mo_atelier: split.k_mo_atelier,
      ...(grid ? { heures_atelier_par_unite: item.h_mo_atelier_per_unit } : { heures_atelier_totales: split.h_mo_atelier }),
    }),
    ...(visible.has("k_mo") && { coefficient_mo_chantier: split.k_mo_chantier }),
    ...(grid ? { heures_chantier_par_unite: item.h_mo_chantier_per_unit } : { heures_chantier_totales: split.h_mo_chantier }),
  } : { ...(visible.has("k_mo") && { coefficient_mo: item.k_mo ?? 1 }), ...(grid ? { heures_par_unite: item.h_mo_per_unit } : { heures_totales: item.h_mo ?? 0 }) };
  const offer = selectedGridOffer(item, comparison);
  return {
    ligne: item.id, libelle: item.title.slice(0, 80), quantite: item.quantity,
    fourniture_unitaire: money(item.unit_price_ht_cents), ...labor,
    ...(visible.has("supplier") && {
      offre_fournisseur: item.selected_supplier_price_id ? {
        id: item.selected_supplier_price_id, nom: offer.name?.slice(0, 100) ?? null,
        reference: offer.reference?.slice(0, 80) ?? null,
      } : null,
    }),
    ...(visible.has("ds") && { debourse: money(cost) }),
    // Moteur 3 : un PU imposé est le PU de la ligne ; K FO et K MO n'y changent que le déboursé et la marge.
    ...(grid && item.imposed_pu_ht_cents != null && {
      pu_impose: money(item.imposed_pu_ht_cents), pu_calcule: money(calculated?.computed_pu_ht_cents),
    }),
    ...(visible.has("k_fo") && {
      coefficient_fo: grid ? effectiveKfoValue(item.k_fo, item.fo_provision) : item.k_fo ?? 1,
    }),
  };
}
