/**
 * Lot 2, sous-lot 2.4 - calcul complet d'un devis v3 (conception §4).
 *
 * Module pur, inerte en 2.4 : aucun écran ni écrivain ne l'appelle. Ordre : lecture stricte de
 * l'entrée, lignes brutes, G, remise R, arrondi A, N = G − R − A, réductions et nets de ligne par
 * répartition exacte, TVA par taux, pied. Les invariants du §4 sont revérifiés avant de rendre
 * le résultat (une violation est un défaut du moteur, jamais un résultat).
 */
import { allocateExactPair, allocateExactTrusted } from "@/lib/estimates/engine-v3/allocate";
import {
  type DecimalReadMode,
  divideHalfUp,
  formatScaled,
  INT32_MAX,
  pow10,
  roundHalfUpToScale,
  toCents,
  ZERO,
} from "@/lib/estimates/engine-v3/decimal";
import { computeCommercialRounding, computeDiscountApplied } from "@/lib/estimates/engine-v3/discount";
import { amountOverflow } from "@/lib/estimates/engine-v3/errors";
import {
  normalizeEstimateV3Input,
  normalizeV3LineBag,
  normalizeV3Params,
  type NormalizedV3Line,
  type NormalizedV3Params,
} from "@/lib/estimates/engine-v3/input";
import { computeV3LineGross, type V3LineGross } from "@/lib/estimates/engine-v3/line";
import { computeTaxByRateFromArrays } from "@/lib/estimates/engine-v3/tax";
import type {
  EstimateV3Breakdown,
  EstimateV3CanonicalTotals,
  EstimateV3DiscountSummary,
  EstimateV3Input,
  EstimateV3ItemInput,
  EstimateV3LineResult,
  EstimateV3ResolvedParams,
  EstimateV3TaxBreakdownRow,
  EstimateV3Warning,
} from "@/lib/estimates/engine-v3/types";

const COEFFICIENT_SCALE = 6;
const SALE_COEFFICIENT_SCALE = 4;
const COEFFICIENT_POW10 = pow10(COEFFICIENT_SCALE);
const ONE_REALIZED_COEFFICIENT = formatScaled(COEFFICIENT_POW10, COEFFICIENT_SCALE);
const LOWER_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** N / Σ D à 6 décimales, demi supérieur ; « 1.000000 » si N = Σ D = 0 ; nul si seul Σ D = 0. */
function realizedSaleCoefficient(net: bigint, cost: bigint): string | null {
  if (cost === ZERO) return net === ZERO ? ONE_REALIZED_COEFFICIENT : null;
  return formatScaled(divideHalfUp(net * COEFFICIENT_POW10, cost), COEFFICIENT_SCALE);
}

function resolvedParams(params: NormalizedV3Params): EstimateV3ResolvedParams {
  const coefficient = (value: NormalizedV3Params["saleCoefficientFo"]) =>
    formatScaled(roundHalfUpToScale(value, SALE_COEFFICIENT_SCALE), SALE_COEFFICIENT_SCALE);
  return {
    sale_coefficient_fo: coefficient(params.saleCoefficientFo),
    sale_coefficient_mo: coefficient(params.saleCoefficientMo),
    discount_amount_cents: params.discountAmountCents === null ? null : Number(params.discountAmountCents),
    discount_bp: Number(params.discountBp),
    rounding_mode: params.roundingMode,
    rounding_step_cents: Number(params.roundingStepCents),
    reverse_charge: params.reverseCharge,
    labor_split_enabled: params.laborSplitEnabled,
  };
}

function assertEngineInvariant(condition: boolean, label: string) {
  if (!condition) throw new Error(`ESTIMATE_V3_ENGINE_INVARIANT_BROKEN: ${label}`);
}

function finalizeV3Breakdown(
  params: NormalizedV3Params,
  lines: readonly NormalizedV3Line[],
  gross: readonly V3LineGross[]
): EstimateV3Breakdown {
  const lineCount = lines.length;
  const lineKeys = new Array<string>(lineCount);
  const grossWeights = new Array<bigint>(lineCount);
  const pricedFlags = new Array<boolean>(lineCount);
  const taxRates = new Array<bigint>(lineCount);
  let grossTotal = ZERO;
  let costTotal = ZERO;

  for (let i = 0; i < lineCount; i += 1) {
    const line = lines[i];
    const computed = gross[i];
    lineKeys[i] = line.id;
    grossWeights[i] = computed.gross;
    pricedFlags[i] = computed.priced;
    taxRates[i] = line.taxRateBp;
    grossTotal += computed.gross;
    costTotal += computed.cost;
  }

  toCents(grossTotal, "gross_ht_cents");
  toCents(costTotal, "cost_subtotal_cents");
  const discountApplied = computeDiscountApplied(grossTotal, params.discount);
  const commercialRounding = computeCommercialRounding(
    grossTotal - discountApplied,
    params.roundingMode,
    params.roundingStepCents
  );
  const totalReduction = discountApplied + commercialRounding;
  const netTotal = grossTotal - totalReduction;

  const hasReduction = totalReduction > ZERO;
  const reductions = hasReduction
    ? allocateExactTrusted(totalReduction, lineKeys, grossWeights)
    : null;
  const nets = hasReduction ? new Array<bigint>(lineCount) : grossWeights;
  if (hasReduction && reductions) {
    for (let i = 0; i < lineCount; i += 1) {
      nets[i] = grossWeights[i] - reductions[i];
    }
  }

  const { groups, lineTax } = computeTaxByRateFromArrays(
    lineKeys,
    pricedFlags,
    taxRates,
    nets,
    params.reverseCharge
  );
  let taxTotal = ZERO;
  for (let i = 0; i < groups.length; i += 1) {
    taxTotal += groups[i].tax;
  }
  const ttcTotal = netTotal + taxTotal;
  toCents(ttcTotal, "total_ttc_cents");

  const warnings: EstimateV3Warning[] = [];
  const resultLines = new Array<EstimateV3LineResult>(lineCount);
  let sumNets = ZERO;
  let sumLineTax = ZERO;
  let boundsOk = true;
  let foMoOk = true;
  let laborSplitOk = true;

  for (let i = 0; i < lineCount; i += 1) {
    const line = lines[i];
    const computed = gross[i];
    if (!computed.priced) {
      warnings.push({ code: "ESTIMATE_V3_LINE_NOT_PRICED", line_id: line.id, pricing_status: line.pricingStatus });
    } else if (computed.laborRateMissing) {
      warnings.push({ code: "ESTIMATE_V3_LABOR_RATE_MISSING", line_id: line.id });
    }

    const reduction = reductions ? reductions[i] : ZERO;
    const net = nets[i];
    const tax = lineTax[i];
    let fo: bigint;
    let mo: bigint;
    let atelier: bigint;
    let chantier: bigint;

    if (reduction === ZERO) {
      fo = computed.grossFo;
      mo = computed.grossMo;
      atelier = computed.grossMoAtelier;
      chantier = computed.grossMoChantier;
    } else {
      [fo, mo] = allocateExactPair(net, computed.grossFo, computed.grossMo);
      if (computed.laborSplit) {
        [atelier, chantier] = allocateExactPair(mo, computed.grossMoAtelier, computed.grossMoChantier);
      } else {
        // Sans ventilation, le brut chantier porte toute la MO : le net chantier aussi (I-01).
        atelier = ZERO;
        chantier = mo;
      }
    }

    sumNets += net;
    sumLineTax += tax;
    if (net < ZERO || net > computed.gross) boundsOk = false;
    if (fo + mo !== net) foMoOk = false;
    if (
      atelier + chantier !== mo ||
      computed.grossMoAtelier + computed.grossMoChantier !== computed.grossMo
    ) {
      laborSplitOk = false;
    }

    const lineTtc = net + tax;
    if (lineTtc > INT32_MAX) {
      throw amountOverflow(`items[${line.itemIndex}].line_total_ttc_cents`);
    }

    resultLines[i] = {
      id: line.id,
      pu_ht_cents: computed.pu === null ? null : Number(computed.pu),
      gross_ht_cents: Number(computed.gross),
      gross_fo_ht_cents: Number(computed.grossFo),
      gross_mo_ht_cents: Number(computed.grossMo),
      gross_mo_atelier_ht_cents: Number(computed.grossMoAtelier),
      gross_mo_chantier_ht_cents: Number(computed.grossMoChantier),
      cost_ht_cents: Number(computed.cost),
      reduction_cents: Number(reduction),
      line_total_ht_cents: Number(net),
      snapshot_fo_ht_cents: Number(fo),
      snapshot_mo_ht_cents: Number(mo),
      snapshot_mo_atelier_ht_cents: Number(atelier),
      snapshot_mo_chantier_ht_cents: Number(chantier),
      line_tax_cents: Number(tax),
      line_total_ttc_cents: Number(lineTtc),
      h_mo: computed.hoursMo,
      h_mo_atelier: computed.hoursMoAtelier,
      h_mo_chantier: computed.hoursMoChantier,
      pricing_status: line.pricingStatus,
      tax_rate_bp: Number(line.taxRateBp),
      labor_split: computed.laborSplit,
    };
  }

  const taxBreakdownRows = new Array<EstimateV3TaxBreakdownRow>(groups.length);
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    taxBreakdownRows[i] = {
      rate_bp: Number(group.rateBp),
      base_cents: Number(group.base),
      tax_cents: Number(group.tax),
    };
  }

  const totals: EstimateV3CanonicalTotals = {
    gross_ht_cents: Number(grossTotal),
    discount_applied_cents: Number(discountApplied),
    commercial_rounding_cents: Number(commercialRounding),
    total_ht_cents: Number(netTotal),
    total_tax_cents: toCents(taxTotal, "total_tax_cents"),
    total_ttc_cents: Number(ttcTotal),
    rounding_adjustment_cents: 0,
    cost_subtotal_cents: Number(costTotal),
    realized_sale_coefficient: realizedSaleCoefficient(netTotal, costTotal),
    tax_breakdown: taxBreakdownRows,
  };

  // Invariants du §4 (défaut du moteur s'ils cassent : jamais rendus comme un résultat).
  assertEngineInvariant(sumNets === netTotal, "Σ nets = HT");
  assertEngineInvariant(boundsOk, "0 <= net <= brut");
  assertEngineInvariant(sumLineTax === taxTotal, "Σ TVA de ligne = Σ T_r");
  assertEngineInvariant(netTotal >= ZERO && netTotal <= INT32_MAX, "HT dans l'entier PostgreSQL");
  assertEngineInvariant(foMoOk, "FO net + MO net = net");
  assertEngineInvariant(laborSplitOk, "atelier + chantier = MO");
  assertEngineInvariant(commercialRounding < params.roundingStepCents, "A < pas");

  const discount: EstimateV3DiscountSummary = {
    kind: params.discount.kind,
    requested_cents: params.discount.kind === "amount" ? Number(params.discount.requestedCents) : null,
    rate_bp: params.discount.kind === "rate" ? Number(params.discount.rateBp) : null,
    base_cents: Number(grossTotal),
    applied_cents: Number(discountApplied),
  };

  return {
    engine: 3,
    params: resolvedParams(params),
    lines: resultLines,
    totals,
    discount,
    commercial_rounding: {
      mode: params.roundingMode,
      step_cents: Number(params.roundingStepCents),
      applied_cents: Number(commercialRounding),
    },
    warnings,
  };
}

/** Calcul v3 d'une entrée typée (façade, éditeur). */
export function computeEstimateV3Breakdown(input: EstimateV3Input): EstimateV3Breakdown {
  return computeEstimateV3BreakdownFromUnknown(input);
}

/**
 * Même calcul sur une entrée non typée : tout écart de forme est refusé. `canonical` applique le
 * contrat JSON du jumeau SQL (nombres JSON seulement, adaptateur `computeEstimateV3Canonical`).
 */
export function computeEstimateV3BreakdownFromUnknown(
  rawInput: unknown,
  mode: DecimalReadMode = "editor"
): EstimateV3Breakdown {
  const { params, lines } = normalizeEstimateV3Input(rawInput, mode);
  const lineCount = lines.length;
  const gross = new Array<V3LineGross>(lineCount);
  for (let i = 0; i < lineCount; i += 1) {
    gross[i] = computeV3LineGross(lines[i], params);
  }
  return finalizeV3Breakdown(params, lines, gross);
}

type CachedV3GrossLine = {
  snapshot: EstimateV3ItemInput;
  normalized: NormalizedV3Line;
  gross: V3LineGross;
};

function sameV3LineInputFields(left: EstimateV3ItemInput, right: EstimateV3ItemInput): boolean {
  return (
    left.id === right.id &&
    left.parent_id === right.parent_id &&
    Object.is(left.quantity, right.quantity) &&
    Object.is(left.unit_price_ht_cents, right.unit_price_ht_cents) &&
    Object.is(left.k_fo, right.k_fo) &&
    Object.is(left.fo_provision, right.fo_provision) &&
    Object.is(left.h_mo_per_unit, right.h_mo_per_unit) &&
    Object.is(left.h_mo_atelier_per_unit, right.h_mo_atelier_per_unit) &&
    Object.is(left.h_mo_chantier_per_unit, right.h_mo_chantier_per_unit) &&
    Object.is(left.h_mo_majoration, right.h_mo_majoration) &&
    Object.is(left.k_mo, right.k_mo) &&
    Object.is(left.k_mo_atelier, right.k_mo_atelier) &&
    Object.is(left.k_mo_chantier, right.k_mo_chantier) &&
    Object.is(left.labor_rate_cents, right.labor_rate_cents) &&
    Object.is(left.labor_rate_atelier_cents, right.labor_rate_atelier_cents) &&
    Object.is(left.labor_rate_chantier_cents, right.labor_rate_chantier_cents) &&
    left.pricing_status === right.pricing_status &&
    Object.is(left.tax_rate_bp, right.tax_rate_bp) &&
    left.unit_code === right.unit_code
  );
}

/**
 * Exécuteur incrémental pour l'aperçu éditeur v3 : mémorise `NormalizedV3Line` et `V3LineGross`
 * par ligne tant que les coefficients de vente, le flag de ventilation et les champs de la ligne
 * sont inchangés. Une édition d'une ligne ne recalcule que cette ligne + la répartition globale.
 * Sortie 100 % bit-exacte avec `computeEstimateV3Breakdown`.
 */
export function createEstimateV3IncrementalBreakdownRunner(): (input: EstimateV3Input) => EstimateV3Breakdown {
  let cachedFoUnits = ZERO;
  let cachedFoScale = -1;
  let cachedMoUnits = ZERO;
  let cachedMoScale = -1;
  let cachedLaborSplit = false;
  let lineCache = new Map<string, CachedV3GrossLine>();

  return (input: EstimateV3Input): EstimateV3Breakdown => {
    const params = normalizeV3Params(input.params, "editor");
    const paramsChanged =
      params.saleCoefficientFo.units !== cachedFoUnits ||
      params.saleCoefficientFo.scale !== cachedFoScale ||
      params.saleCoefficientMo.units !== cachedMoUnits ||
      params.saleCoefficientMo.scale !== cachedMoScale ||
      params.laborSplitEnabled !== cachedLaborSplit;

    if (paramsChanged) {
      cachedFoUnits = params.saleCoefficientFo.units;
      cachedFoScale = params.saleCoefficientFo.scale;
      cachedMoUnits = params.saleCoefficientMo.units;
      cachedMoScale = params.saleCoefficientMo.scale;
      cachedLaborSplit = params.laborSplitEnabled;
      lineCache = new Map();
    }

    const rawItems = input.items;
    const lineCount = rawItems.length;
    const seen = new Set<string>();
    const lines: NormalizedV3Line[] = [];
    const gross: V3LineGross[] = [];
    const nextCache = new Map<string, CachedV3GrossLine>();

    for (let index = 0; index < lineCount; index += 1) {
      const item = rawItems[index];
      if (!item || item.item_type !== "line" || typeof item.id !== "string") {
        // Fallback complet si des sections ou une entrée non conforme sont présentes.
        return computeEstimateV3BreakdownFromUnknown(input, "editor");
      }
      const lowerId = item.id.toLowerCase();
      if (seen.has(lowerId)) {
        return computeEstimateV3BreakdownFromUnknown(input, "editor");
      }
      seen.add(lowerId);

      const cached = lineCache.get(lowerId);
      if (cached && sameV3LineInputFields(cached.snapshot, item)) {
        const normalized =
          cached.normalized.itemIndex === index
            ? cached.normalized
            : { ...cached.normalized, itemIndex: index };
        lines.push(normalized);
        gross.push(cached.gross);
        nextCache.set(lowerId, { snapshot: cached.snapshot, normalized, gross: cached.gross });
        continue;
      }

      // Valider l'identité (UUID) via le normaliseur standard sur une ligne non mise en cache.
      if (!LOWER_UUID_PATTERN.test(lowerId)) {
        return computeEstimateV3BreakdownFromUnknown(input, "editor");
      }
      if (
        item.parent_id !== null &&
        item.parent_id !== undefined &&
        (typeof item.parent_id !== "string" || !LOWER_UUID_PATTERN.test(item.parent_id.toLowerCase()))
      ) {
        return computeEstimateV3BreakdownFromUnknown(input, "editor");
      }

      const normalized = normalizeV3LineBag(
        item as unknown as Record<string, unknown>,
        index,
        lowerId,
        "editor"
      );
      const computedGross = computeV3LineGross(normalized, params);
      lines.push(normalized);
      gross.push(computedGross);
      nextCache.set(lowerId, { snapshot: { ...item }, normalized, gross: computedGross });
    }

    lineCache = nextCache;
    return finalizeV3Breakdown(params, lines, gross);
  };
}
