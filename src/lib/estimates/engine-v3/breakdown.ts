/**
 * Lot 2, sous-lot 2.4 - calcul complet d'un devis v3 (conception §4).
 *
 * Module pur, inerte en 2.4 : aucun écran ni écrivain ne l'appelle. Ordre : lecture stricte de
 * l'entrée, lignes brutes, G, remise R, arrondi A, N = G − R − A, réductions et nets de ligne par
 * répartition exacte, TVA par taux, pied. Les invariants du §4 sont revérifiés avant de rendre
 * le résultat (une violation est un défaut du moteur, jamais un résultat).
 */
import {
  ALLOCATED_PAIR,
  allocateExactInt32,
  allocateExactPair,
  allocateExactPairNum,
  allocateExactTrusted,
} from "@/lib/estimates/engine-v3/allocate";
import {
  type DecimalReadMode,
  divideHalfUp,
  exactFloorDiv,
  formatHours3Num,
  formatScaled,
  INT32_MAX,
  INT32_MAX_NUM,
  INTEGER_BOUNDS,
  MAX_EXACT_SAFE,
  PARSED_NUM_DEC,
  parseDecimalToNum,
  pow10,
  POW10_NUM,
  roundHalfUpNum,
  roundHalfUpToScale,
  toCents,
  ZERO,
} from "@/lib/estimates/engine-v3/decimal";
import { computeCommercialRounding, computeDiscountApplied } from "@/lib/estimates/engine-v3/discount";
import { amountOverflow, ESTIMATE_AMOUNT_OVERFLOW, EstimateV3Error, invalidInput } from "@/lib/estimates/engine-v3/errors";
import {
  BASIS_POINTS_BOUNDS,
  COST_COEFFICIENT_BOUNDS,
  FO_PROVISION_BOUNDS,
  HOURS_PER_UNIT_BOUNDS,
  isBag,
  K_FO_BOUNDS,
  MAJORATION_BOUNDS,
  normalizeItemIdentity,
  normalizeLowerUuid,
  normalizeV3LineBag,
  normalizeV3Params,
  PRICING_STATUSES,
  QUANTITY_BOUNDS,
  type Bag,
  type NormalizedV3Line,
  type NormalizedV3Params,
} from "@/lib/estimates/engine-v3/input";
import { computeV3LineGross, type V3LineGross } from "@/lib/estimates/engine-v3/line";
import { computeTaxByRateFromArrays, computeTaxByRateInt32 } from "@/lib/estimates/engine-v3/tax";
import type {
  EstimateV3Breakdown,
  EstimateV3CanonicalTotals,
  EstimateV3DiscountSummary,
  EstimateV3Input,
  EstimateV3ItemInput,
  EstimateV3LineResult,
  EstimateV3PricingStatus,
  EstimateV3ResolvedParams,
  EstimateV3TaxBreakdownRow,
  EstimateV3Warning,
} from "@/lib/estimates/engine-v3/types";

const COEFFICIENT_SCALE = 6;
const SALE_COEFFICIENT_SCALE = 4;
const COEFFICIENT_POW10 = pow10(COEFFICIENT_SCALE);
const ONE_REALIZED_COEFFICIENT = formatScaled(COEFFICIENT_POW10, COEFFICIENT_SCALE);
const HOURS_LIMIT_NUM = 1_000_000_000_000;
const FLAG_LABOR_SPLIT = 1;
const FLAG_LABOR_RATE_MISSING = 2;
const FLAG_PU_IMPOSED = 4;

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
      computed_pu_ht_cents: computed.computedPu === null ? null : Number(computed.computedPu),
      pu_imposed: computed.imposed,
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

function derivedHoursNum(qU: number, qS: number, hU: number, hS: number): string | undefined {
  if (qU === 0 || hU === 0) return "0.000";
  const prod = qU * hU;
  const prodS = qS + hS;
  if (prod >= MAX_EXACT_SAFE || prodS > 15) return undefined;
  const shift = prodS - 3;
  let units: number;
  if (shift <= 0) {
    units = prod * POW10_NUM[-shift];
    if (units >= MAX_EXACT_SAFE) return undefined;
  } else {
    units = roundHalfUpNum(prod, shift);
  }
  if (units >= HOURS_LIMIT_NUM) return undefined;
  return formatHours3Num(units);
}

/**
 * Même calcul sur une entrée non typée : tout écart de forme est refusé. `canonical` applique le
 * contrat JSON du jumeau SQL (nombres JSON seulement, adaptateur `computeEstimateV3Canonical`).
 *
 * Exécute la lecture + calcul brut en une passe sur des tableaux typés `Int32Array` sans `BigInt`
 * ni objets intermédiaires sur le chemin nominal (repli `BigInt` automatique par ligne dès qu'un
 * intermédiaire approche `MAX_EXACT_SAFE`, en ventilation MO, ou en débordement), en préservant
 * strictement l'ordre des erreurs (`ESTIMATE_V3_INPUT_INVALID` avant `ESTIMATE_AMOUNT_OVERFLOW`).
 */
export function computeEstimateV3BreakdownFromUnknown(
  rawInput: unknown,
  mode: DecimalReadMode = "editor"
): EstimateV3Breakdown {
  if (!isBag(rawInput)) throw invalidInput("input", "objet { params, items } attendu");
  const params = normalizeV3Params(rawInput.params, mode);
  if (!Array.isArray(rawInput.items)) throw invalidInput("items", "tableau attendu");

  const rawItems = rawInput.items;
  const rawLen = rawItems.length;
  const cFoU = Number(params.saleCoefficientFo.units);
  const cFoS = params.saleCoefficientFo.scale;
  const cMoU = Number(params.saleCoefficientMo.units);
  const cMoS = params.saleCoefficientMo.scale;
  const laborSplitEnabled = params.laborSplitEnabled;

  const itemIdxArr = new Int32Array(rawLen);
  const taxRateArr = new Int32Array(rawLen);
  const puArr = new Int32Array(rawLen);
  const grossArr = new Int32Array(rawLen);
  const grossFoArr = new Int32Array(rawLen);
  const grossMoArr = new Int32Array(rawLen);
  const grossAtArr = new Int32Array(rawLen);
  const grossChArr = new Int32Array(rawLen);
  const costArr = new Int32Array(rawLen);
  const pricedArr = new Uint8Array(rawLen);
  const flagsArr = new Uint8Array(rawLen);
  /** PU calculé des seules lignes à PU imposé (index de ligne) ; ailleurs, PU calculé = PU. */
  const computedPuByLine = new Map<number, number>();
  const lineKeys: string[] = [];
  const statusArr: EstimateV3PricingStatus[] = [];
  const hoursMoArr: (string | null)[] = [];
  const hoursAtArr: (string | null)[] = [];
  const hoursChArr: (string | null)[] = [];

  const seen = new Set<string>();
  const lastValidParent = { raw: null as string | null };
  let firstOverflowField: string | null = null;
  let lineCount = 0;
  let grossTotal = 0;
  let costTotal = 0;
  let maxGross = 0;

  const pushBigIntFallbackLine = (itemBag: Bag, itemIndex: number, id: string) => {
    const normalized = normalizeV3LineBag(itemBag, itemIndex, id, mode);
    let computed: V3LineGross | null = null;
    try {
      computed = computeV3LineGross(normalized, params);
    } catch (error) {
      if (error instanceof EstimateV3Error && error.code === ESTIMATE_AMOUNT_OVERFLOW) {
        if (firstOverflowField === null) {
          firstOverflowField = error.field ?? `items[${itemIndex}]`;
        }
        return;
      }
      throw error;
    }
    const li = lineCount;
    lineCount += 1;
    lineKeys.push(id);
    statusArr.push(normalized.pricingStatus);
    hoursMoArr.push(computed.hoursMo);
    hoursAtArr.push(computed.hoursMoAtelier);
    hoursChArr.push(computed.hoursMoChantier);
    itemIdxArr[li] = itemIndex;
    taxRateArr[li] = Number(normalized.taxRateBp);
    pricedArr[li] = computed.priced ? 1 : 0;
    flagsArr[li] =
      (computed.laborSplit ? FLAG_LABOR_SPLIT : 0) |
      (computed.laborRateMissing ? FLAG_LABOR_RATE_MISSING : 0) |
      (computed.imposed ? FLAG_PU_IMPOSED : 0);
    puArr[li] = computed.pu === null ? 0 : Number(computed.pu);
    if (computed.imposed && computed.computedPu !== null) computedPuByLine.set(li, Number(computed.computedPu));
    const g = Number(computed.gross);
    const c = Number(computed.cost);
    grossArr[li] = g;
    grossFoArr[li] = Number(computed.grossFo);
    grossMoArr[li] = Number(computed.grossMo);
    grossAtArr[li] = Number(computed.grossMoAtelier);
    grossChArr[li] = Number(computed.grossMoChantier);
    costArr[li] = c;
    grossTotal += g;
    costTotal += c;
    if (g > maxGross) maxGross = g;
  };

  for (let index = 0; index < rawLen; index += 1) {
    const item: unknown = rawItems[index];
    if (!isBag(item)) throw invalidInput(`items[${index}]`, "objet attendu");
    if (item.item_type !== "section" && item.item_type !== "line") {
      throw invalidInput(`items[${index}].item_type`, "« section » ou « line » attendu");
    }
    const id = normalizeItemIdentity(item, index, lastValidParent);
    if (seen.has(id)) throw invalidInput(`items[${index}].id`, "identifiant d'élément en double");
    seen.add(id);
    if (item.item_type === "section") continue;

    const status = item.pricing_status;
    if (typeof status !== "string" || !PRICING_STATUSES.has(status)) {
      throw invalidInput(`items[${index}].pricing_status`, "statut de chiffrage inconnu");
    }
    const unitCode = item.unit_code;
    if (unitCode !== null && unitCode !== undefined && typeof unitCode !== "string") {
      throw invalidInput(`items[${index}].unit_code`, "code d'unité attendu");
    }
    // Une ligne à PU imposé (rare) passe par le calcul exact : le chemin rapide ignore la clé.
    if (item.imposed_pu_ht_cents !== null && item.imposed_pu_ht_cents !== undefined) {
      pushBigIntFallbackLine(item, index, id);
      continue;
    }

    // 1. tax_rate_bp (obligatoire)
    const rawTaxRate = item.tax_rate_bp;
    if (rawTaxRate === null || rawTaxRate === undefined) {
      throw invalidInput(`items[${index}].tax_rate_bp`, "valeur obligatoire");
    }
    if (!parseDecimalToNum(rawTaxRate, index, "tax_rate_bp", BASIS_POINTS_BOUNDS, mode)) {
      pushBigIntFallbackLine(item, index, id);
      continue;
    }
    const taxRateBp = PARSED_NUM_DEC.u;

    // 2. quantity (défaut 0)
    let qU = 0;
    let qS = 0;
    const rawQty = item.quantity;
    if (rawQty !== null && rawQty !== undefined) {
      if (!parseDecimalToNum(rawQty, index, "quantity", QUANTITY_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      qU = PARSED_NUM_DEC.u;
      qS = PARSED_NUM_DEC.s;
    }

    // 3. unit_price_ht_cents (défaut 0)
    let pU = 0;
    const rawUnitPrice = item.unit_price_ht_cents;
    if (rawUnitPrice !== null && rawUnitPrice !== undefined) {
      if (!parseDecimalToNum(rawUnitPrice, index, "unit_price_ht_cents", INTEGER_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      pU = PARSED_NUM_DEC.u;
    }

    // 4. fo_provision (défaut 1)
    let fpU = 1;
    let fpS = 0;
    const rawFoProv = item.fo_provision;
    if (rawFoProv !== null && rawFoProv !== undefined) {
      if (!parseDecimalToNum(rawFoProv, index, "fo_provision", FO_PROVISION_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      fpU = PARSED_NUM_DEC.u;
      fpS = PARSED_NUM_DEC.s;
    }

    // 5. k_fo (défaut 1)
    let kfoU = 1;
    let kfoS = 0;
    const rawKFo = item.k_fo;
    if (rawKFo !== null && rawKFo !== undefined) {
      if (!parseDecimalToNum(rawKFo, index, "k_fo", K_FO_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      kfoU = PARSED_NUM_DEC.u;
      kfoS = PARSED_NUM_DEC.s;
    }

    // 6. h_mo_per_unit (optionnel)
    let hPresent = false;
    let hU = 0;
    let hS = 0;
    const rawHMo = item.h_mo_per_unit;
    if (rawHMo !== null && rawHMo !== undefined) {
      if (!parseDecimalToNum(rawHMo, index, "h_mo_per_unit", HOURS_PER_UNIT_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      hPresent = true;
      hU = PARSED_NUM_DEC.u;
      hS = PARSED_NUM_DEC.s;
    }

    // 7. h_mo_atelier_per_unit (optionnel)
    let hAtPresent = false;
    let hAtU = 0;
    let hAtS = 0;
    const rawHAt = item.h_mo_atelier_per_unit;
    if (rawHAt !== null && rawHAt !== undefined) {
      if (!parseDecimalToNum(rawHAt, index, "h_mo_atelier_per_unit", HOURS_PER_UNIT_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      hAtPresent = true;
      hAtU = PARSED_NUM_DEC.u;
      hAtS = PARSED_NUM_DEC.s;
    }

    // 8. h_mo_chantier_per_unit (optionnel)
    let hChPresent = false;
    let hChU = 0;
    let hChS = 0;
    const rawHCh = item.h_mo_chantier_per_unit;
    if (rawHCh !== null && rawHCh !== undefined) {
      if (!parseDecimalToNum(rawHCh, index, "h_mo_chantier_per_unit", HOURS_PER_UNIT_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      hChPresent = true;
      hChU = PARSED_NUM_DEC.u;
      hChS = PARSED_NUM_DEC.s;
    }

    // 9. h_mo_majoration (défaut 1)
    let majU = 1;
    let majS = 0;
    const rawMaj = item.h_mo_majoration;
    if (rawMaj !== null && rawMaj !== undefined) {
      if (!parseDecimalToNum(rawMaj, index, "h_mo_majoration", MAJORATION_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      majU = PARSED_NUM_DEC.u;
      majS = PARSED_NUM_DEC.s;
    }

    // 10. k_mo (défaut 1)
    let kmoU = 1;
    let kmoS = 0;
    const rawKMo = item.k_mo;
    if (rawKMo !== null && rawKMo !== undefined) {
      if (!parseDecimalToNum(rawKMo, index, "k_mo", COST_COEFFICIENT_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      kmoU = PARSED_NUM_DEC.u;
      kmoS = PARSED_NUM_DEC.s;
    }

    // 11. k_mo_atelier (optionnel)
    let kMoAtNonNeutral = false;
    const rawKMoAt = item.k_mo_atelier;
    if (rawKMoAt !== null && rawKMoAt !== undefined) {
      if (!parseDecimalToNum(rawKMoAt, index, "k_mo_atelier", COST_COEFFICIENT_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      kMoAtNonNeutral = !(PARSED_NUM_DEC.s === 0 && PARSED_NUM_DEC.u === 1);
    }

    // 12. k_mo_chantier (optionnel)
    let kMoChNonNeutral = false;
    const rawKMoCh = item.k_mo_chantier;
    if (rawKMoCh !== null && rawKMoCh !== undefined) {
      if (!parseDecimalToNum(rawKMoCh, index, "k_mo_chantier", COST_COEFFICIENT_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      kMoChNonNeutral = !(PARSED_NUM_DEC.s === 0 && PARSED_NUM_DEC.u === 1);
    }

    // 13. labor_rate_cents (optionnel)
    let rPresent = false;
    let rU = 0;
    const rawRate = item.labor_rate_cents;
    if (rawRate !== null && rawRate !== undefined) {
      if (!parseDecimalToNum(rawRate, index, "labor_rate_cents", INTEGER_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      rPresent = true;
      rU = PARSED_NUM_DEC.u;
    }

    // 14. labor_rate_atelier_cents (optionnel)
    let rAtPresent = false;
    const rawRateAt = item.labor_rate_atelier_cents;
    if (rawRateAt !== null && rawRateAt !== undefined) {
      if (!parseDecimalToNum(rawRateAt, index, "labor_rate_atelier_cents", INTEGER_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      rAtPresent = true;
    }

    // 15. labor_rate_chantier_cents (optionnel)
    let rChPresent = false;
    const rawRateCh = item.labor_rate_chantier_cents;
    if (rawRateCh !== null && rawRateCh !== undefined) {
      if (!parseDecimalToNum(rawRateCh, index, "labor_rate_chantier_cents", INTEGER_BOUNDS, mode)) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      rChPresent = true;
    }

    const laborSplit =
      laborSplitEnabled &&
      ((hAtPresent && hAtU > 0) ||
        (hChPresent && hChU > 0) ||
        rAtPresent ||
        rChPresent ||
        kMoAtNonNeutral ||
        kMoChNonNeutral);

    if (laborSplit) {
      pushBigIntFallbackLine(item, index, id);
      continue;
    }

    const priced = status === "priced";
    if (!priced) {
      const li = lineCount;
      lineCount += 1;
      lineKeys.push(id);
      statusArr.push(status as EstimateV3PricingStatus);
      hoursMoArr.push(hPresent ? "0.000" : null);
      hoursAtArr.push(hAtPresent ? "0.000" : null);
      hoursChArr.push(hChPresent ? "0.000" : null);
      itemIdxArr[li] = index;
      taxRateArr[li] = taxRateBp;
      pricedArr[li] = 0;
      flagsArr[li] = 0;
      continue;
    }

    const hoursMo = hPresent ? derivedHoursNum(qU, qS, hU, hS) : null;
    if (hoursMo === undefined) {
      pushBigIntFallbackLine(item, index, id);
      continue;
    }
    const hoursAt = hAtPresent ? derivedHoursNum(qU, qS, hAtU, hAtS) : null;
    if (hoursAt === undefined) {
      pushBigIntFallbackLine(item, index, id);
      continue;
    }
    const hoursCh = hChPresent ? derivedHoursNum(qU, qS, hChU, hChS) : null;
    if (hoursCh === undefined) {
      pushBigIntFallbackLine(item, index, id);
      continue;
    }

    // FO_u = P × provision FO × k_fo
    let foU = 0;
    let foS = 0;
    if (pU > 0 && fpU > 0 && kfoU > 0) {
      const pFp = pU * fpU;
      foU = pFp * kfoU;
      foS = fpS + kfoS;
      if (pFp >= MAX_EXACT_SAFE || foU >= MAX_EXACT_SAFE || foS > 15) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
    }

    // MO_u = maj × h × t × k_mo
    const laborRateMissing = hPresent && hU > 0 && !rPresent;
    let moU = 0;
    let moS = 0;
    if (hPresent && hU > 0 && rPresent && rU > 0 && kmoU > 0 && majU > 0) {
      const hr = hU * rU;
      const hrk = hr * kmoU;
      moU = hrk * majU;
      moS = hS + kmoS + majS;
      if (hr >= MAX_EXACT_SAFE || hrk >= MAX_EXACT_SAFE || moU >= MAX_EXACT_SAFE || moS > 15) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
    }

    // PU = roundHalfUp(FO_u × c_FO + MO_u × c_MO)
    const foSaleU = foU === 0 ? 0 : foU * cFoU;
    const foSaleS = foU === 0 ? 0 : foS + cFoS;
    const moSaleU = moU === 0 ? 0 : moU * cMoU;
    const moSaleS = moU === 0 ? 0 : moS + cMoS;
    if (foSaleU >= MAX_EXACT_SAFE || moSaleU >= MAX_EXACT_SAFE || foSaleS > 15 || moSaleS > 15) {
      pushBigIntFallbackLine(item, index, id);
      continue;
    }
    const saleMaxS =
      foSaleU === 0 ? moSaleS : moSaleU === 0 ? foSaleS : foSaleS >= moSaleS ? foSaleS : moSaleS;
    const foSaleAligned = foSaleU === 0 ? 0 : foSaleU * POW10_NUM[saleMaxS - foSaleS];
    const moSaleAligned = moSaleU === 0 ? 0 : moSaleU * POW10_NUM[saleMaxS - moSaleS];
    const saleUnitSum = foSaleAligned + moSaleAligned;
    if (
      foSaleAligned >= MAX_EXACT_SAFE ||
      moSaleAligned >= MAX_EXACT_SAFE ||
      saleUnitSum >= MAX_EXACT_SAFE
    ) {
      pushBigIntFallbackLine(item, index, id);
      continue;
    }
    const pu = roundHalfUpNum(saleUnitSum, saleMaxS);
    if (pu > INT32_MAX_NUM) {
      pushBigIntFallbackLine(item, index, id);
      continue;
    }

    // B = roundHalfUp(Q × PU)
    const grossProd = qU * pu;
    if (grossProd >= MAX_EXACT_SAFE) {
      pushBigIntFallbackLine(item, index, id);
      continue;
    }
    const grossVal = roundHalfUpNum(grossProd, qS);
    if (grossVal > INT32_MAX_NUM) {
      pushBigIntFallbackLine(item, index, id);
      continue;
    }

    // D = roundHalfUp(Q × (FO_u + MO_u))
    let costVal = 0;
    if (qU > 0 && (foU > 0 || moU > 0)) {
      const unitCostS = foU === 0 ? moS : moU === 0 ? foS : foS >= moS ? foS : moS;
      const foCostAligned = foU === 0 ? 0 : foU * POW10_NUM[unitCostS - foS];
      const moCostAligned = moU === 0 ? 0 : moU * POW10_NUM[unitCostS - moS];
      const unitCostU = foCostAligned + moCostAligned;
      const costProd = qU * unitCostU;
      const costS = qS + unitCostS;
      if (
        foCostAligned >= MAX_EXACT_SAFE ||
        moCostAligned >= MAX_EXACT_SAFE ||
        unitCostU >= MAX_EXACT_SAFE ||
        costProd >= MAX_EXACT_SAFE ||
        costS > 15
      ) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
      costVal = roundHalfUpNum(costProd, costS);
      if (costVal > INT32_MAX_NUM) {
        pushBigIntFallbackLine(item, index, id);
        continue;
      }
    }

    // Répartition exacte FO/MO bruts ("fo" < "mo")
    allocateExactPairNum(grossVal, foSaleAligned, moSaleAligned);
    const grossFo = ALLOCATED_PAIR.a;
    const grossMo = ALLOCATED_PAIR.b;

    const li = lineCount;
    lineCount += 1;
    lineKeys.push(id);
    statusArr.push("priced");
    hoursMoArr.push(hoursMo);
    hoursAtArr.push(hoursAt);
    hoursChArr.push(hoursCh);
    itemIdxArr[li] = index;
    taxRateArr[li] = taxRateBp;
    pricedArr[li] = 1;
    flagsArr[li] = laborRateMissing ? FLAG_LABOR_RATE_MISSING : 0;
    puArr[li] = pu;
    grossArr[li] = grossVal;
    grossFoArr[li] = grossFo;
    grossMoArr[li] = grossMo;
    grossAtArr[li] = 0;
    grossChArr[li] = grossMo;
    costArr[li] = costVal;
    grossTotal += grossVal;
    costTotal += costVal;
    if (grossVal > maxGross) maxGross = grossVal;
  }

  // Toutes les entrées sont validées : on relève maintenant le premier débordement éventuel.
  if (firstOverflowField !== null) throw amountOverflow(firstOverflowField);
  if (grossTotal > INT32_MAX_NUM) throw amountOverflow("gross_ht_cents");
  if (costTotal > INT32_MAX_NUM) throw amountOverflow("cost_subtotal_cents");

  let discountApplied = 0;
  if (params.discount.kind === "amount") {
    const requested = Number(params.discount.requestedCents);
    discountApplied = requested < grossTotal ? requested : grossTotal;
  } else if (params.discount.kind === "rate") {
    discountApplied = exactFloorDiv(grossTotal * Number(params.discount.rateBp) + 5000, 10000);
  }
  const roundingStep = Number(params.roundingStepCents);
  const afterDiscount = grossTotal - discountApplied;
  const commercialRounding =
    params.roundingMode === "none" ? 0 : afterDiscount % roundingStep;
  const totalReduction = discountApplied + commercialRounding;
  const netTotal = grossTotal - totalReduction;

  const hasReduction = totalReduction > 0;
  const reductions = hasReduction
    ? allocateExactInt32(totalReduction, lineKeys, grossArr, lineCount, grossTotal, maxGross)
    : null;
  const nets = hasReduction ? new Int32Array(lineCount) : grossArr;
  if (hasReduction && reductions) {
    for (let i = 0; i < lineCount; i += 1) {
      nets[i] = grossArr[i] - reductions[i];
    }
  }

  const { groups, lineTax } = computeTaxByRateInt32(
    lineKeys,
    pricedArr,
    taxRateArr,
    nets,
    lineCount,
    params.reverseCharge
  );
  let taxTotal = 0;
  for (let i = 0; i < groups.length; i += 1) {
    taxTotal += groups[i].tax;
  }
  if (taxTotal > INT32_MAX_NUM) throw amountOverflow("total_tax_cents");
  const ttcTotal = netTotal + taxTotal;
  if (ttcTotal > INT32_MAX_NUM) throw amountOverflow("total_ttc_cents");

  const warnings: EstimateV3Warning[] = [];
  const resultLines = new Array<EstimateV3LineResult>(lineCount);
  let sumNets = 0;
  let sumLineTax = 0;
  let boundsOk = true;
  let foMoOk = true;
  let laborSplitOk = true;

  for (let i = 0; i < lineCount; i += 1) {
    const priced = pricedArr[i] === 1;
    const flags = flagsArr[i];
    const imposed = (flags & FLAG_PU_IMPOSED) !== 0;
    const laborSplit = (flags & FLAG_LABOR_SPLIT) !== 0;
    const id = lineKeys[i];
    const status = statusArr[i];

    if (!priced) {
      warnings.push({ code: "ESTIMATE_V3_LINE_NOT_PRICED", line_id: id, pricing_status: status });
    } else if ((flags & FLAG_LABOR_RATE_MISSING) !== 0) {
      warnings.push({ code: "ESTIMATE_V3_LABOR_RATE_MISSING", line_id: id });
    }

    const reduction = reductions ? reductions[i] : 0;
    const net = nets[i];
    const tax = lineTax[i];
    const gGross = grossArr[i];
    const gFo = grossFoArr[i];
    const gMo = grossMoArr[i];
    const gAt = grossAtArr[i];
    const gCh = grossChArr[i];
    let fo: number;
    let mo: number;
    let atelier: number;
    let chantier: number;

    if (reduction === 0) {
      fo = gFo;
      mo = gMo;
      atelier = gAt;
      chantier = gCh;
    } else {
      allocateExactPairNum(net, gFo, gMo);
      fo = ALLOCATED_PAIR.a;
      mo = ALLOCATED_PAIR.b;
      if (laborSplit) {
        allocateExactPairNum(mo, gAt, gCh);
        atelier = ALLOCATED_PAIR.a;
        chantier = ALLOCATED_PAIR.b;
      } else {
        atelier = 0;
        chantier = mo;
      }
    }

    sumNets += net;
    sumLineTax += tax;
    if (net < 0 || net > gGross) boundsOk = false;
    if (fo + mo !== net) foMoOk = false;
    if (atelier + chantier !== mo || gAt + gCh !== gMo) laborSplitOk = false;

    const lineTtc = net + tax;
    if (lineTtc > INT32_MAX_NUM) {
      throw amountOverflow(`items[${itemIdxArr[i]}].line_total_ttc_cents`);
    }

    resultLines[i] = {
      id,
      pu_ht_cents: priced ? puArr[i] : null,
      gross_ht_cents: gGross,
      gross_fo_ht_cents: gFo,
      gross_mo_ht_cents: gMo,
      gross_mo_atelier_ht_cents: gAt,
      gross_mo_chantier_ht_cents: gCh,
      cost_ht_cents: costArr[i],
      reduction_cents: reduction,
      line_total_ht_cents: net,
      snapshot_fo_ht_cents: fo,
      snapshot_mo_ht_cents: mo,
      snapshot_mo_atelier_ht_cents: atelier,
      snapshot_mo_chantier_ht_cents: chantier,
      line_tax_cents: tax,
      line_total_ttc_cents: lineTtc,
      h_mo: hoursMoArr[i],
      h_mo_atelier: hoursAtArr[i],
      h_mo_chantier: hoursChArr[i],
      pricing_status: status,
      tax_rate_bp: taxRateArr[i],
      labor_split: laborSplit,
      computed_pu_ht_cents: priced ? (imposed ? (computedPuByLine.get(i) ?? null) : puArr[i]) : null,
      pu_imposed: imposed,
    };
  }

  const taxBreakdownRows = new Array<EstimateV3TaxBreakdownRow>(groups.length);
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    taxBreakdownRows[i] = {
      rate_bp: group.rateBp,
      base_cents: group.base,
      tax_cents: group.tax,
    };
  }

  const totals: EstimateV3CanonicalTotals = {
    gross_ht_cents: grossTotal,
    discount_applied_cents: discountApplied,
    commercial_rounding_cents: commercialRounding,
    total_ht_cents: netTotal,
    total_tax_cents: taxTotal,
    total_ttc_cents: ttcTotal,
    rounding_adjustment_cents: 0,
    cost_subtotal_cents: costTotal,
    realized_sale_coefficient: realizedSaleCoefficient(BigInt(netTotal), BigInt(costTotal)),
    tax_breakdown: taxBreakdownRows,
  };

  assertEngineInvariant(sumNets === netTotal, "Σ nets = HT");
  assertEngineInvariant(boundsOk, "0 <= net <= brut");
  assertEngineInvariant(sumLineTax === taxTotal, "Σ TVA de ligne = Σ T_r");
  assertEngineInvariant(netTotal >= 0 && netTotal <= INT32_MAX_NUM, "HT dans l'entier PostgreSQL");
  assertEngineInvariant(foMoOk, "FO net + MO net = net");
  assertEngineInvariant(laborSplitOk, "atelier + chantier = MO");
  assertEngineInvariant(commercialRounding < roundingStep, "A < pas");

  const discount: EstimateV3DiscountSummary = {
    kind: params.discount.kind,
    requested_cents: params.discount.kind === "amount" ? Number(params.discount.requestedCents) : null,
    rate_bp: params.discount.kind === "rate" ? Number(params.discount.rateBp) : null,
    base_cents: grossTotal,
    applied_cents: discountApplied,
  };

  return {
    engine: 3,
    params: resolvedParams(params),
    lines: resultLines,
    totals,
    discount,
    commercial_rounding: {
      mode: params.roundingMode,
      step_cents: roundingStep,
      applied_cents: commercialRounding,
    },
    warnings,
  };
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
    Object.is(left.imposed_pu_ht_cents ?? null, right.imposed_pu_ht_cents ?? null) &&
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
      const lowerId = normalizeLowerUuid(item.id);
      if (lowerId === null || seen.has(lowerId)) {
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

      if (
        item.parent_id !== null &&
        item.parent_id !== undefined &&
        (typeof item.parent_id !== "string" || normalizeLowerUuid(item.parent_id) === null)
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
