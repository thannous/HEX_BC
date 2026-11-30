/**
 * Lot 2, sous-lot 2.4 - calcul brut d'une ligne v3 (conception §4, étapes 1 à 5).
 *
 * FO_u = P × provision FO × k_fo (TI-534) ; MO_u = maj × h × t × k_mo (ou maj × (h_at × t_at × k_at + h_ch × t_ch × k_ch)
 * avec la ventilation) ; PU = ⌈FO_u × c_FO + MO_u × c_MO⌋ (un seul arrondi) ; B = ⌈Q × PU⌋ ;
 * FO/MO bruts = répartition exacte de B ; D = ⌈Q × (FO_u + MO_u)⌋ ; h_mo* = arrondi(Q × h/u, 3).
 * Une ligne non chiffrée contribue 0 partout (quantité effective 0, PU nul).
 */
import { allocateExactPairByDecimal } from "@/lib/estimates/engine-v3/allocate";
import {
  add,
  compare,
  type Decimal,
  DECIMAL_ONE,
  DECIMAL_ZERO,
  decimalFromInteger,
  formatScaled,
  INT32_MAX,
  multiply,
  pow10,
  roundHalfUp,
  roundHalfUpToScale,
  ZERO,
} from "@/lib/estimates/engine-v3/decimal";
import { amountOverflow } from "@/lib/estimates/engine-v3/errors";
import type { NormalizedV3Line, NormalizedV3Params } from "@/lib/estimates/engine-v3/input";

export type V3LineGross = {
  priced: boolean;
  laborSplit: boolean;
  laborRateMissing: boolean;
  pu: bigint | null;
  gross: bigint;
  grossFo: bigint;
  grossMo: bigint;
  grossMoAtelier: bigint;
  grossMoChantier: bigint;
  cost: bigint;
  hoursMo: string | null;
  hoursMoAtelier: string | null;
  hoursMoChantier: string | null;
};

const HOURS_SCALE = 3;
/** `numeric(12,3)` : heures de ligne < 10^9. */
const HOURS_LIMIT_UNITS = pow10(12);
const ZERO_HOURS_TEXT = "0.000";

function isPositiveDecimal(value: Decimal | null): boolean {
  return value !== null && value.units > ZERO;
}

function isNotNeutralDecimal(value: Decimal | null): boolean {
  return value !== null && compare(value, DECIMAL_ONE) !== 0;
}

/**
 * Même déclenchement qu'en v2 (`isLaborSplitEnabled && hasActiveLaborSplitPayload`), transposé
 * aux colonnes v3 : la présence d'un rôle devient la présence de son taux dans l'entrée.
 */
function hasActiveLaborSplitPayload(line: NormalizedV3Line): boolean {
  return (
    isPositiveDecimal(line.hoursAtelierPerUnit) ||
    isPositiveDecimal(line.hoursChantierPerUnit) ||
    line.laborRateAtelierCents !== null ||
    line.laborRateChantierCents !== null ||
    isNotNeutralDecimal(line.kMoAtelier) ||
    isNotNeutralDecimal(line.kMoChantier)
  );
}

/** Nulle si la colonne par unité est nulle (intégration 2.4 I-04) ; au-delà de `numeric(12,3)` : I-06. */
function derivedHours(
  quantity: Decimal,
  hoursPerUnit: Decimal | null,
  itemIndex: number,
  fieldKey: string
): string | null {
  if (hoursPerUnit === null) return null;
  if (quantity.units === ZERO || hoursPerUnit.units === ZERO) return ZERO_HOURS_TEXT;
  const units = roundHalfUpToScale(multiply(quantity, hoursPerUnit), HOURS_SCALE);
  if (units >= HOURS_LIMIT_UNITS) throw amountOverflow(`items[${itemIndex}].${fieldKey}`);
  return formatScaled(units, HOURS_SCALE);
}

function laborProduct(hours: Decimal | null, rate: Decimal | null, coefficient: Decimal | null): Decimal {
  if (
    hours === null ||
    hours.units === ZERO ||
    rate === null ||
    rate.units === ZERO ||
    (coefficient !== null && coefficient.units === ZERO)
  ) {
    return DECIMAL_ZERO;
  }
  return multiply(multiply(hours, rate), coefficient ?? DECIMAL_ONE);
}

export function computeV3LineGross(
  line: NormalizedV3Line,
  params: NormalizedV3Params
): V3LineGross {
  const { itemIndex } = line;
  const priced = line.pricingStatus === "priced";
  const quantity = priced ? line.quantity : DECIMAL_ZERO;
  const hoursMo = derivedHours(quantity, line.hoursPerUnit, itemIndex, "h_mo");
  const hoursMoAtelier = derivedHours(quantity, line.hoursAtelierPerUnit, itemIndex, "h_mo_atelier");
  const hoursMoChantier = derivedHours(quantity, line.hoursChantierPerUnit, itemIndex, "h_mo_chantier");
  const laborSplit = params.laborSplitEnabled && hasActiveLaborSplitPayload(line);
  if (!priced) {
    return {
      priced,
      laborSplit,
      laborRateMissing: false,
      pu: null,
      gross: ZERO,
      grossFo: ZERO,
      grossMo: ZERO,
      grossMoAtelier: ZERO,
      grossMoChantier: ZERO,
      cost: ZERO,
      hoursMo,
      hoursMoAtelier,
      hoursMoChantier,
    };
  }

  const foUnit = multiply(multiply(line.unitPriceCents, line.foProvision), line.kFo);
  let atelierUnit = DECIMAL_ZERO;
  let chantierUnit = DECIMAL_ZERO;
  let moUnit: Decimal;
  let laborRateMissing: boolean;
  if (laborSplit) {
    atelierUnit = laborProduct(line.hoursAtelierPerUnit, line.laborRateAtelierCents, line.kMoAtelier);
    chantierUnit = laborProduct(line.hoursChantierPerUnit, line.laborRateChantierCents, line.kMoChantier);
    moUnit = multiply(line.majoration, add(atelierUnit, chantierUnit));
    laborRateMissing =
      ((line.hoursAtelierPerUnit?.units ?? ZERO) > ZERO && line.laborRateAtelierCents === null) ||
      ((line.hoursChantierPerUnit?.units ?? ZERO) > ZERO && line.laborRateChantierCents === null);
  } else {
    moUnit = multiply(line.majoration, laborProduct(line.hoursPerUnit, line.laborRateCents, line.kMo));
    laborRateMissing = (line.hoursPerUnit?.units ?? ZERO) > ZERO && line.laborRateCents === null;
  }

  const foSaleUnit = multiply(foUnit, params.saleCoefficientFo);
  const moSaleUnit = multiply(moUnit, params.saleCoefficientMo);
  const pu = roundHalfUp(add(foSaleUnit, moSaleUnit));
  if (pu > INT32_MAX) throw amountOverflow(`items[${itemIndex}].pu_ht_cents`);
  const gross = roundHalfUp(multiply(quantity, decimalFromInteger(pu)));
  if (gross > INT32_MAX) throw amountOverflow(`items[${itemIndex}].gross_ht_cents`);
  const cost = roundHalfUp(multiply(quantity, add(foUnit, moUnit)));
  if (cost > INT32_MAX) throw amountOverflow(`items[${itemIndex}].cost_ht_cents`);

  // "fo" < "mo" et "atelier" < "chantier" (ordre lexical exact).
  const [grossFo, grossMo] = allocateExactPairByDecimal(gross, foSaleUnit, moSaleUnit);
  const [grossMoAtelier, grossMoChantier] = laborSplit
    ? allocateExactPairByDecimal(
        grossMo,
        multiply(multiply(line.majoration, atelierUnit), params.saleCoefficientMo),
        multiply(multiply(line.majoration, chantierUnit), params.saleCoefficientMo)
      )
    : // Sans ventilation, toute la MO est « chantier » (convention v2, intégration 2.4 I-01).
      ([ZERO, grossMo] as const);

  return {
    priced,
    laborSplit,
    laborRateMissing,
    pu,
    gross,
    grossFo,
    grossMo,
    grossMoAtelier,
    grossMoChantier,
    cost,
    hoursMo,
    hoursMoAtelier,
    hoursMoChantier,
  };
}
