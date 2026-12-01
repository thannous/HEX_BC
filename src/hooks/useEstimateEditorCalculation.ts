import { useCallback, useMemo } from "react";

import {
  computeEstimateBreakdown,
  computeEstimateLineValues,
  computeInitialDiscountCents,
  computeReadOnlyTotals,
  type ComputeAllSectionTotalsInput,
  type EstimateBreakdown,
  type EstimateItemRecord,
  type EstimateTotals,
  type SectionTotals,
} from "@/lib/estimate-calculations";
import { type CalcEngineVersion, isUnifiedEngine } from "@/lib/estimates/engine/capabilities";
import type { EstimateV3Breakdown } from "@/lib/estimates/engine-v3";
import { applyEstimateV3PreviewToItems, indexEstimateV3Lines } from "@/lib/estimates/v3-editor";
import type {
  EditorEstimateItem,
  EstimateItem,
  EstimateVersionRow,
} from "@/lib/estimates/editor-items";
import { readLaborSplitFields } from "@/lib/estimates/editor-items";
import { type EstimateSettingsState } from "@/lib/estimates/editor-settings-state";
import { toFiniteNumber } from "@/lib/estimates/editor-values";
import type { MarginTier } from "@/lib/estimates/margin-tiers";

export type EstimateCalculationSettings = Pick<
  EstimateSettingsState,
  | "margin_multiplier"
  | "margin_mode"
  | "margin_tiers"
  | "discount_cents"
  | "discount_amount_cents"
  | "discount_bp"
  | "discount_mode"
  | "discount_steps"
  | "global_coefficient"
  | "tax_rate_bp"
  | "rounding_mode"
  | "rounding_step_cents"
  | "contractor_role"
>;

type CachedEditorSectionTotalsEntry = {
  itemCount: number;
  sectionById: Map<string, SectionTotals>;
  saleSubtotalCents: number;
  effectiveDiscountCents: number;
  marginMultiplier: number;
  marginMode: "fixed" | "tiered";
  marginTiers: MarginTier[];
  globalCoefficient: number;
  discountMode: "simple" | "cascade";
  discountStepsBp: number[];
  taxRateBp: number;
  calcEngineVersion: CalcEngineVersion;
  isLaborSplitEnabled: boolean;
  vatReverseCharge: boolean;
  laborRateById: Map<string, number>;
  laborRateAtelierById: Map<string, number>;
  laborRateChantierById: Map<string, number>;
};

const cachedEditorSectionTotals = new WeakMap<
  readonly EstimateItemRecord[],
  CachedEditorSectionTotalsEntry
>();

function areMarginTiersEqual(
  left: MarginTier[] | undefined,
  right: MarginTier[] | undefined
): boolean {
  if (left === right) return true;
  const a = left ?? [];
  const b = right ?? [];
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      !Object.is(a[i].threshold_cents, b[i].threshold_cents) ||
      !Object.is(a[i].multiplier, b[i].multiplier) ||
      !Object.is(a[i].position, b[i].position)
    ) {
      return false;
    }
  }
  return true;
}

function areNumberArraysEqual(
  left: number[] | undefined,
  right: number[] | undefined
): boolean {
  if (left === right) return true;
  const a = left ?? [];
  const b = right ?? [];
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

function areRateMapsEqual(
  left: Map<string, number>,
  right: Map<string, number>
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [key, value] of left) {
    if (!right.has(key) || !Object.is(right.get(key), value)) {
      return false;
    }
  }
  return true;
}

function haveSameCalculationSettings(
  left: EstimateCalculationSettings | null,
  right: EstimateCalculationSettings | null
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    Object.is(left.margin_multiplier, right.margin_multiplier) &&
    (left.margin_mode ?? "fixed") === (right.margin_mode ?? "fixed") &&
    areMarginTiersEqual(left.margin_tiers, right.margin_tiers) &&
    Object.is(left.discount_cents, right.discount_cents) &&
    Object.is(left.discount_amount_cents ?? null, right.discount_amount_cents ?? null) &&
    Object.is(left.discount_bp ?? null, right.discount_bp ?? null) &&
    (left.discount_mode ?? "simple") === (right.discount_mode ?? "simple") &&
    areNumberArraysEqual(left.discount_steps, right.discount_steps) &&
    Object.is(left.global_coefficient ?? 1, right.global_coefficient ?? 1) &&
    Object.is(left.tax_rate_bp, right.tax_rate_bp) &&
    left.rounding_mode === right.rounding_mode &&
    Object.is(left.rounding_step_cents, right.rounding_step_cents) &&
    (left.contractor_role === "subcontractor") === (right.contractor_role === "subcontractor")
  );
}

function normalizePositiveFinite(value: number | null | undefined): number {
  const num = Number.isFinite(value ?? Number.NaN) ? (value ?? 0) : 0;
  return Math.max(num, 0);
}

function createCachedEditorSectionTotalsEntry(input: {
  itemCount: number;
  breakdown: EstimateBreakdown;
  settings: EstimateCalculationSettings;
  calcEngineVersion: CalcEngineVersion;
  isLaborSplitEnabled: boolean;
  laborRateById: Map<string, number>;
  laborRateAtelierById: Map<string, number>;
  laborRateChantierById: Map<string, number>;
}): CachedEditorSectionTotalsEntry {
  return {
    itemCount: input.itemCount,
    sectionById: input.breakdown.sectionById,
    saleSubtotalCents: input.breakdown.totals.saleSubtotalCents,
    effectiveDiscountCents: input.breakdown.totals.discountCents,
    marginMultiplier: input.settings.margin_multiplier,
    marginMode: input.settings.margin_mode ?? "fixed",
    marginTiers: input.settings.margin_tiers ?? [],
    globalCoefficient: input.settings.global_coefficient ?? 1,
    discountMode: input.settings.discount_mode ?? "simple",
    discountStepsBp: input.settings.discount_steps ?? [],
    taxRateBp: input.settings.tax_rate_bp,
    calcEngineVersion: input.calcEngineVersion,
    isLaborSplitEnabled: input.isLaborSplitEnabled,
    vatReverseCharge: input.settings.contractor_role === "subcontractor",
    laborRateById: input.laborRateById,
    laborRateAtelierById: input.laborRateAtelierById,
    laborRateChantierById: input.laborRateChantierById,
  };
}

/**
 * Reuses section totals already computed by `useEstimateEditorCalculation` for
 * the exact same immutable `items` snapshot and calculation parameters.
 */
export function getCachedEditorSectionTotals(
  input: ComputeAllSectionTotalsInput & {
    vatReverseCharge?: boolean;
    /** When true, only HT/FO/MO fields are read (allows matching v2 across tax/reverse-charge). */
    htOnly?: boolean;
  }
): Map<string, SectionTotals> | null {
  if (input.preserveStoredSnapshot) return null;
  const entry = cachedEditorSectionTotals.get(input.items);
  if (!entry || entry.itemCount !== input.items.length) return null;
  if (entry.calcEngineVersion !== input.calcEngineVersion) return null;
  if (entry.isLaborSplitEnabled !== input.isLaborSplitEnabled) return null;
  if (!Object.is(entry.marginMultiplier, input.marginMultiplier)) return null;
  if (!areRateMapsEqual(entry.laborRateById, input.laborRateById)) return null;

  if (input.isLaborSplitEnabled) {
    const atelierRates = input.laborRateAtelierById ?? input.laborRateById;
    const chantierRates = input.laborRateChantierById ?? input.laborRateById;
    if (
      !areRateMapsEqual(entry.laborRateAtelierById, atelierRates) ||
      !areRateMapsEqual(entry.laborRateChantierById, chantierRates)
    ) {
      return null;
    }
  }

  if (isUnifiedEngine(input.calcEngineVersion)) {
    const marginMode = input.marginMode === "tiered" ? "tiered" : "fixed";
    const discountMode = input.discountMode === "cascade" ? "cascade" : "simple";
    if (entry.marginMode !== marginMode) return null;
    if (marginMode === "tiered" && !areMarginTiersEqual(entry.marginTiers, input.marginTiers)) {
      return null;
    }
    if (!Object.is(entry.globalCoefficient, input.globalCoefficient)) return null;
    if (entry.discountMode !== discountMode) return null;
    if (!areNumberArraysEqual(entry.discountStepsBp, input.discountStepsBp)) return null;

    const usesStepDiscount =
      discountMode === "cascade" || input.discountStepsBp.length > 0;
    if (!usesStepDiscount) {
      const clampedDiscount = Math.min(
        normalizePositiveFinite(input.discountCents),
        entry.saleSubtotalCents
      );
      if (clampedDiscount !== entry.effectiveDiscountCents) return null;
    }

    if (!input.htOnly) {
      if (!Object.is(entry.taxRateBp, input.taxRateBp)) return null;
      if (entry.vatReverseCharge !== (input.vatReverseCharge === true)) return null;
    }
    return entry.sectionById;
  }

  // Legacy engine (v1): section totals depend on marginMultiplier, taxRateBp, and discountCents.
  if (!Object.is(entry.taxRateBp, input.taxRateBp)) return null;
  if (
    normalizePositiveFinite(input.discountCents) !==
    normalizePositiveFinite(entry.effectiveDiscountCents)
  ) {
    return null;
  }
  return entry.sectionById;
}

type EstimateEditorCalculationInput = {
  items: EditorEstimateItem[];
  settings: EstimateSettingsState | null;
  savedSettings: EstimateSettingsState | null;
  version: EstimateVersionRow | null;
  calcEngineVersion: CalcEngineVersion;
  isReadOnly: boolean;
  isLaborSplitEnabled: boolean;
  laborRateById: Map<string, number>;
  laborRateAtelierById: Map<string, number>;
  laborRateChantierById: Map<string, number>;
  /**
   * Lot 2, sous-lot 2.6 : présent (même nul) seulement sur une v3. L'aperçu du moteur pur
   * (`useEstimateV3Settings`) remplace alors tout calcul historique : aucun total v1/v2.
   */
  v3Breakdown?: EstimateV3Breakdown | null;
};

type EstimateEditorCalculationResult = {
  totals: EstimateTotals | null;
  editorDisplayItems: EditorEstimateItem[];
  persistedTotals: EstimateTotals | null;
  /** Same calculation as `persistedTotals`, for rows about to be written. */
  computePersistedTotals: (items: EditorEstimateItem[]) => EstimateTotals | null;
};

export function computeDraftBreakdown(input: {
  items: EditorEstimateItem[];
  settings: EstimateCalculationSettings;
  calcEngineVersion: CalcEngineVersion;
  isLaborSplitEnabled: boolean;
  laborRateById: Map<string, number>;
  laborRateAtelierById: Map<string, number>;
  laborRateChantierById: Map<string, number>;
}) {
  const discountCents = input.settings.discount_amount_cents ??
    (input.settings.discount_bp != null
      ? computeInitialDiscountCents({
          margin_multiplier: input.settings.margin_multiplier,
          margin_mode: input.settings.margin_mode ?? "fixed",
          tax_rate_bp: input.settings.tax_rate_bp,
          discount_bp: input.settings.discount_bp,
          discount_mode: input.settings.discount_mode ?? "simple",
          discount_steps: input.settings.discount_steps ?? [],
          global_coefficient: input.settings.global_coefficient ?? 1,
        }, input.items, input.laborRateById, input.isLaborSplitEnabled,
        input.laborRateAtelierById, input.laborRateChantierById, {
          calcEngineVersion: input.calcEngineVersion,
          marginTiers: input.settings.margin_tiers ?? [],
        })
      : input.settings.discount_cents);
  return computeEstimateBreakdown({
    items: input.items,
    marginMultiplier: input.settings.margin_multiplier,
    marginMode: input.settings.margin_mode ?? "fixed",
    marginTiers: input.settings.margin_tiers ?? [],
    discountCents,
    discountMode: input.settings.discount_mode ?? "simple",
    discountStepsBp: input.settings.discount_steps ?? [],
    globalCoefficient: input.settings.global_coefficient ?? 1,
    taxRateBp: input.settings.tax_rate_bp,
    roundingMode: input.settings.rounding_mode,
    roundingStepCents: input.settings.rounding_step_cents,
    isLaborSplitEnabled: input.isLaborSplitEnabled,
    vatReverseCharge: input.settings.contractor_role === "subcontractor",
    laborRateById: input.laborRateById,
    laborRateAtelierById: input.laborRateAtelierById,
    laborRateChantierById: input.laborRateChantierById,
    calcEngineVersion: input.calcEngineVersion,
  });
}

export function buildLineCalculationInput(
  item: EstimateItem,
  maps: {
    laborRateById: Map<string, number>;
    laborRateAtelierById: Map<string, number>;
    laborRateChantierById: Map<string, number>;
  },
  options?: {
    taxRateBp?: number;
    rateOverrideByRoleId?: string;
    hourlyRateCents?: number;
    hourlyRateAtelierCents?: number;
    hourlyRateChantierCents?: number;
  }
) {
  const splitFields = readLaborSplitFields(item);
  const taxRate = options?.taxRateBp ?? item.tax_rate_bp ?? 0;
  const kFo = item.k_fo ?? 1;
  const hMo = item.h_mo ?? 0;
  const hMoMajoration = item.h_mo_majoration ?? 1;
  const kMo = item.k_mo ?? 1;
  const overrideRoleId = options?.rateOverrideByRoleId;

  const resolveRate = (
    roleId: string | null | undefined,
    map: Map<string, number>,
    overrideRate: number | undefined
  ) => {
    if (!roleId) return 0;
    if (overrideRoleId && roleId === overrideRoleId) {
      return Math.max(toFiniteNumber(overrideRate, 0), 0);
    }
    return map.get(roleId) ?? 0;
  };

  return {
    ...item,
    tax_rate_bp: taxRate,
    k_fo: kFo,
    h_mo: hMo,
    h_mo_majoration: hMoMajoration,
    k_mo: kMo,
    ...splitFields,
    labor_role_hourly_rate_cents: resolveRate(
      item.labor_role_id,
      maps.laborRateById,
      options?.hourlyRateCents
    ),
    labor_role_atelier_hourly_rate_cents: resolveRate(
      splitFields.labor_role_atelier_id,
      maps.laborRateAtelierById,
      options?.hourlyRateAtelierCents ?? options?.hourlyRateCents
    ),
    labor_role_chantier_hourly_rate_cents: resolveRate(
      splitFields.labor_role_chantier_id,
      maps.laborRateChantierById,
      options?.hourlyRateChantierCents ?? options?.hourlyRateCents
    ),
  };
}

export function computeLineValuesWithLaborContext(
  item: EstimateItem,
  maps: {
    laborRateById: Map<string, number>;
    laborRateAtelierById: Map<string, number>;
    laborRateChantierById: Map<string, number>;
  },
  options: {
    marginMultiplier: number;
    taxRateBp: number;
    isLaborSplitEnabled: boolean;
    rateOverrideByRoleId?: string;
    hourlyRateCents?: number;
    hourlyRateAtelierCents?: number;
    hourlyRateChantierCents?: number;
    vatReverseCharge?: boolean;
  }
) {
  const lineInput = buildLineCalculationInput(item, maps, {
    taxRateBp: options.taxRateBp,
    rateOverrideByRoleId: options.rateOverrideByRoleId,
    hourlyRateCents: options.hourlyRateCents,
    hourlyRateAtelierCents: options.hourlyRateAtelierCents,
    hourlyRateChantierCents: options.hourlyRateChantierCents,
  });
  return {
    lineInput,
    lineValues: computeEstimateLineValues(lineInput, {
      marginMultiplier: options.marginMultiplier,
      taxRateBp: options.vatReverseCharge ? 0 : options.taxRateBp,
      isLaborSplitEnabled: options.isLaborSplitEnabled,
    }),
  };
}

function useCalculationSettingsSlice(
  settings: EstimateSettingsState | null
): EstimateCalculationSettings | null {
  const hasSettings = settings !== null;
  const marginMultiplier = settings?.margin_multiplier ?? 1;
  const marginMode = settings?.margin_mode;
  const marginTiers = settings?.margin_tiers;
  const discountCents = settings?.discount_cents ?? 0;
  const discountAmountCents = settings?.discount_amount_cents;
  const discountBp = settings?.discount_bp;
  const discountMode = settings?.discount_mode;
  const discountSteps = settings?.discount_steps;
  const globalCoefficient = settings?.global_coefficient;
  const taxRateBp = settings?.tax_rate_bp ?? 0;
  const roundingMode = settings?.rounding_mode ?? "none";
  const roundingStepCents = settings?.rounding_step_cents ?? 0;
  const contractorRole = settings?.contractor_role;

  return useMemo<EstimateCalculationSettings | null>(() => {
    if (!hasSettings) return null;
    return {
      margin_multiplier: marginMultiplier,
      margin_mode: marginMode,
      margin_tiers: marginTiers,
      discount_cents: discountCents,
      discount_amount_cents: discountAmountCents,
      discount_bp: discountBp,
      discount_mode: discountMode,
      discount_steps: discountSteps,
      global_coefficient: globalCoefficient,
      tax_rate_bp: taxRateBp,
      rounding_mode: roundingMode,
      rounding_step_cents: roundingStepCents,
      contractor_role: contractorRole,
    };
  }, [
    contractorRole,
    discountAmountCents,
    discountBp,
    discountCents,
    discountMode,
    discountSteps,
    globalCoefficient,
    hasSettings,
    marginMode,
    marginMultiplier,
    marginTiers,
    roundingMode,
    roundingStepCents,
    taxRateBp,
  ]);
}

/**
 * Module de calcul d'affichage de l'editeur. Son interface expose les quatre
 * valeurs utiles au caller et garde le choix draft/snapshot v2 au meme seam.
 */
export function useEstimateEditorCalculation(
  input: EstimateEditorCalculationInput
): EstimateEditorCalculationResult {
  const {
    items,
    settings,
    savedSettings,
    version,
    calcEngineVersion,
    isReadOnly,
    isLaborSplitEnabled,
    laborRateById,
    laborRateAtelierById,
    laborRateChantierById,
    v3Breakdown,
  } = input;
  const isV3 = v3Breakdown !== undefined;
  const calculationSettings = useCalculationSettingsSlice(settings);
  const savedCalculationSettings = useCalculationSettingsSlice(savedSettings);

  const calculationState = useMemo(() => {
    if (!calculationSettings || isReadOnly || isV3) return null;
    const breakdown = computeDraftBreakdown({
      items,
      settings: calculationSettings,
      calcEngineVersion,
      isLaborSplitEnabled,
      laborRateById,
      laborRateAtelierById,
      laborRateChantierById,
    });
    const sectionTotalsCacheEntry = createCachedEditorSectionTotalsEntry({
      itemCount: items.length,
      breakdown,
      settings: calculationSettings,
      calcEngineVersion,
      isLaborSplitEnabled,
      laborRateById,
      laborRateAtelierById,
      laborRateChantierById,
    });
    cachedEditorSectionTotals.set(items, sectionTotalsCacheEntry);
    return { breakdown, sectionTotalsCacheEntry };
  }, [
    calcEngineVersion,
    calculationSettings,
    isLaborSplitEnabled,
    isReadOnly,
    isV3,
    items,
    laborRateAtelierById,
    laborRateById,
    laborRateChantierById,
  ]);
  const calculationBreakdown = calculationState?.breakdown ?? null;
  const sectionTotalsCacheEntry = calculationState?.sectionTotalsCacheEntry ?? null;

  const totals = useMemo(() => {
    if (!calculationSettings || isV3) return null;
    if (!isReadOnly || !version) {
      return calculationBreakdown?.totals ?? null;
    }
    return computeReadOnlyTotals({
      items,
      version: {
        ...version,
        discount_mode: calculationSettings.discount_mode ?? version.discount_mode,
        discount_steps: calculationSettings.discount_steps ?? version.discount_steps,
        global_coefficient:
          calculationSettings.global_coefficient ?? version.global_coefficient,
      },
      discountCents: calculationSettings.discount_cents,
      laborRateById,
      isLaborSplitEnabled,
      laborRateAtelierById,
      laborRateChantierById,
      marginTiers: calculationSettings.margin_tiers ?? [],
      roundingMode: calculationSettings.rounding_mode,
      roundingStepCents: calculationSettings.rounding_step_cents,
      calcEngineVersion,
      preserveStoredSnapshot: true,
      vatReverseCharge: calculationSettings.contractor_role === "subcontractor",
    });
  }, [
    calculationBreakdown,
    calculationSettings,
    calcEngineVersion,
    isLaborSplitEnabled,
    isReadOnly,
    isV3,
    items,
    laborRateAtelierById,
    laborRateById,
    laborRateChantierById,
    version,
  ]);

  const editorDisplayItems = useMemo(() => {
    if (isV3) return applyEstimateV3PreviewToItems(items, indexEstimateV3Lines(v3Breakdown));
    if (!isUnifiedEngine(calcEngineVersion)) return items;
    if (isReadOnly) {
      let hasChanges = false;
      const nextItems = new Array<EditorEstimateItem>(items.length);
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (
          item.item_type === "line" &&
          item.snapshot_pu_ht_cents != null &&
          item.pu_ht_cents !== item.snapshot_pu_ht_cents
        ) {
          hasChanges = true;
          nextItems[i] = { ...item, pu_ht_cents: item.snapshot_pu_ht_cents };
        } else {
          nextItems[i] = item;
        }
      }
      return hasChanges ? nextItems : items;
    }
    if (!calculationBreakdown) return items;
    let hasChanges = false;
    const nextItems = new Array<EditorEstimateItem>(items.length);
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const line = calculationBreakdown.lineById.get(item.id);
      if (
        line &&
        (item.pu_ht_cents !== line.puNetHtCents ||
          item.line_total_ht_cents !== line.saleNetHtCents ||
          item.line_tax_cents !== line.taxCents ||
          item.line_total_ttc_cents !== line.saleNetHtCents + line.taxCents)
      ) {
        hasChanges = true;
        nextItems[i] = {
          ...item,
          pu_ht_cents: line.puNetHtCents,
          line_total_ht_cents: line.saleNetHtCents,
          line_tax_cents: line.taxCents,
          line_total_ttc_cents: line.saleNetHtCents + line.taxCents,
        };
      } else {
        nextItems[i] = item;
      }
    }
    const displayItems = hasChanges ? nextItems : items;
    if (sectionTotalsCacheEntry && displayItems !== items) {
      cachedEditorSectionTotals.set(displayItems, sectionTotalsCacheEntry);
    }
    return displayItems;
  }, [
    calculationBreakdown,
    calcEngineVersion,
    isReadOnly,
    isV3,
    items,
    sectionTotalsCacheEntry,
    v3Breakdown,
  ]);

  const computePersistedTotals = useCallback(
    (nextItems: EditorEstimateItem[]) => {
      if (!savedCalculationSettings || isV3) return null;
      return computeDraftBreakdown({
        items: nextItems,
        settings: savedCalculationSettings,
        calcEngineVersion,
        isLaborSplitEnabled,
        laborRateById,
        laborRateAtelierById,
        laborRateChantierById,
      }).totals;
    },
    [
      calcEngineVersion,
      isLaborSplitEnabled,
      isV3,
      laborRateAtelierById,
      laborRateById,
      laborRateChantierById,
      savedCalculationSettings,
    ]
  );

  const persistedTotals = useMemo(
    () =>
      calculationBreakdown &&
      haveSameCalculationSettings(savedCalculationSettings, calculationSettings)
        ? calculationBreakdown.totals
        : computePersistedTotals(items),
    [
      calculationBreakdown,
      calculationSettings,
      computePersistedTotals,
      items,
      savedCalculationSettings,
    ]
  );

  return {
    totals,
    editorDisplayItems,
    persistedTotals,
    computePersistedTotals,
  };
}
