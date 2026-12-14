import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  getCachedEditorSectionTotals,
  useEstimateEditorCalculation,
} from "@/hooks/useEstimateEditorCalculation";
import { computeAllSectionTotals } from "@/lib/estimate-calculations";
import type { EditorEstimateItem } from "@/lib/estimates/editor-items";
import type { EstimateSettingsState } from "@/lib/estimates/editor-settings-state";
import { computeEstimateV3Breakdown } from "@/lib/estimates/engine-v3";

afterEach(cleanup);

function makeSettings(
  overrides: Partial<EstimateSettingsState> = {}
): EstimateSettingsState {
  return {
    title: "Devis initial",
    date_devis: "2026-10-17",
    exclusions: "",
    validite_jours: 30,
    currency: "EUR",
    margin_multiplier: 1.25,
    margin_mode: "fixed",
    margin_tiers: [],
    discount_cents: 500,
    discount_amount_cents: 500,
    discount_bp: 0,
    discount_mode: "simple",
    discount_steps: [],
    global_coefficient: 1.05,
    tax_rate_bp: 2000,
    contractor_role: "principal",
    rounding_mode: "none",
    rounding_step_cents: 1,
    ...overrides,
  };
}

function makeItem(partial: Partial<EditorEstimateItem>): EditorEstimateItem {
  return {
    id: "item-1",
    version_id: "version-1",
    tenant_id: "tenant-1",
    parent_id: null,
    item_type: "line",
    title: "Ligne",
    description: null,
    quantity: 10,
    unit_price_ht_cents: 1200,
    tax_rate_bp: 2000,
    k_fo: 1,
    h_mo: 1,
    h_mo_majoration: 1,
    k_mo: 1,
    pu_ht_cents: 0,
    line_total_ht_cents: 0,
    line_tax_cents: 0,
    line_total_ttc_cents: 0,
    position: 0,
    labor_role_id: "role-1",
    category_id: null,
    supply_type_id: null,
    selected_supplier_price_id: null,
    h_mo_atelier: null,
    k_mo_atelier: null,
    labor_role_atelier_id: null,
    h_mo_chantier: null,
    k_mo_chantier: null,
    labor_role_chantier_id: null,
    created_at: "2026-10-17T00:00:00.000Z",
    updated_at: "2026-10-17T00:00:00.000Z",
    ...partial,
  } as EditorEstimateItem;
}

describe("useEstimateEditorCalculation", () => {
  it("shares the V3 index across metadata changes and clears it on a failed preview", () => {
    const item = makeItem({ id: "10000000-0000-4000-8000-000000000001" });
    const items = [item];
    const rates = new Map<string, number>();
    const settings = makeSettings();
    const preview = (quantity: number) => computeEstimateV3Breakdown({
      params: {
        sale_coefficient_fo: 1, sale_coefficient_mo: 1, discount_amount_cents: null, discount_bp: 0,
        rounding_mode: "none", rounding_step_cents: 1, reverse_charge: false, labor_split_enabled: false,
      },
      items: [{
        id: item.id, item_type: "line", parent_id: null, quantity, unit_price_ht_cents: 1000,
        k_fo: 1, k_mo: 1, k_mo_atelier: null, k_mo_chantier: null, h_mo_majoration: 1,
        h_mo_per_unit: 0, h_mo_atelier_per_unit: null, h_mo_chantier_per_unit: null,
        labor_rate_cents: null, labor_rate_atelier_cents: null, labor_rate_chantier_cents: null,
        pricing_status: "priced", tax_rate_bp: 2000, unit_code: "u",
      }],
    });
    const first = preview(2);
    type Props = { title: string; breakdown: typeof first | null };
    const initialProps: Props = { title: "Initial", breakdown: first };
    const { result, rerender } = renderHook(({ title, breakdown }: Props) =>
      useEstimateEditorCalculation({
        items, settings: { ...settings, title }, savedSettings: settings, version: null,
        calcEngineVersion: 1, isReadOnly: false, isLaborSplitEnabled: false,
        laborRateById: rates, laborRateAtelierById: rates, laborRateChantierById: rates, v3Breakdown: breakdown,
      }), { initialProps });
    const { v3Lines, editorDisplayItems } = result.current;
    expect(v3Lines.get(item.id)).toBe(first.lines[0]);
    expect(editorDisplayItems[0].line_total_ht_cents).toBe(2000);
    rerender({ ...initialProps, title: "Révisé" });
    expect(result.current.v3Lines).toBe(v3Lines);
    expect(result.current.editorDisplayItems).toBe(editorDisplayItems);

    // Recomputing unchanged values does not rebuild every row of a draft
    // whose FO/MO snapshots are still null.
    rerender({ ...initialProps, breakdown: preview(2) });
    expect(result.current.editorDisplayItems[0]).toBe(editorDisplayItems[0]);
    const repriced = preview(2);
    const line = repriced.lines[0];
    line.snapshot_fo_ht_cents -= 1;
    line.snapshot_mo_ht_cents += 1;
    line.snapshot_mo_chantier_ht_cents += 1;
    rerender({ ...initialProps, breakdown: repriced });
    expect(result.current.editorDisplayItems[0]).not.toBe(editorDisplayItems[0]);
    expect(result.current.editorDisplayItems[0].snapshot_fo_ht_cents).toBe(line.snapshot_fo_ht_cents);
    expect(result.current.editorDisplayItems[0].snapshot_mo_chantier_ht_cents).toBe(line.snapshot_mo_chantier_ht_cents);
    expect(editorDisplayItems[0].snapshot_fo_ht_cents).toBe(2000);

    rerender({ ...initialProps, breakdown: preview(3) });
    expect(result.current.v3Lines.get(item.id)?.line_total_ht_cents).toBe(3000);
    expect(result.current.editorDisplayItems[0].line_total_ht_cents).toBe(3000);
    rerender({ ...initialProps, breakdown: null });
    expect(result.current.v3Lines.size).toBe(0);
    expect(result.current.editorDisplayItems).toBe(items);
    expect(result.current.totals).toBeNull();
    rerender(initialProps);
    expect(result.current.editorDisplayItems).toEqual(editorDisplayItems);
    expect(result.current.editorDisplayItems[0]).not.toBe(editorDisplayItems[0]);
  });

  it("keeps totals, editorDisplayItems and persistedTotals stable across metadata-only settings edits and populates the section totals cache", () => {
    const items: EditorEstimateItem[] = [
      makeItem({ id: "sec-1", item_type: "section", parent_id: null, position: 0 }),
      makeItem({ id: "line-1", item_type: "line", parent_id: "sec-1", position: 1 }),
    ];
    const rates = new Map<string, number>([["role-1", 5000]]);
    const savedSettings = makeSettings();

    const { result, rerender } = renderHook(
      ({ settings }: { settings: EstimateSettingsState }) =>
        useEstimateEditorCalculation({
          items,
          settings,
          savedSettings,
          version: null,
          calcEngineVersion: 1,
          isReadOnly: false,
          isLaborSplitEnabled: false,
          laborRateById: rates,
          laborRateAtelierById: rates,
          laborRateChantierById: rates,
        }),
      { initialProps: { settings: savedSettings } }
    );

    const initialTotals = result.current.totals;
    const initialDisplayItems = result.current.editorDisplayItems;
    const initialPersistedTotals = result.current.persistedTotals;
    expect(initialTotals).not.toBeNull();
    expect(initialPersistedTotals).toBe(initialTotals);

    // Editing metadata-only fields (title, exclusions, validity) must not trigger recalculation
    rerender({
      settings: {
        ...savedSettings,
        title: "Devis renomme",
        exclusions: "Hors fondations",
        validite_jours: 60,
      },
    });
    expect(result.current.totals).toBe(initialTotals);
    expect(result.current.editorDisplayItems).toBe(initialDisplayItems);
    expect(result.current.persistedTotals).toBe(initialTotals);

    // Cached section totals for editorDisplayItems must match computeAllSectionTotals exactly
    const sectionCalcParams = {
      items: result.current.editorDisplayItems,
      marginMultiplier: savedSettings.margin_multiplier,
      taxRateBp: savedSettings.tax_rate_bp,
      discountCents: savedSettings.discount_cents,
      marginMode: "fixed" as const,
      marginTiers: [],
      globalCoefficient: savedSettings.global_coefficient ?? 1,
      discountMode: "simple" as const,
      discountStepsBp: [],
      calcEngineVersion: 1 as const,
      laborRateById: rates,
      isLaborSplitEnabled: false,
    };
    const cached = getCachedEditorSectionTotals(sectionCalcParams);
    expect(cached).not.toBeNull();
    expect(cached).toEqual(computeAllSectionTotals(sectionCalcParams));

    // Cache must miss when a calculation parameter or useStoredLineAmounts differs
    expect(
      getCachedEditorSectionTotals({ ...sectionCalcParams, marginMultiplier: 1.5 })
    ).toBeNull();
    expect(
      getCachedEditorSectionTotals({ ...sectionCalcParams, discountCents: 999 })
    ).toBeNull();
    expect(
      getCachedEditorSectionTotals({ ...sectionCalcParams, useStoredLineAmounts: true })
    ).toBeNull();
  });
});
