import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  getCachedEditorSectionTotals,
  useEstimateEditorCalculation,
} from "@/hooks/useEstimateEditorCalculation";
import { computeAllSectionTotals } from "@/lib/estimate-calculations";
import type { EditorEstimateItem } from "@/lib/estimates/editor-items";
import type { EstimateSettingsState } from "@/lib/estimates/editor-settings-state";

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
          calcEngineVersion: 2,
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
      calcEngineVersion: 2 as const,
      laborRateById: rates,
      isLaborSplitEnabled: false,
    };
    const cached = getCachedEditorSectionTotals({ ...sectionCalcParams, htOnly: true });
    expect(cached).not.toBeNull();
    expect(cached).toEqual(computeAllSectionTotals(sectionCalcParams));

    // Cache must miss when a calculation parameter or preserveStoredSnapshot differs
    expect(
      getCachedEditorSectionTotals({ ...sectionCalcParams, marginMultiplier: 1.5 })
    ).toBeNull();
    expect(
      getCachedEditorSectionTotals({ ...sectionCalcParams, discountCents: 999 })
    ).toBeNull();
    expect(
      getCachedEditorSectionTotals({ ...sectionCalcParams, preserveStoredSnapshot: true })
    ).toBeNull();
  });

  it("reuses cached section totals for subcontractor htOnly lookups while respecting full TTC tax parity", () => {
    const items: EditorEstimateItem[] = [
      makeItem({ id: "sec-1", item_type: "section", parent_id: null, position: 0 }),
      makeItem({ id: "line-1", item_type: "line", parent_id: "sec-1", position: 1 }),
    ];
    const rates = new Map<string, number>([["role-1", 4000]]);
    const subSettings = makeSettings({ contractor_role: "subcontractor", discount_cents: 0, discount_amount_cents: 0 });

    const { result } = renderHook(() =>
      useEstimateEditorCalculation({
        items,
        settings: subSettings,
        savedSettings: subSettings,
        version: null,
        calcEngineVersion: 2,
        isReadOnly: false,
        isLaborSplitEnabled: false,
        laborRateById: rates,
        laborRateAtelierById: rates,
        laborRateChantierById: rates,
      })
    );

    const baseParams = {
      items: result.current.editorDisplayItems,
      marginMultiplier: subSettings.margin_multiplier,
      taxRateBp: subSettings.tax_rate_bp,
      discountCents: 0,
      marginMode: "fixed" as const,
      marginTiers: [],
      globalCoefficient: subSettings.global_coefficient ?? 1,
      discountMode: "simple" as const,
      discountStepsBp: [],
      calcEngineVersion: 2 as const,
      laborRateById: rates,
      isLaborSplitEnabled: false,
    };

    // Full lookup without vatReverseCharge=true must miss because cached totalTtcCents has 0 VAT
    expect(getCachedEditorSectionTotals(baseParams)).toBeNull();
    // HT-only lookup (FO/MO split) hits safely and matches HT/FO/MO values
    const htCached = getCachedEditorSectionTotals({ ...baseParams, htOnly: true });
    expect(htCached).not.toBeNull();
    const reference = computeAllSectionTotals(baseParams);
    expect(htCached?.get("sec-1")?.foTotalCents).toBe(reference.get("sec-1")?.foTotalCents);
    expect(htCached?.get("sec-1")?.moTotalCents).toBe(reference.get("sec-1")?.moTotalCents);
    expect(htCached?.get("sec-1")?.totalHtCents).toBe(reference.get("sec-1")?.totalHtCents);
  });
});
