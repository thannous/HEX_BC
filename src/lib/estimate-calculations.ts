import { bankersRound, computeTaxCents } from "@/lib/money";
import { allocateProRata } from "@/lib/estimate-allocation";
import {
  allocateProRataPair,
  capCents,
  exceedsMaxCents,
  parseDecimalFactor,
  roundActiveCoefficientProduct,
  roundCentsByParsedFactor,
  roundDecimalCentsProducts,
} from "@/lib/estimate-decimal-cents";
import {
  aggregateEstimateV2Sections,
  buildStoredEstimateBreakdown,
  UNASSIGNED_SUPPLY_TYPE_KEY,
} from "@/lib/estimate-v2-snapshot";
import {
  resolveMarginMultiplier,
  type MarginTier,
} from "@/lib/estimates/margin-tiers";
import type { CalcEngineVersion } from "@/lib/estimates/engine/capabilities";

/** Maximum allowed margin multiplier (A6 overflow guard). */
export const MAX_MARGIN_MULTIPLIER = 100;

export type EstimateLineLike = {
  quantity: number | null;
  unit_price_ht_cents: number | null;
  tax_rate_bp: number | null;
  k_fo: number | null;
  h_mo: number | null;
  h_mo_majoration?: number | null;
  k_mo: number | null;
  h_mo_atelier?: number | null;
  k_mo_atelier?: number | null;
  labor_role_atelier_id?: string | null;
  h_mo_chantier?: number | null;
  k_mo_chantier?: number | null;
  labor_role_chantier_id?: string | null;
  labor_role_atelier_hourly_rate_cents?: number | null;
  labor_role_chantier_hourly_rate_cents?: number | null;
  pu_ht_cents: number | null;
  labor_role_hourly_rate_cents?: number | null;
};

export type ComputeEstimateLineValuesOptions = {
  marginMultiplier: number;
  taxRateBp: number;
  isLaborSplitEnabled: boolean;
  laborRateAtelierCents?: number | null;
  laborRateChantierCents?: number | null;
};

export type EstimateLineValues = {
  costLineCents: number;
  saleLineCents: number;
  puHtCents: number;
  taxLineCents: number;
  ttcLineCents: number;
  isCapped?: boolean;
};

export type EstimateTotals = {
  costSubtotalCents: number;
  saleSubtotalBeforeCoefficientCents: number;
  saleSubtotalCents: number;
  discountCents: number;
  appliedMarginMultiplier: number;
  globalCoefficient: number;
  discountMode: DiscountMode;
  discountStepTotals: DiscountStepTotal[];
  saleTotalCents: number;
  taxCents: number;
  ttcCents: number;
  roundedTtcCents: number;
  roundingAdjustmentCents: number;
  adjustedTaxCents: number;
  /**
   * Vrai quand le total a été écrêté au plafond de stockage (21 474 836,47 €).
   * Le montant annoncé est alors INFÉRIEUR au montant réel : à signaler à
   * l'utilisateur avant tout envoi.
   */
  isCapped?: boolean;
};

export type RoundingMode = "none" | "nearest" | "up" | "down";
export type MarginMode = "fixed" | "tiered";
export type DiscountMode = "simple" | "cascade";
export type DiscountStepTotal = {
  stepNumber: number;
  stepBp: number | null;
  subtotalBeforeCents: number;
  discountCents: number;
  subtotalAfterCents: number;
  cumulativeDiscountCents: number;
};
export type CascadeDiscountComputation = {
  discountCents: number;
  subtotalAfterDiscountCents: number;
  steps: DiscountStepTotal[];
};

function toSafeNumber(value: number | null | undefined, fallback: number) {
  return Number.isFinite(value ?? NaN) ? (value ?? fallback) : fallback;
}

function clampNonNegative(value: number) {
  return value < 0 ? 0 : value;
}

function clampMarginMultiplier(value: number | null | undefined): number {
  return Math.min(Math.max(toSafeNumber(value, 1), 0), MAX_MARGIN_MULTIPLIER);
}

function clampGlobalCoefficient(value: number | null | undefined): number {
  return Math.max(toSafeNumber(value, 1), 0);
}

function normalizeDiscountStepsBp(
  steps: Array<number | null | undefined> | null | undefined
): number[] {
  if (!Array.isArray(steps)) return [];
  return steps.map((step) => {
    const safeStep = bankersRound(toSafeNumber(step, 0));
    return Math.min(Math.max(safeStep, 0), 10000);
  });
}

export function hasActiveLaborSplitPayload(
  item: Pick<
    EstimateLineLike,
    | "h_mo_atelier"
    | "k_mo_atelier"
    | "labor_role_atelier_id"
    | "h_mo_chantier"
    | "k_mo_chantier"
    | "labor_role_chantier_id"
  >
) {
  const hMoAtelier = Math.max(toSafeNumber(item.h_mo_atelier, 0), 0);
  const hMoChantier = Math.max(toSafeNumber(item.h_mo_chantier, 0), 0);
  return (
    hMoAtelier > 0 ||
    (item.labor_role_atelier_id !== null &&
      item.labor_role_atelier_id !== undefined) ||
    hMoChantier > 0 ||
    (item.labor_role_chantier_id !== null &&
      item.labor_role_chantier_id !== undefined) ||
    ((item.k_mo_atelier ?? 1) !== 1) ||
    ((item.k_mo_chantier ?? 1) !== 1)
  );
}

function applyRounding(value: number, mode: RoundingMode, step: number) {
  if (mode === "none") return value;
  const safeStep = step > 0 ? step : 1;
  const ratio = value / safeStep;
  if (mode === "up") return Math.ceil(ratio) * safeStep;
  if (mode === "down") return Math.floor(ratio) * safeStep;
  return Math.round(ratio) * safeStep;
}

type ComputedLineCost = {
  costLineCents: number;
  isCapped: boolean;
  quantity: number;
  foCostRaw: number;
  moAtelierCostRaw: number;
  moChantierCostRaw: number;
};

function computeLineCostParts(
  item: EstimateLineLike,
  isLaborSplitEnabled: boolean,
  hourlyRateLegacyOverride?: number,
  laborRateAtelierCents?: number | null,
  laborRateChantierCents?: number | null
): ComputedLineCost {
  const quantity = Math.max(toSafeNumber(item.quantity, 0), 0);
  const unitPrice = Math.max(toSafeNumber(item.unit_price_ht_cents, 0), 0);
  const kFo = Math.max(toSafeNumber(item.k_fo, 1), 0);
  const hMoMajoration = Math.max(toSafeNumber(item.h_mo_majoration, 1), 0);
  const shouldUseLaborSplit =
    isLaborSplitEnabled && hasActiveLaborSplitPayload(item);

  const foCostRaw = quantity * unitPrice * kFo;

  if (shouldUseLaborSplit) {
    const hourlyRateAtelier = Math.max(
      toSafeNumber(
        laborRateAtelierCents ?? item.labor_role_atelier_hourly_rate_cents,
        0
      ),
      0
    );
    const hourlyRateChantier = Math.max(
      toSafeNumber(
        laborRateChantierCents ?? item.labor_role_chantier_hourly_rate_cents,
        0
      ),
      0
    );
    const hMoAtelier = Math.max(toSafeNumber(item.h_mo_atelier, 0), 0);
    const kMoAtelier = Math.max(toSafeNumber(item.k_mo_atelier, 1), 0);
    const hMoChantier = Math.max(toSafeNumber(item.h_mo_chantier, 0), 0);
    const kMoChantier = Math.max(toSafeNumber(item.k_mo_chantier, 1), 0);
    const cost = roundDecimalCentsProducts([
      [quantity, unitPrice, kFo],
      [hMoMajoration, hMoAtelier, hourlyRateAtelier, kMoAtelier],
      [hMoMajoration, hMoChantier, hourlyRateChantier, kMoChantier],
    ]);
    return {
      costLineCents: cost.cents,
      isCapped: cost.isCapped,
      quantity,
      foCostRaw,
      moAtelierCostRaw: hMoMajoration * hMoAtelier * hourlyRateAtelier * kMoAtelier,
      moChantierCostRaw: hMoMajoration * hMoChantier * hourlyRateChantier * kMoChantier,
    };
  }

  const hourlyRateLegacy = Math.max(
    toSafeNumber(hourlyRateLegacyOverride ?? item.labor_role_hourly_rate_cents ?? 0, 0),
    0
  );
  const hMo = Math.max(toSafeNumber(item.h_mo, 0), 0);
  const kMo = Math.max(toSafeNumber(item.k_mo, 1), 0);
  const cost = roundDecimalCentsProducts([
    [quantity, unitPrice, kFo],
    [hMoMajoration, hMo, hourlyRateLegacy, kMo],
  ]);
  return {
    costLineCents: cost.cents,
    isCapped: cost.isCapped,
    quantity,
    foCostRaw,
    moAtelierCostRaw: 0,
    moChantierCostRaw: hMoMajoration * hMo * hourlyRateLegacy * kMo,
  };
}

function resolveItemLaborRates(
  item: EstimateItemRecord,
  laborRateById: Map<string, number>,
  laborRateAtelierById?: Map<string, number>,
  laborRateChantierById?: Map<string, number>
): { legacy: number; atelier: number; chantier: number } {
  const legacy = item.labor_role_id
    ? Math.max(toSafeNumber(laborRateById.get(item.labor_role_id), 0), 0)
    : 0;
  const atelier = item.labor_role_atelier_id
    ? Math.max(
        toSafeNumber(
          laborRateAtelierById?.get(item.labor_role_atelier_id) ??
            laborRateById.get(item.labor_role_atelier_id),
          0
        ),
        0
      )
    : 0;
  const chantier = item.labor_role_chantier_id
    ? Math.max(
        toSafeNumber(
          laborRateChantierById?.get(item.labor_role_chantier_id) ??
            laborRateById.get(item.labor_role_chantier_id),
          0
        ),
        0
      )
    : 0;
  return { legacy, atelier, chantier };
}

export function computeEstimateLineValues(
  item: EstimateLineLike,
  {
    marginMultiplier,
    taxRateBp,
    isLaborSplitEnabled,
    laborRateAtelierCents,
    laborRateChantierCents,
  }: ComputeEstimateLineValuesOptions
): EstimateLineValues {
  // A6: cap margin to prevent integer overflow
  const safeMargin = clampMarginMultiplier(marginMultiplier);
  const safeTaxRate = Math.max(toSafeNumber(taxRateBp, 0), 0);

  // A1: single round after summation (was rounding FO and MO independently)
  const cost = computeLineCostParts(
    item,
    isLaborSplitEnabled,
    undefined,
    laborRateAtelierCents,
    laborRateChantierCents
  );
  const costLineCents = cost.costLineCents;
  // A6: cap sale line to avoid DB overflow
  const sale = roundCentsByParsedFactor(costLineCents, parseDecimalFactor(safeMargin));
  const saleLineCents = sale.cents;
  // A2: banker's rounding for PU to avoid systematic upward bias
  const puHtCents =
    cost.quantity > 0 ? bankersRound(saleLineCents / cost.quantity) : 0;
  const taxLineCents = computeTaxCents(saleLineCents, safeTaxRate);
  const ttcLineCents = saleLineCents + taxLineCents;

  return {
    costLineCents,
    saleLineCents,
    puHtCents,
    taxLineCents,
    ttcLineCents,
    ...(cost.isCapped || sale.isCapped ? { isCapped: true } : {}),
  };
}

export function computeCascadeDiscountCents(
  baseSubtotalCents: number,
  discountStepsBp: Array<number | null | undefined> | null | undefined
): CascadeDiscountComputation {
  const safeBaseSubtotal = clampNonNegative(
    capCents(bankersRound(toSafeNumber(baseSubtotalCents, 0)))
  );
  const normalizedSteps = normalizeDiscountStepsBp(discountStepsBp);

  if (safeBaseSubtotal <= 0 || normalizedSteps.length === 0) {
    return {
      discountCents: 0,
      subtotalAfterDiscountCents: safeBaseSubtotal,
      steps: [],
    };
  }

  let runningSubtotalCents = safeBaseSubtotal;
  let cumulativeDiscountCents = 0;
  const steps: DiscountStepTotal[] = normalizedSteps.map((stepBp, index) => {
    const subtotalBeforeCents = runningSubtotalCents;
    const computedDiscount = bankersRound((subtotalBeforeCents * stepBp) / 10000);
    const discountCents = Math.min(
      Math.max(computedDiscount, 0),
      subtotalBeforeCents
    );
    const subtotalAfterCents = subtotalBeforeCents - discountCents;
    cumulativeDiscountCents += discountCents;
    runningSubtotalCents = subtotalAfterCents;

    return {
      stepNumber: index + 1,
      stepBp,
      subtotalBeforeCents,
      discountCents,
      subtotalAfterCents,
      cumulativeDiscountCents,
    };
  });

  return {
    discountCents: cumulativeDiscountCents,
    subtotalAfterDiscountCents: runningSubtotalCents,
    steps,
  };
}

export function computeEstimateTotals({
  lineItems,
  marginMultiplier,
  marginMode,
  marginTiers,
  discountCents,
  discountMode,
  discount_mode,
  discountStepsBp,
  discount_steps,
  globalCoefficient,
  global_coefficient,
  taxRateBp,
  roundingMode,
  roundingStepCents,
  isLaborSplitEnabled,
  vatReverseCharge,
}: {
  lineItems: EstimateLineLike[];
  marginMultiplier: number;
  marginMode: MarginMode;
  marginTiers: MarginTier[];
  discountCents: number;
  discountMode?: DiscountMode;
  discount_mode?: DiscountMode;
  discountStepsBp?: Array<number | null | undefined> | null;
  discount_steps?: Array<number | null | undefined> | null;
  globalCoefficient?: number | null;
  global_coefficient?: number | null;
  taxRateBp: number;
  roundingMode: RoundingMode;
  roundingStepCents: number;
  isLaborSplitEnabled: boolean;
  /**
   * EST-E27 — TVA autoliquidee (sous-traitance de travaux immobiliers,
   * art. 283, 2 nonies du CGI). Le sous-traitant facture HORS TAXE : toutes les
   * lignes passent a taux zero, y compris celles qui portent un taux propre, et
   * le TTC egale le HT.
   *
   * Optionnel a dessein : le rendre obligatoire casserait les appelants sans
   * rien apporter, le defaut `false` etant le regime normal.
   */
  vatReverseCharge?: boolean;
}): EstimateTotals {
  // A6: cap margin
  const safeMargin = clampMarginMultiplier(marginMultiplier);
  const safeMarginMode: MarginMode = marginMode === "tiered" ? "tiered" : "fixed";
  // EST-E26 (T6, étape 6) : marginTiers est requis. Plus de repli silencieux
  // sur getMarginTiers() ; un tableau vide reste géré par resolveMarginMultiplier
  // (margin-tiers.ts), seul et unique point de repli sur le barème par défaut.
  const safeMarginTiers = marginTiers;
  const safeDiscountMode: DiscountMode =
    (discountMode ?? discount_mode) === "cascade" ? "cascade" : "simple";
  const safeDiscountStepsBp = normalizeDiscountStepsBp(
    discountStepsBp ?? discount_steps
  );
  const safeGlobalCoefficient = clampGlobalCoefficient(
    globalCoefficient ?? global_coefficient
  );
  // EST-E27 : en autoliquidation, le taux effectif est zero. C'est le SEUL
  // endroit ou le taux est resolu, pour le pied comme pour les lignes : les deux
  // chemins voient donc forcement le meme regime, sans quoi on reproduirait la
  // divergence que T6 vient de corriger.
  const isVatReverseCharge = vatReverseCharge === true;
  const safeTaxRate = isVatReverseCharge
    ? 0
    : Math.max(toSafeNumber(taxRateBp, 0), 0);

  // EST-028: compute raw costs once; reuse them directly when resolving fixed or tiered margin.
  let costSubtotalCents = 0;
  let saleSubtotalBeforeCoefficientCents = 0;
  let lineTaxTotalCents = 0;
  let lineIsCapped = false;
  let appliedMarginMultiplier: number;

  if (safeMarginMode === "fixed") {
    appliedMarginMultiplier = safeMargin;
    const parsedMargin = parseDecimalFactor(appliedMarginMultiplier);
    for (let i = 0; i < lineItems.length; i += 1) {
      const cost = computeLineCostParts(lineItems[i], isLaborSplitEnabled);
      costSubtotalCents += cost.costLineCents;
      const sale = roundCentsByParsedFactor(cost.costLineCents, parsedMargin);
      saleSubtotalBeforeCoefficientCents += sale.cents;
      lineTaxTotalCents += computeTaxCents(sale.cents, safeTaxRate);
      if (cost.isCapped || sale.isCapped) lineIsCapped = true;
    }
  } else {
    const lineCount = lineItems.length;
    const costs = new Int32Array(lineCount);
    for (let i = 0; i < lineCount; i += 1) {
      const cost = computeLineCostParts(lineItems[i], isLaborSplitEnabled);
      costs[i] = cost.costLineCents;
      costSubtotalCents += cost.costLineCents;
      if (cost.isCapped) lineIsCapped = true;
    }
    appliedMarginMultiplier = clampMarginMultiplier(
      resolveMarginMultiplier(costSubtotalCents, safeMarginTiers)
    );
    const parsedMargin = parseDecimalFactor(appliedMarginMultiplier);
    for (let i = 0; i < lineCount; i += 1) {
      const sale = roundCentsByParsedFactor(costs[i], parsedMargin);
      saleSubtotalBeforeCoefficientCents += sale.cents;
      lineTaxTotalCents += computeTaxCents(sale.cents, safeTaxRate);
      if (sale.isCapped) lineIsCapped = true;
    }
  }

  const saleSubtotalBeforeCapCents = roundActiveCoefficientProduct(
    saleSubtotalBeforeCoefficientCents, safeGlobalCoefficient
  );
  // Le plafond int32 écrête silencieusement : on mémorise le dépassement pour
  // pouvoir l'afficher, plutôt que d'annoncer un total minoré sans le dire.
  const isCapped = lineIsCapped || exceedsMaxCents(saleSubtotalBeforeCapCents);
  const saleSubtotalCents = clampNonNegative(
    capCents(saleSubtotalBeforeCapCents)
  );

  let safeDiscount = 0;
  let discountStepTotals: DiscountStepTotal[] = [];

  if (safeDiscountMode === "cascade") {
    const cascadeDiscount = computeCascadeDiscountCents(
      saleSubtotalCents,
      safeDiscountStepsBp
    );
    safeDiscount = cascadeDiscount.discountCents;
    discountStepTotals = cascadeDiscount.steps;
  } else if (safeDiscountStepsBp.length > 0) {
    const simpleDiscount = computeCascadeDiscountCents(
      saleSubtotalCents,
      [safeDiscountStepsBp[0]]
    );
    safeDiscount = simpleDiscount.discountCents;
    discountStepTotals = simpleDiscount.steps;
  } else {
    safeDiscount = Math.min(
      Math.max(toSafeNumber(discountCents, 0), 0),
      saleSubtotalCents
    );
    if (safeDiscount > 0) {
      const subtotalAfterCents = saleSubtotalCents - safeDiscount;
      discountStepTotals = [
        {
          stepNumber: 1,
          stepBp: null,
          subtotalBeforeCents: saleSubtotalCents,
          discountCents: safeDiscount,
          subtotalAfterCents,
          cumulativeDiscountCents: safeDiscount,
        },
      ];
    }
  }

  const saleTotalCents = Math.max(saleSubtotalCents - safeDiscount, 0);
  const taxBeforeDiscountCents =
    safeGlobalCoefficient === 1
      ? lineTaxTotalCents
      : computeTaxCents(saleSubtotalCents, safeTaxRate);
  // A5: tax = sum of per-line taxes minus tax on the discount amount
  const discountTaxCents = computeTaxCents(safeDiscount, safeTaxRate);
  const taxCents = Math.max(taxBeforeDiscountCents - discountTaxCents, 0);
  const ttcCents = saleTotalCents + taxCents;
  // EST-E27 : sans TVA, le TTC EST le HT. Lui appliquer l'arrondi TTC creerait
  // un ecart que `adjustedTaxCents` presenterait ensuite comme de la taxe — une
  // TVA fantome sur un document qui ne doit en porter aucune.
  const roundedCandidate = isVatReverseCharge
    ? ttcCents
    : applyRounding(ttcCents, roundingMode, roundingStepCents);
  const roundedTtcCents = Math.max(roundedCandidate, saleTotalCents);
  const roundingAdjustmentCents = roundedTtcCents - ttcCents;
  const adjustedTaxCents = roundedTtcCents - saleTotalCents;

  return {
    costSubtotalCents,
    saleSubtotalBeforeCoefficientCents,
    saleSubtotalCents,
    discountCents: safeDiscount,
    appliedMarginMultiplier,
    globalCoefficient: safeGlobalCoefficient,
    discountMode: safeDiscountMode,
    discountStepTotals,
    saleTotalCents,
    taxCents,
    ttcCents,
    roundedTtcCents,
    roundingAdjustmentCents,
    adjustedTaxCents,
    isCapped,
  };
}

/* ---------- B5: extracted business helpers ---------- */

/**
 * Lightweight item shape used by normalization / discount functions.
 * Satisfies Database["public"]["Tables"]["estimate_items"]["Row"].
 */
export type EstimateItemRecord = EstimateLineLike & {
  id: string;
  item_type: string;
  parent_id: string | null;
  title: string;
  description: string | null;
  position: number;
  labor_role_id: string | null;
  labor_role_atelier_id?: string | null;
  labor_role_chantier_id?: string | null;
  category_id: string | null;
  supply_type_id?: string | null;
  fo_provision?: number | null;
  line_total_ht_cents: number | null;
  line_tax_cents: number | null;
  line_total_ttc_cents: number | null;
  snapshot_pu_ht_cents?: number | null;
  snapshot_fo_ht_cents?: number | null;
  snapshot_mo_ht_cents?: number | null;
  snapshot_mo_atelier_ht_cents?: number | null;
  snapshot_mo_chantier_ht_cents?: number | null;
};

export type EstimateVersionForCalc = {
  margin_multiplier: number;
  margin_mode?: MarginMode;
  tax_rate_bp: number;
  discount_bp: number;
  discount_amount_cents?: number | null;
  discount_mode?: DiscountMode;
  discount_steps?: Array<number | null> | null;
  global_coefficient?: number | null;
  status?: string;
  total_ht_cents?: number | null;
  total_tax_cents?: number | null;
  total_ttc_cents?: number | null;
  rounding_adjustment_cents?: number | null;
  calc_engine_version?: number;
  content_revision?: number;
  calc_snapshot_content_revision?: number | null;
  calc_snapshot_context?: unknown;
};

export type SectionTotals = {
  foTotalCents: number;
  moTotalCents: number;
  moAtelierTotalCents: number;
  moChantierTotalCents: number;
  totalHtCents: number;
  totalTtcCents: number;
  supplyTypeFoTotalsCents?: Record<string, number>;
};

export type ComputeSectionTotalsInput = {
  items: EstimateItemRecord[];
  sectionId: string;
  marginMultiplier: number;
  taxRateBp: number;
  discountCents: number;
  // Grandeurs de VERSION (EST-E26 étape 9) : ignorées en calcEngineVersion 1,
  // portées jusqu'au moteur unifié en version 2.
  marginMode: MarginMode;
  marginTiers: MarginTier[];
  globalCoefficient: number;
  discountMode: DiscountMode;
  discountStepsBp: number[];
  calcEngineVersion: CalcEngineVersion;
  laborRateById: Map<string, number>;
  isLaborSplitEnabled: boolean;
  laborRateAtelierById?: Map<string, number>;
  laborRateChantierById?: Map<string, number>;
};

export type ComputeAllSectionTotalsInput = {
  items: EstimateItemRecord[];
  marginMultiplier: number;
  taxRateBp: number;
  discountCents: number;
  // Grandeurs de VERSION (EST-E26 étape 9) : ignorées en calcEngineVersion 1,
  // portées jusqu'au moteur unifié en version 2.
  marginMode: MarginMode;
  marginTiers: MarginTier[];
  globalCoefficient: number;
  discountMode: DiscountMode;
  discountStepsBp: number[];
  calcEngineVersion: CalcEngineVersion;
  laborRateById: Map<string, number>;
  isLaborSplitEnabled: boolean;
  laborRateAtelierById?: Map<string, number>;
  laborRateChantierById?: Map<string, number>;
  /** Utilise exclusivement les montants ligne figes, sans tarif ni flag live. */
  preserveStoredSnapshot?: boolean;
  sectionIds?: Iterable<string>;
};

export type EstimateLineSaleSplit = {
  foSaleLineCents: number;
  moSaleLineCents: number;
  moAtelierSaleLineCents: number;
  moChantierSaleLineCents: number;
  saleLineCents: number;
  taxLineCents: number;
};

type SectionSubtotalAccumulator = {
  foSaleSubtotalCents: number;
  moSaleSubtotalCents: number;
  moAtelierSaleSubtotalCents: number;
  moChantierSaleSubtotalCents: number;
  htSubtotalCents: number;
  taxSubtotalCents: number;
  foSaleSubtotalBySupplyType: Map<string, number>;
};

const ZERO_SECTION_TOTALS: SectionTotals = {
  foTotalCents: 0,
  moTotalCents: 0,
  moAtelierTotalCents: 0,
  moChantierTotalCents: 0,
  totalHtCents: 0,
  totalTtcCents: 0,
  supplyTypeFoTotalsCents: {},
};

function createSectionSubtotalAccumulator(): SectionSubtotalAccumulator {
  return {
    foSaleSubtotalCents: 0,
    moSaleSubtotalCents: 0,
    moAtelierSaleSubtotalCents: 0,
    moChantierSaleSubtotalCents: 0,
    htSubtotalCents: 0,
    taxSubtotalCents: 0,
    foSaleSubtotalBySupplyType: new Map<string, number>(),
  };
}

function mergeSectionSubtotalAccumulators(
  target: SectionSubtotalAccumulator,
  source: SectionSubtotalAccumulator
) {
  target.foSaleSubtotalCents += source.foSaleSubtotalCents;
  target.moSaleSubtotalCents += source.moSaleSubtotalCents;
  target.moAtelierSaleSubtotalCents += source.moAtelierSaleSubtotalCents;
  target.moChantierSaleSubtotalCents += source.moChantierSaleSubtotalCents;
  target.htSubtotalCents += source.htSubtotalCents;
  target.taxSubtotalCents += source.taxSubtotalCents;

  source.foSaleSubtotalBySupplyType.forEach((value, key) => {
    target.foSaleSubtotalBySupplyType.set(
      key,
      (target.foSaleSubtotalBySupplyType.get(key) ?? 0) + value
    );
  });
}

function convertSectionSubtotalToTotals(input: {
  subtotal: SectionSubtotalAccumulator;
  estimateSaleSubtotalCents: number;
  safeDiscount: number;
  safeTaxRate: number;
}): SectionTotals {
  const sectionBeforeDiscount = input.subtotal;
  if (sectionBeforeDiscount.htSubtotalCents <= 0) {
    return { ...ZERO_SECTION_TOTALS, supplyTypeFoTotalsCents: {} };
  }

  const sectionDiscountCents =
    input.safeDiscount > 0 && input.estimateSaleSubtotalCents > 0
      ? Math.min(
          sectionBeforeDiscount.htSubtotalCents,
          Math.round(
            (input.safeDiscount * sectionBeforeDiscount.htSubtotalCents) /
              input.estimateSaleSubtotalCents
          )
        )
      : 0;

  const totalHtCents = Math.max(
    sectionBeforeDiscount.htSubtotalCents - sectionDiscountCents,
    0
  );

  const foDiscountCents =
    sectionDiscountCents > 0 && sectionBeforeDiscount.htSubtotalCents > 0
      ? Math.min(
          sectionBeforeDiscount.foSaleSubtotalCents,
          Math.round(
            (sectionDiscountCents * sectionBeforeDiscount.foSaleSubtotalCents) /
              sectionBeforeDiscount.htSubtotalCents
          )
        )
      : 0;

  const foTotalCents = Math.min(
    Math.max(sectionBeforeDiscount.foSaleSubtotalCents - foDiscountCents, 0),
    totalHtCents
  );
  const moTotalCents = totalHtCents - foTotalCents;
  const moDiscountCents = Math.max(sectionDiscountCents - foDiscountCents, 0);
  const moAtelierDiscountCents =
    moDiscountCents > 0 && sectionBeforeDiscount.moSaleSubtotalCents > 0
      ? Math.min(
          sectionBeforeDiscount.moAtelierSaleSubtotalCents,
          Math.round(
            (moDiscountCents * sectionBeforeDiscount.moAtelierSaleSubtotalCents) /
              sectionBeforeDiscount.moSaleSubtotalCents
          )
        )
      : 0;

  const moAtelierTotalCents = Math.min(
    Math.max(
      sectionBeforeDiscount.moAtelierSaleSubtotalCents - moAtelierDiscountCents,
      0
    ),
    moTotalCents
  );
  const moChantierTotalCents = moTotalCents - moAtelierTotalCents;
  const discountTaxCents = computeTaxCents(sectionDiscountCents, input.safeTaxRate);
  const taxAfterDiscountCents = Math.max(
    sectionBeforeDiscount.taxSubtotalCents - discountTaxCents,
    0
  );
  const totalTtcCents = totalHtCents + taxAfterDiscountCents;

  const supplyTypeFoTotalsCents: Record<string, number> = {};
  const groupedEntries = Array.from(
    sectionBeforeDiscount.foSaleSubtotalBySupplyType.entries()
  );

  if (groupedEntries.length > 0 && sectionBeforeDiscount.foSaleSubtotalCents > 0) {
    let allocatedDiscount = 0;
    let allocatedTotals = 0;

    groupedEntries.forEach(([key, subtotal], index) => {
      const isLast = index === groupedEntries.length - 1;
      const discountShare = isLast
        ? Math.max(foDiscountCents - allocatedDiscount, 0)
        : Math.min(
            subtotal,
            Math.round(
              (foDiscountCents * subtotal) / sectionBeforeDiscount.foSaleSubtotalCents
            )
          );
      allocatedDiscount += discountShare;

      const netTotal = isLast
        ? Math.max(foTotalCents - allocatedTotals, 0)
        : Math.max(subtotal - discountShare, 0);
      allocatedTotals += netTotal;
      supplyTypeFoTotalsCents[key] = netTotal;
    });
  }

  return {
    foTotalCents,
    moTotalCents,
    moAtelierTotalCents,
    moChantierTotalCents,
    totalHtCents,
    totalTtcCents,
    supplyTypeFoTotalsCents,
  };
}

function buildLineSaleSplitFromCost(
  cost: ComputedLineCost,
  saleLineCents: number,
  taxLineCents: number,
  marginMultiplier: number
): EstimateLineSaleSplit {
  const moCostRaw = cost.moAtelierCostRaw + cost.moChantierCostRaw;
  const costRawTotal = cost.foCostRaw + moCostRaw;

  if (costRawTotal <= 0 || saleLineCents <= 0) {
    return {
      foSaleLineCents: 0,
      moSaleLineCents: saleLineCents,
      moAtelierSaleLineCents: 0,
      moChantierSaleLineCents: saleLineCents,
      saleLineCents,
      taxLineCents,
    };
  }

  // Keep the MO component independent from FO inputs. Any cent-level rounding
  // residual from the canonical line total is assigned to FO, never to MO.
  const moSaleLineCents = Math.min(
    Math.max(bankersRound(moCostRaw * marginMultiplier), 0),
    saleLineCents
  );
  const foSaleLineCents = saleLineCents - moSaleLineCents;
  const moAtelierSaleLineCents = Math.min(
    Math.max(bankersRound(cost.moAtelierCostRaw * marginMultiplier), 0),
    moSaleLineCents
  );
  const moChantierSaleLineCents = moSaleLineCents - moAtelierSaleLineCents;

  return {
    foSaleLineCents,
    moSaleLineCents,
    moAtelierSaleLineCents,
    moChantierSaleLineCents,
    saleLineCents,
    taxLineCents,
  };
}

export function computeEstimateLineSaleSplit(
  item: EstimateItemRecord,
  {
    marginMultiplier,
    taxRateBp,
    laborRateById,
    isLaborSplitEnabled,
    laborRateAtelierById,
    laborRateChantierById,
  }: {
    marginMultiplier: number;
    taxRateBp: number;
    laborRateById: Map<string, number>;
    isLaborSplitEnabled: boolean;
    laborRateAtelierById: Map<string, number>;
    laborRateChantierById: Map<string, number>;
  }
): EstimateLineSaleSplit {
  const rates = resolveItemLaborRates(
    item,
    laborRateById,
    laborRateAtelierById,
    laborRateChantierById
  );
  const cost = computeLineCostParts(
    item,
    isLaborSplitEnabled,
    rates.legacy,
    rates.atelier,
    rates.chantier
  );
  const safeMargin = clampMarginMultiplier(marginMultiplier);
  const safeTaxRate = Math.max(toSafeNumber(taxRateBp, 0), 0);
  const sale = roundCentsByParsedFactor(cost.costLineCents, parseDecimalFactor(safeMargin));
  const taxLineCents = computeTaxCents(sale.cents, safeTaxRate);

  return buildLineSaleSplitFromCost(cost, sale.cents, taxLineCents, marginMultiplier);
}

/**
 * Compute the HT/TTC subtotal of a section and all of its descendants.
 * Applies global discount proportionally to the section subtotal.
 */
export function computeSectionTotals({
  items,
  sectionId,
  marginMultiplier,
  taxRateBp,
  discountCents,
  marginMode,
  marginTiers,
  globalCoefficient,
  discountMode,
  discountStepsBp,
  calcEngineVersion,
  laborRateById,
  isLaborSplitEnabled,
  laborRateAtelierById = laborRateById,
  laborRateChantierById = laborRateById,
}: ComputeSectionTotalsInput): SectionTotals {
  const totalsBySectionId = computeAllSectionTotals({
    items,
    marginMultiplier,
    taxRateBp,
    discountCents,
    marginMode,
    marginTiers,
    globalCoefficient,
    discountMode,
    discountStepsBp,
    calcEngineVersion,
    laborRateById,
    isLaborSplitEnabled,
    laborRateAtelierById,
    laborRateChantierById,
    sectionIds: [sectionId],
  });

  return totalsBySectionId.get(sectionId) ?? {
    ...ZERO_SECTION_TOTALS,
    supplyTypeFoTotalsCents: {},
  };
}

function aggregateV1SectionsFromSplits({
  items,
  lineSplitById,
  estimateSaleSubtotalCents,
  safeDiscount,
  safeTaxRate,
  sectionIds,
}: {
  items: EstimateItemRecord[];
  lineSplitById: Map<string, EstimateLineSaleSplit>;
  estimateSaleSubtotalCents: number;
  safeDiscount: number;
  safeTaxRate: number;
  sectionIds?: Iterable<string>;
}): Map<string, SectionTotals> {
  const result = new Map<string, SectionTotals>();
  if (items.length === 0) {
    return result;
  }

  const sectionIdFilter = sectionIds ? new Set(sectionIds) : null;
  const sectionById = new Map<string, EstimateItemRecord>();
  const sectionIdsInSource: string[] = [];
  const childrenByParent = new Map<string, EstimateItemRecord[]>();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item.item_type === "section") {
      sectionById.set(item.id, item);
      sectionIdsInSource.push(item.id);
    }

    if (!item.parent_id) continue;
    let siblings = childrenByParent.get(item.parent_id);
    if (!siblings) {
      siblings = [];
      childrenByParent.set(item.parent_id, siblings);
    }
    siblings.push(item);
  }

  if (sectionById.size === 0) {
    return result;
  }

  const sectionTotalsBeforeDiscountById = new Map<
    string,
    SectionSubtotalAccumulator
  >();
  const rootSectionIds: string[] = [];
  for (let i = 0; i < sectionIdsInSource.length; i += 1) {
    const id = sectionIdsInSource[i];
    const section = sectionById.get(id);
    if (!section || section.item_type !== "section") continue;
    if (!section.parent_id || !sectionById.has(section.parent_id)) {
      rootSectionIds.push(id);
    }
  }

  const visited = new Set<string>();
  const traversalRoots = [...rootSectionIds, ...sectionIdsInSource];

  for (let r = 0; r < traversalRoots.length; r += 1) {
    const rootSectionId = traversalRoots[r];
    if (visited.has(rootSectionId)) continue;

    const stack: Array<{ sectionId: string; visitedChildren: boolean }> = [
      { sectionId: rootSectionId, visitedChildren: false },
    ];

    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) continue;

      if (!current.visitedChildren) {
        if (visited.has(current.sectionId)) continue;
        stack.push({
          sectionId: current.sectionId,
          visitedChildren: true,
        });
        const children = childrenByParent.get(current.sectionId);
        if (children) {
          for (let index = children.length - 1; index >= 0; index -= 1) {
            const child = children[index];
            if (child.item_type === "section") {
              stack.push({
                sectionId: child.id,
                visitedChildren: false,
              });
            }
          }
        }
        continue;
      }

      const subtotal = createSectionSubtotalAccumulator();
      const children = childrenByParent.get(current.sectionId);
      if (children) {
        for (let c = 0; c < children.length; c += 1) {
          const child = children[c];
          if (child.item_type === "line") {
            const split = lineSplitById.get(child.id);
            if (!split) continue;

            subtotal.foSaleSubtotalCents += split.foSaleLineCents;
            subtotal.moSaleSubtotalCents += split.moSaleLineCents;
            subtotal.moAtelierSaleSubtotalCents += split.moAtelierSaleLineCents;
            subtotal.moChantierSaleSubtotalCents += split.moChantierSaleLineCents;
            subtotal.htSubtotalCents += split.saleLineCents;
            subtotal.taxSubtotalCents += split.taxLineCents;

            if (split.foSaleLineCents > 0) {
              const key = child.supply_type_id ?? UNASSIGNED_SUPPLY_TYPE_KEY;
              subtotal.foSaleSubtotalBySupplyType.set(
                key,
                (subtotal.foSaleSubtotalBySupplyType.get(key) ?? 0) +
                  split.foSaleLineCents
              );
            }
            continue;
          }

          const childTotalsBeforeDiscount =
            sectionTotalsBeforeDiscountById.get(child.id);
          if (!childTotalsBeforeDiscount) continue;
          mergeSectionSubtotalAccumulators(subtotal, childTotalsBeforeDiscount);
        }
      }

      sectionTotalsBeforeDiscountById.set(current.sectionId, subtotal);
      visited.add(current.sectionId);
    }
  }

  for (let i = 0; i < sectionIdsInSource.length; i += 1) {
    const sectionId = sectionIdsInSource[i];
    if (sectionIdFilter && !sectionIdFilter.has(sectionId)) {
      continue;
    }

    const subtotal =
      sectionTotalsBeforeDiscountById.get(sectionId) ??
      createSectionSubtotalAccumulator();
    result.set(
      sectionId,
      convertSectionSubtotalToTotals({
        subtotal,
        estimateSaleSubtotalCents,
        safeDiscount,
        safeTaxRate,
      })
    );
  }

  if (sectionIdFilter) {
    sectionIdFilter.forEach((sectionId) => {
      if (!result.has(sectionId)) {
        result.set(sectionId, {
          ...ZERO_SECTION_TOTALS,
          supplyTypeFoTotalsCents: {},
        });
      }
    });
  }

  return result;
}

/**
 * Compute HT/TTC totals for multiple sections in a single pass.
 * This is optimized for editor rendering paths where many section totals are needed.
 */
export function computeAllSectionTotals({
  items,
  marginMultiplier,
  taxRateBp,
  discountCents,
  marginMode,
  marginTiers,
  globalCoefficient,
  discountMode,
  discountStepsBp,
  calcEngineVersion,
  laborRateById,
  isLaborSplitEnabled,
  laborRateAtelierById = laborRateById,
  laborRateChantierById = laborRateById,
  preserveStoredSnapshot = false,
  sectionIds,
}: ComputeAllSectionTotalsInput): Map<string, SectionTotals> {
  // EST-E26 (T6, étape 9) : en version 2, les sections DÉRIVENT du moteur unifié
  // (agrégation nette réconciliée, le coefficient global entre enfin dans les
  // sections). En version 1, chemin historique strictement inchangé ci-dessous.
  if (calcEngineVersion === 2) {
    const breakdown = preserveStoredSnapshot
      ? buildStoredEstimateBreakdown({ items })
      : computeEstimateBreakdown({
          items,
          marginMultiplier,
          marginMode,
          marginTiers,
          globalCoefficient,
          discountMode,
          discountCents,
          discountStepsBp,
          taxRateBp,
          roundingMode: "none",
          roundingStepCents: 0,
          isLaborSplitEnabled,
          laborRateById,
          laborRateAtelierById,
          laborRateChantierById,
          calcEngineVersion,
        });
    if (!sectionIds) return breakdown.sectionById;
    const filtered = new Map<string, SectionTotals>();
    for (const sectionId of sectionIds) {
      filtered.set(
        sectionId,
        breakdown.sectionById.get(sectionId) ?? {
          ...ZERO_SECTION_TOTALS,
          supplyTypeFoTotalsCents: {},
        }
      );
    }
    return filtered;
  }

  if (items.length === 0) {
    return new Map<string, SectionTotals>();
  }

  let hasSection = false;
  for (let i = 0; i < items.length; i += 1) {
    if (items[i].item_type === "section") {
      hasSection = true;
      break;
    }
  }
  if (!hasSection) {
    return new Map<string, SectionTotals>();
  }

  const safeMargin = clampMarginMultiplier(marginMultiplier);
  const parsedMargin = parseDecimalFactor(safeMargin);
  const safeTaxRate = Math.max(toSafeNumber(taxRateBp, 0), 0);
  const safeDiscount = Math.max(toSafeNumber(discountCents, 0), 0);

  const lineSplitById = new Map<string, EstimateLineSaleSplit>();
  let estimateSaleSubtotalCents = 0;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item.item_type !== "line") continue;
    const rates = resolveItemLaborRates(
      item,
      laborRateById,
      laborRateAtelierById,
      laborRateChantierById
    );
    const cost = computeLineCostParts(
      item,
      isLaborSplitEnabled,
      rates.legacy,
      rates.atelier,
      rates.chantier
    );
    const sale = roundCentsByParsedFactor(cost.costLineCents, parsedMargin);
    const taxLineCents = computeTaxCents(sale.cents, safeTaxRate);
    const split = buildLineSaleSplitFromCost(cost, sale.cents, taxLineCents, safeMargin);
    lineSplitById.set(item.id, split);
    estimateSaleSubtotalCents += split.saleLineCents;
  }

  return aggregateV1SectionsFromSplits({
    items,
    lineSplitById,
    estimateSaleSubtotalCents,
    safeDiscount,
    safeTaxRate,
    sectionIds,
  });
}

/* ---------- moteur unifié (EST-E26, T6 phase C, étape 8) ---------- */

export type EstimateLineBreakdown = {
  costLineCents: number;
  /** Vente ligne brute : avant coefficient global, avant remise. */
  saleGrossCents: number;
  /** Part de la ligne dans le sous-total APRÈS coefficient global. */
  coefficientShareCents: number;
  /** Part de la remise imputée à la ligne. */
  discountShareCents: number;
  /** Vente nette : `coefficientShareCents - discountShareCents`. Σ === pied. */
  saleNetHtCents: number;
  foNetCents: number;
  moNetCents: number;
  moAtelierNetCents: number;
  moChantierNetCents: number;
  puNetHtCents: number;
  taxCents: number;
};

export type EstimateBreakdown = {
  totals: EstimateTotals;
  lineById: Map<string, EstimateLineBreakdown>;
  sectionById: Map<string, SectionTotals>;
  /** Lignes hors de toute section (rattachées à la racine du devis). */
  rootLineIds: string[];
  invariants: { sumAllocatedHtCents: number; matchesFooter: boolean };
};

export type EstimateComputationInput = {
  items: EstimateItemRecord[];
  marginMultiplier: number;
  marginMode: MarginMode;
  marginTiers: MarginTier[];
  globalCoefficient: number;
  discountMode: DiscountMode;
  discountCents: number;
  discountStepsBp: number[];
  taxRateBp: number;
  roundingMode: RoundingMode;
  roundingStepCents: number;
  isLaborSplitEnabled: boolean;
  laborRateById: Map<string, number>;
  laborRateAtelierById: Map<string, number>;
  laborRateChantierById: Map<string, number>;
  calcEngineVersion: CalcEngineVersion;
  /** TVA autoliquidee : le taux nominal reste stocke, le taux effectif est nul. */
  vatReverseCharge?: boolean;
};

/**
 * Fonction d'autorité du moteur de totaux (EST-E26 §2.1). Produit un breakdown
 * complet — pied, par ligne, par section, lignes racine — où l'invariant
 * « Σ lignes === Σ sections === pied » est vrai AU CENTIME en version 2.
 *
 * Garde-fou `calcEngineVersion` : en version 1 (tous les devis existants tant
 * que le rollout n'a pas eu lieu), on DÉLÈGUE au chemin historique
 * (computeEstimateTotals + computeAllSectionTotals), sans allocation
 * descendante, et on marque `invariants.matchesFooter = false` — comportement
 * strictement inchangé. Seule la version 2 (opt-in) applique l'allocation
 * réconciliée et la TVA par ligne sur le net (suppression de la double branche).
 */
export function computeEstimateBreakdown(
  input: EstimateComputationInput
): EstimateBreakdown {
  const {
    items,
    isLaborSplitEnabled,
    laborRateById,
    laborRateAtelierById,
    laborRateChantierById,
    taxRateBp,
    calcEngineVersion,
  } = input;
  const isVatReverseCharge = input.vatReverseCharge === true;
  const safeTaxRate = isVatReverseCharge
    ? 0
    : Math.max(toSafeNumber(taxRateBp, 0), 0);
  const safeMargin = clampMarginMultiplier(input.marginMultiplier);
  const safeMarginMode: MarginMode =
    input.marginMode === "tiered" ? "tiered" : "fixed";
  const safeDiscountMode: DiscountMode =
    input.discountMode === "cascade" ? "cascade" : "simple";
  const safeDiscountStepsBp = normalizeDiscountStepsBp(input.discountStepsBp);
  const safeGlobalCoefficient = clampGlobalCoefficient(input.globalCoefficient);

  const lines: EstimateItemRecord[] = [];
  for (let i = 0; i < items.length; i += 1) {
    if (items[i].item_type === "line") lines.push(items[i]);
  }
  const lineCount = lines.length;

  // Fused pass: compute each line's cost parts ONCE (no object spreads or redundant recomputation).
  const costParts: ComputedLineCost[] = new Array(lineCount);
  let costSubtotalCents = 0;
  let lineIsCapped = false;

  for (let i = 0; i < lineCount; i += 1) {
    const item = lines[i];
    const rates = resolveItemLaborRates(
      item,
      laborRateById,
      laborRateAtelierById,
      laborRateChantierById
    );
    const cost = computeLineCostParts(
      item,
      isLaborSplitEnabled,
      rates.legacy,
      rates.atelier,
      rates.chantier
    );
    costParts[i] = cost;
    costSubtotalCents += cost.costLineCents;
    if (cost.isCapped) lineIsCapped = true;
  }

  const appliedMarginMultiplier =
    safeMarginMode === "tiered"
      ? clampMarginMultiplier(
          resolveMarginMultiplier(costSubtotalCents, input.marginTiers)
        )
      : safeMargin;
  const parsedMargin = parseDecimalFactor(appliedMarginMultiplier);

  const grossSale: number[] = new Array(lineCount);
  const splits: EstimateLineSaleSplit[] = new Array(lineCount);
  let saleSubtotalBeforeCoefficientCents = 0;
  let lineTaxTotalCents = 0;

  for (let i = 0; i < lineCount; i += 1) {
    const cost = costParts[i];
    const sale = roundCentsByParsedFactor(cost.costLineCents, parsedMargin);
    if (sale.isCapped) lineIsCapped = true;
    const taxLineCents = computeTaxCents(sale.cents, safeTaxRate);
    grossSale[i] = sale.cents;
    saleSubtotalBeforeCoefficientCents += sale.cents;
    lineTaxTotalCents += taxLineCents;
    splits[i] = buildLineSaleSplitFromCost(
      cost,
      sale.cents,
      taxLineCents,
      appliedMarginMultiplier
    );
  }

  const saleSubtotalBeforeCapCents = roundActiveCoefficientProduct(
    saleSubtotalBeforeCoefficientCents,
    safeGlobalCoefficient
  );
  const isCapped = lineIsCapped || exceedsMaxCents(saleSubtotalBeforeCapCents);
  const saleSubtotalCents = clampNonNegative(capCents(saleSubtotalBeforeCapCents));

  let safeDiscount = 0;
  let discountStepTotals: DiscountStepTotal[] = [];

  if (safeDiscountMode === "cascade") {
    const cascadeDiscount = computeCascadeDiscountCents(
      saleSubtotalCents,
      safeDiscountStepsBp
    );
    safeDiscount = cascadeDiscount.discountCents;
    discountStepTotals = cascadeDiscount.steps;
  } else if (safeDiscountStepsBp.length > 0) {
    const simpleDiscount = computeCascadeDiscountCents(saleSubtotalCents, [
      safeDiscountStepsBp[0],
    ]);
    safeDiscount = simpleDiscount.discountCents;
    discountStepTotals = simpleDiscount.steps;
  } else {
    safeDiscount = Math.min(
      Math.max(toSafeNumber(input.discountCents, 0), 0),
      saleSubtotalCents
    );
    if (safeDiscount > 0) {
      const subtotalAfterCents = saleSubtotalCents - safeDiscount;
      discountStepTotals = [
        {
          stepNumber: 1,
          stepBp: null,
          subtotalBeforeCents: saleSubtotalCents,
          discountCents: safeDiscount,
          subtotalAfterCents,
          cumulativeDiscountCents: safeDiscount,
        },
      ];
    }
  }

  const saleTotalCents = Math.max(saleSubtotalCents - safeDiscount, 0);
  const taxBeforeDiscountCents =
    safeGlobalCoefficient === 1
      ? lineTaxTotalCents
      : computeTaxCents(saleSubtotalCents, safeTaxRate);
  const discountTaxCents = computeTaxCents(safeDiscount, safeTaxRate);
  const footerTaxCents = Math.max(taxBeforeDiscountCents - discountTaxCents, 0);
  const footerTtcCents = saleTotalCents + footerTaxCents;
  const roundedCandidate = isVatReverseCharge
    ? footerTtcCents
    : applyRounding(footerTtcCents, input.roundingMode, input.roundingStepCents);
  const footerRoundedTtcCents = Math.max(roundedCandidate, saleTotalCents);
  const footer: EstimateTotals = {
    costSubtotalCents,
    saleSubtotalBeforeCoefficientCents,
    saleSubtotalCents,
    discountCents: safeDiscount,
    appliedMarginMultiplier,
    globalCoefficient: safeGlobalCoefficient,
    discountMode: safeDiscountMode,
    discountStepTotals,
    saleTotalCents,
    taxCents: footerTaxCents,
    ttcCents: footerTtcCents,
    roundedTtcCents: footerRoundedTtcCents,
    roundingAdjustmentCents: footerRoundedTtcCents - footerTtcCents,
    adjustedTaxCents: footerRoundedTtcCents - saleTotalCents,
    isCapped,
  };

  const lineById = new Map<string, EstimateLineBreakdown>();
  let sumAllocatedHtCents = 0;

  if (calcEngineVersion === 2) {
    // Allocation descendante : coefficient puis remise redescendus par ligne
    // au plus grand reste, puis FO/MO rebasés sur le net.
    const coefficientShare =
      footer.saleSubtotalCents === saleSubtotalBeforeCoefficientCents
        ? grossSale
        : allocateProRata(footer.saleSubtotalCents, grossSale);
    const hasDiscount = footer.discountCents > 0;
    const discountShare = hasDiscount
      ? allocateProRata(footer.discountCents, coefficientShare)
      : null;

    let taxCents = 0;
    for (let i = 0; i < lineCount; i += 1) {
      const item = lines[i];
      const coeffShare = coefficientShare[i];
      const discShare = discountShare ? discountShare[i] : 0;
      const saleNetHtCents = coeffShare - discShare;
      sumAllocatedHtCents += saleNetHtCents;

      const split = splits[i];
      const [foNetCents, moNetCents] = allocateProRataPair(
        saleNetHtCents,
        split.foSaleLineCents,
        split.moSaleLineCents
      );
      const [moAtelierNetCents, moChantierNetCents] = allocateProRataPair(
        moNetCents,
        split.moAtelierSaleLineCents,
        split.moChantierSaleLineCents
      );
      const lineTax = computeTaxCents(
        saleNetHtCents,
        isVatReverseCharge ? 0 : (item.tax_rate_bp ?? taxRateBp)
      );
      taxCents += lineTax;

      const quantity = costParts[i].quantity;
      lineById.set(item.id, {
        costLineCents: costParts[i].costLineCents,
        saleGrossCents: grossSale[i],
        coefficientShareCents: coeffShare,
        discountShareCents: discShare,
        saleNetHtCents,
        foNetCents,
        moNetCents,
        moAtelierNetCents,
        moChantierNetCents,
        puNetHtCents: quantity > 0 ? bankersRound(saleNetHtCents / quantity) : 0,
        taxCents: lineTax,
      });
    }

    const { sectionById, rootLineIds } = aggregateEstimateV2Sections(
      items,
      lineById
    );
    // TVA par ligne sur le net : supprime la double branche coefficient===1.
    const ttcCents = footer.saleTotalCents + taxCents;
    const roundedTtcCents = isVatReverseCharge
      ? ttcCents
      : Math.max(
          applyRounding(ttcCents, input.roundingMode, input.roundingStepCents),
          footer.saleTotalCents
        );
    const totals: EstimateTotals = {
      ...footer,
      taxCents,
      ttcCents,
      roundedTtcCents,
      roundingAdjustmentCents: roundedTtcCents - ttcCents,
      adjustedTaxCents: roundedTtcCents - footer.saleTotalCents,
    };

    return {
      totals,
      lineById,
      sectionById,
      rootLineIds,
      invariants: {
        sumAllocatedHtCents,
        matchesFooter: sumAllocatedHtCents === totals.saleTotalCents,
      },
    };
  }

  // Version 1 : chemin historique, aucune allocation (net = brut).
  const safeTaxRateV1 = Math.max(toSafeNumber(taxRateBp, 0), 0);
  const needsV1TaxAdjust = safeTaxRateV1 !== safeTaxRate;
  const lineSplitById = new Map<string, EstimateLineSaleSplit>();

  for (let i = 0; i < lineCount; i += 1) {
    const item = lines[i];
    const split = splits[i];
    const saleGross = grossSale[i];
    const quantity = costParts[i].quantity;
    sumAllocatedHtCents += saleGross;

    lineById.set(item.id, {
      costLineCents: costParts[i].costLineCents,
      saleGrossCents: saleGross,
      coefficientShareCents: saleGross,
      discountShareCents: 0,
      saleNetHtCents: saleGross,
      foNetCents: split.foSaleLineCents,
      moNetCents: split.moSaleLineCents,
      moAtelierNetCents: split.moAtelierSaleLineCents,
      moChantierNetCents: split.moChantierSaleLineCents,
      puNetHtCents: quantity > 0 ? bankersRound(saleGross / quantity) : 0,
      taxCents: split.taxLineCents,
    });

    lineSplitById.set(
      item.id,
      needsV1TaxAdjust
        ? {
            ...split,
            taxLineCents: computeTaxCents(split.saleLineCents, safeTaxRateV1),
          }
        : split
    );
  }

  const sectionById = aggregateV1SectionsFromSplits({
    items,
    lineSplitById,
    estimateSaleSubtotalCents: saleSubtotalBeforeCoefficientCents,
    safeDiscount: Math.max(toSafeNumber(footer.discountCents, 0), 0),
    safeTaxRate: safeTaxRateV1,
  });

  const sectionSet = new Set<string>();
  for (let i = 0; i < items.length; i += 1) {
    if (items[i].item_type === "section") sectionSet.add(items[i].id);
  }
  const rootLineIds: string[] = [];
  for (let i = 0; i < lineCount; i += 1) {
    const item = lines[i];
    if (!item.parent_id || !sectionSet.has(item.parent_id)) {
      rootLineIds.push(item.id);
    }
  }

  return {
    totals: footer,
    lineById,
    sectionById,
    rootLineIds,
    invariants: {
      sumAllocatedHtCents,
      matchesFooter: false,
    },
  };
}

/**
 * Resolve the requested fixed amount, or the historical percentage/cascade.
 * A fixed request survives a temporary cap; the totals apply that cap separately.
 */
export function computeInitialDiscountCents(
  version: EstimateVersionForCalc,
  items: EstimateItemRecord[],
  laborRateById: Map<string, number>,
  /**
   * Contexte tenant (EST-031). OBLIGATOIREMENT la meme valeur que celle passee
   * a `computeEstimateTotals` par l'appelant.
   *
   * Ce parametre valait `false` en dur : l'assiette de la remise etait donc
   * calculee split OFF, puis le montant obtenu etait soustrait d'un sous-total
   * calcule split ON — et le total faux etait PERSISTE. Sur une ligne dont la
   * MO est entierement ventilee, l'assiette tombait meme a 0, le garde
   * `if (!saleSubtotal) return 0` s'activait et la remise disparaissait
   * entierement.
   */
  isLaborSplitEnabled: boolean,
  laborRateAtelierById?: Map<string, number>,
  laborRateChantierById?: Map<string, number>,
  calculation?: {
    calcEngineVersion: CalcEngineVersion;
    marginTiers: MarginTier[];
  }
): number {
  if (version.discount_amount_cents != null) {
    return version.discount_amount_cents;
  }
  const safeMode: DiscountMode =
    version.discount_mode === "cascade" ? "cascade" : "simple";
  const safeSteps = normalizeDiscountStepsBp(version.discount_steps);
  if (safeMode === "cascade" && safeSteps.length === 0) {
    return 0;
  }
  if (safeMode !== "cascade" && safeSteps.length === 0 && version.discount_bp === 0) {
    return 0;
  }

  const fixedMargin = clampMarginMultiplier(version.margin_multiplier);
  const parsedFixedMargin = parseDecimalFactor(fixedMargin);
  const needsTieredV2 =
    calculation?.calcEngineVersion === 2 && version.margin_mode === "tiered";

  let saleSubtotal = 0;
  let costSubtotalCents = 0;
  const lineCosts: number[] | null = needsTieredV2 ? [] : null;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item.item_type !== "line") continue;
    const rates = resolveItemLaborRates(
      item,
      laborRateById,
      laborRateAtelierById,
      laborRateChantierById
    );
    const cost = computeLineCostParts(
      item,
      isLaborSplitEnabled,
      rates.legacy,
      rates.atelier,
      rates.chantier
    );
    if (lineCosts) {
      lineCosts.push(cost.costLineCents);
      costSubtotalCents += cost.costLineCents;
    }
    saleSubtotal += roundCentsByParsedFactor(cost.costLineCents, parsedFixedMargin).cents;
  }

  if (!saleSubtotal) return 0;

  let effectiveSaleSubtotal = saleSubtotal;
  if (needsTieredV2 && lineCosts && calculation) {
    const tieredMargin = clampMarginMultiplier(
      resolveMarginMultiplier(costSubtotalCents, calculation.marginTiers)
    );
    if (tieredMargin !== fixedMargin) {
      const parsedTieredMargin = parseDecimalFactor(tieredMargin);
      let tieredSaleSubtotal = 0;
      for (let i = 0; i < lineCosts.length; i += 1) {
        tieredSaleSubtotal += roundCentsByParsedFactor(
          lineCosts[i],
          parsedTieredMargin
        ).cents;
      }
      effectiveSaleSubtotal = tieredSaleSubtotal;
    }
  }

  const saleSubtotalAfterCoefficientCents = clampNonNegative(
    capCents(
      roundActiveCoefficientProduct(
        effectiveSaleSubtotal,
        clampGlobalCoefficient(version.global_coefficient)
      )
    )
  );

  if (safeMode === "cascade") {
    return computeCascadeDiscountCents(
      saleSubtotalAfterCoefficientCents,
      safeSteps
    ).discountCents;
  }
  if (safeSteps.length > 0) {
    return computeCascadeDiscountCents(saleSubtotalAfterCoefficientCents, [
      safeSteps[0],
    ]).discountCents;
  }
  return Math.round(
    (saleSubtotalAfterCoefficientCents * version.discount_bp) / 10000
  );
}

/**
 * Compute the discount in cents from stored line totals (for non-draft versions).
 */
export function computeStoredDiscountCents(
  version: EstimateVersionForCalc,
  items: EstimateItemRecord[]
): number {
  const saleSubtotal = items.reduce((sum, item) => {
    if (item.item_type !== "line") return sum;
    return sum + (item.line_total_ht_cents ?? 0);
  }, 0);

  if (!saleSubtotal) return 0;
  const saleSubtotalAfterCoefficientCents = clampNonNegative(
    capCents(
      bankersRound(
        saleSubtotal * clampGlobalCoefficient(version.global_coefficient)
      )
    )
  );
  if (version.discount_amount_cents != null) {
    return Math.min(version.discount_amount_cents, saleSubtotalAfterCoefficientCents);
  }
  const safeMode: DiscountMode =
    version.discount_mode === "cascade" ? "cascade" : "simple";
  const safeSteps = normalizeDiscountStepsBp(version.discount_steps);

  if (safeMode === "cascade") {
    return computeCascadeDiscountCents(
      saleSubtotalAfterCoefficientCents,
      safeSteps
    ).discountCents;
  }
  if (safeSteps.length > 0) {
    return computeCascadeDiscountCents(saleSubtotalAfterCoefficientCents, [
      safeSteps[0],
    ]).discountCents;
  }

  if (Number.isFinite(version.total_ht_cents ?? NaN)) {
    return Math.max(
      saleSubtotalAfterCoefficientCents - (version.total_ht_cents ?? 0),
      0
    );
  }

  return Math.round(
    (saleSubtotalAfterCoefficientCents * version.discount_bp) / 10000
  );
}

/**
 * Recalculate all draft lines with the current version settings.
 * Ensures values stored in items match the version margin / tax rate.
 */
export function normalizeDraftItems<
  T extends EstimateItemRecord
>({
  items,
  version,
  rateById,
  rateAtelierById,
  rateChantierById,
  isLaborSplitEnabled,
  calcEngineVersion = 1,
}: {
  items: T[];
  version: EstimateVersionForCalc;
  rateById: Map<string, number>;
  /**
   * Taux horaires atelier / chantier (EST-031). Optionnels : a defaut, on
   * retombe sur `rateById`, ce qui reste juste tant que les trois roles sont
   * alimentes par la meme colonne `hourly_rate_cents`.
   *
   * Sans eux, une ligne dont la MO est entierement ventilee en
   * atelier/chantier etait valorisee a 0 EUR — puis PERSISTEE a 0 EUR, la
   * renormalisation ecrivant `line_total_ht_cents`.
   */
  rateAtelierById?: Map<string, number>;
  rateChantierById?: Map<string, number>;
  isLaborSplitEnabled: boolean;
  /** Version stockee : v1 impose le taux global, v2 preserve le taux de ligne. */
  calcEngineVersion?: CalcEngineVersion;
}): T[] {
  return items.map((item) => {
    if (item.item_type !== "line") return item;
    const kFo = item.k_fo ?? 1;
    const hMo = item.h_mo ?? 0;
    const hMoMajoration = item.h_mo_majoration ?? 1;
    const kMo = item.k_mo ?? 1;
    const hourlyRate = item.labor_role_id
      ? rateById.get(item.labor_role_id) ?? 0
      : 0;
    // Meme cascade que `withRates` dans computeEstimateBreakdown :
    // taux dedie -> taux par defaut -> 0.
    const hourlyRateAtelier = item.labor_role_atelier_id
      ? (rateAtelierById?.get(item.labor_role_atelier_id) ??
          rateById.get(item.labor_role_atelier_id) ??
          0)
      : 0;
    const hourlyRateChantier = item.labor_role_chantier_id
      ? (rateChantierById?.get(item.labor_role_chantier_id) ??
          rateById.get(item.labor_role_chantier_id) ??
          0)
      : 0;
    const taxRate =
      calcEngineVersion === 2
        ? (item.tax_rate_bp ?? version.tax_rate_bp ?? 0)
        : (version.tax_rate_bp ?? item.tax_rate_bp ?? 0);
    const lineValues = computeEstimateLineValues(
      {
        ...item,
        k_fo: kFo,
        h_mo: hMo,
        h_mo_majoration: hMoMajoration,
        k_mo: kMo,
        tax_rate_bp: taxRate,
        labor_role_hourly_rate_cents: hourlyRate,
        labor_role_atelier_hourly_rate_cents: hourlyRateAtelier,
        labor_role_chantier_hourly_rate_cents: hourlyRateChantier,
      },
      {
        marginMultiplier: version.margin_multiplier,
        taxRateBp: taxRate,
        isLaborSplitEnabled,
      }
    );
    return {
      ...item,
      tax_rate_bp:
        calcEngineVersion === 2 ? item.tax_rate_bp : taxRate,
      k_fo: kFo,
      h_mo: hMo,
      h_mo_majoration: hMoMajoration,
      k_mo: kMo,
      pu_ht_cents: lineValues.puHtCents,
      line_total_ht_cents: lineValues.saleLineCents,
      line_tax_cents: lineValues.taxLineCents,
      line_total_ttc_cents: lineValues.ttcLineCents,
    };
  });
}

/**
 * Build totals for a read-only (non-draft) version using stored values.
 */
export function computeReadOnlyTotals({
  items,
  version,
  discountCents,
  laborRateById,
  isLaborSplitEnabled,
  marginTiers,
  roundingMode,
  roundingStepCents,
  calcEngineVersion,
  preserveStoredSnapshot = false,
  vatReverseCharge,
  laborRateAtelierById = laborRateById,
  laborRateChantierById = laborRateById,
}: {
  items: EstimateItemRecord[];
  version: EstimateVersionForCalc;
  discountCents: number;
  laborRateById: Map<string, number>;
  isLaborSplitEnabled: boolean;
  /**
   * Grandeurs de VERSION requises par le moteur unifie. Elles sont IGNOREES par
   * le corps v1 ci-dessous (qui derive le pied des colonnes stockees) : les
   * exiger malgre tout evite qu'un appelant se retrouve avec un chiffre faux
   * au moment de la bascule, sans que rien ne l'ait signale.
   */
  marginTiers: MarginTier[];
  roundingMode: RoundingMode;
  roundingStepCents: number;
  calcEngineVersion: CalcEngineVersion;
  /** Hors brouillon, les montants contractuels figes sont l'unique source. */
  preserveStoredSnapshot?: boolean;
  /** Regime fiscal explicite du devis envoye. Ignore par le chemin v1 stocke. */
  vatReverseCharge?: boolean;
  laborRateAtelierById?: Map<string, number>;
  laborRateChantierById?: Map<string, number>;
}): EstimateTotals {
  if (calcEngineVersion === 2 && preserveStoredSnapshot) {
    return buildStoredEstimateBreakdown({ items, version }).totals;
  }

  // EST-E26 (T6, etape 9, dernier wrapper) : en version 2, le pied DERIVE du
  // moteur unifie et cesse donc de renvoyer les colonnes figees
  // (`total_ht_cents` / `total_tax_cents` / `total_ttc_cents`). En version 1,
  // corps historique strictement inchange ci-dessous.
  if (calcEngineVersion === 2) {
    return computeEstimateBreakdown({
      items,
      marginMultiplier: version.margin_multiplier,
      marginMode: version.margin_mode ?? "fixed",
      marginTiers,
      globalCoefficient: clampGlobalCoefficient(version.global_coefficient),
      discountMode: version.discount_mode === "cascade" ? "cascade" : "simple",
      discountCents,
      discountStepsBp: normalizeDiscountStepsBp(version.discount_steps),
      taxRateBp: version.tax_rate_bp,
      roundingMode,
      roundingStepCents,
      isLaborSplitEnabled,
      laborRateById,
      laborRateAtelierById,
      laborRateChantierById,
      calcEngineVersion,
      vatReverseCharge,
    }).totals;
  }

  const costSubtotalCents = items.reduce((sum, item) => {
    if (item.item_type !== "line") return sum;
    const hourlyRate = item.labor_role_id
      ? laborRateById.get(item.labor_role_id) ?? 0
      : 0;
    const lineValues = computeEstimateLineValues(
      {
        ...item,
        labor_role_hourly_rate_cents: hourlyRate,
      },
      {
        marginMultiplier: 1,
        taxRateBp: 0,
        isLaborSplitEnabled,
      }
    );
    return sum + lineValues.costLineCents;
  }, 0);

  const saleSubtotalCents = items.reduce((sum, item) => {
    if (item.item_type !== "line") return sum;
    return sum + (item.line_total_ht_cents ?? 0);
  }, 0);

  const safeGlobalCoefficient = clampGlobalCoefficient(version.global_coefficient);
  const saleSubtotalAfterCoefficientCents = clampNonNegative(
    capCents(bankersRound(saleSubtotalCents * safeGlobalCoefficient))
  );
  if (version.discount_amount_cents != null) {
    discountCents = Math.min(version.discount_amount_cents, saleSubtotalAfterCoefficientCents);
  }
  const safeDiscountMode: DiscountMode =
    version.discount_mode === "cascade" ? "cascade" : "simple";
  const safeDiscountSteps = normalizeDiscountStepsBp(version.discount_steps);
  let discountStepTotals: DiscountStepTotal[] = [];

  if (safeDiscountMode === "cascade") {
    discountStepTotals = computeCascadeDiscountCents(
      saleSubtotalAfterCoefficientCents,
      safeDiscountSteps
    ).steps;
  } else if (safeDiscountSteps.length > 0) {
    discountStepTotals = computeCascadeDiscountCents(
      saleSubtotalAfterCoefficientCents,
      [safeDiscountSteps[0]]
    ).steps;
  } else if (discountCents > 0) {
    const safeDiscount = Math.min(discountCents, saleSubtotalAfterCoefficientCents);
    discountStepTotals = [
      {
        stepNumber: 1,
        stepBp: null,
        subtotalBeforeCents: saleSubtotalAfterCoefficientCents,
        discountCents: safeDiscount,
        subtotalAfterCents: Math.max(
          saleSubtotalAfterCoefficientCents - safeDiscount,
          0
        ),
        cumulativeDiscountCents: safeDiscount,
      },
    ];
  }

  const saleTotalFallback = Math.max(
    saleSubtotalAfterCoefficientCents - discountCents,
    0
  );
  const saleTotalCents = Number.isFinite(version.total_ht_cents ?? NaN)
    ? (version.total_ht_cents ?? saleTotalFallback)
    : saleTotalFallback;

  const taxStored = Number.isFinite(version.total_tax_cents ?? NaN)
    ? (version.total_tax_cents ?? 0)
    : null;

  const roundedTtcFallback = saleTotalCents + (taxStored ?? 0);
  const roundedTtcCents = Number.isFinite(version.total_ttc_cents ?? NaN)
    ? (version.total_ttc_cents ?? roundedTtcFallback)
    : roundedTtcFallback;

  const adjustedTaxCents = roundedTtcCents - saleTotalCents;
  const taxCents = taxStored ?? Math.max(adjustedTaxCents, 0);

  const ttcCents = saleTotalCents + taxCents;
  const roundingAdjustmentCents = roundedTtcCents - ttcCents;

  return {
    costSubtotalCents,
    saleSubtotalBeforeCoefficientCents: saleSubtotalCents,
    saleSubtotalCents: saleSubtotalAfterCoefficientCents,
    discountCents,
    appliedMarginMultiplier: clampMarginMultiplier(version.margin_multiplier),
    globalCoefficient: safeGlobalCoefficient,
    discountMode: safeDiscountMode,
    discountStepTotals,
    saleTotalCents,
    taxCents,
    ttcCents,
    roundedTtcCents,
    roundingAdjustmentCents,
    adjustedTaxCents,
  };
}
