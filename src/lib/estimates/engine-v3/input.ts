/**
 * Lot 2, sous-lot 2.4 - lecture stricte de l'entrée canonique du moteur v3.
 *
 * Toute entrée illisible est refusée par `ESTIMATE_V3_INPUT_INVALID`, jamais lue comme 0 ni
 * arrondie. Échelles : schéma vivant (quantité et coefficients de coût en `numeric(12,3)`,
 * majoration en `numeric(12,4)`) et conception §6.2 (heures par unité `numeric(12,4)`,
 * coefficients de vente `numeric(8,4)` dans ]0 ; 10]).
 */
import {
  columnBounds,
  type Decimal,
  DECIMAL_ONE,
  DECIMAL_ZERO,
  decimalFromInteger,
  type DecimalBounds,
  type DecimalReadMode,
  INTEGER_BOUNDS,
  JsonNumberLiteral,
  parseDecimalLazy,
  ZERO,
} from "@/lib/estimates/engine-v3/decimal";
import { invalidInput } from "@/lib/estimates/engine-v3/errors";
import type { EstimateV3PricingStatus, EstimateV3RoundingMode } from "@/lib/estimates/engine-v3/types";

export const QUANTITY_BOUNDS = columnBounds(12, 3);
export const COST_COEFFICIENT_BOUNDS = columnBounds(12, 3);
/** TI-534 : provision FO, `numeric(4,3)` comme `estimate_items.fo_provision`. */
export const FO_PROVISION_BOUNDS = columnBounds(4, 3);
export const K_FO_BOUNDS = columnBounds(15, 6);
export const MAJORATION_BOUNDS = columnBounds(12, 4);
export const HOURS_PER_UNIT_BOUNDS = columnBounds(12, 4);
const TEN_BI = BigInt(10);
const BASIS_POINTS_MAX_BI = BigInt(10000);
const SALE_COEFFICIENT_BOUNDS: DecimalBounds = {
  scale: 4,
  max: decimalFromInteger(TEN_BI),
  positive: true,
  maxInteger: 10,
  maxIntegerBi: TEN_BI,
  maxUnitsNum: 100_000,
};
export const BASIS_POINTS_BOUNDS: DecimalBounds = {
  scale: 0,
  max: decimalFromInteger(BASIS_POINTS_MAX_BI),
  maxInteger: 10000,
  maxIntegerBi: BASIS_POINTS_MAX_BI,
  maxUnitsNum: 10000,
};
const ROUNDING_STEP_BOUNDS: DecimalBounds = {
  ...INTEGER_BOUNDS,
  positive: true,
};
/** PU imposé : centimes entiers, > 0 (CHECK `estimate_items_imposed_pu_check`). */
export const IMPOSED_PU_BOUNDS: DecimalBounds = {
  ...INTEGER_BOUNDS,
  positive: true,
};

export const PRICING_STATUSES: ReadonlySet<string> = new Set<EstimateV3PricingStatus>([
  "priced",
  "included",
  "for_memory",
  "not_priced",
  "out_of_scope",
  "not_applicable",
]);

/**
 * Valide un UUID 36 caractères et le normalise en minuscules sans RegExp ni allocation
 * lorsque l'entrée est déjà en minuscules (99,9 % des cas).
 */
export function normalizeLowerUuid(raw: string): string | null {
  if (raw.length !== 36) return null;
  if (
    raw.charCodeAt(8) !== 45 ||
    raw.charCodeAt(13) !== 45 ||
    raw.charCodeAt(18) !== 45 ||
    raw.charCodeAt(23) !== 45
  ) {
    return null;
  }
  let hasUpper = false;
  for (let i = 0; i < 36; i += 1) {
    if (i === 8 || i === 13 || i === 18 || i === 23) continue;
    const c = raw.charCodeAt(i);
    if ((c >= 48 && c <= 57) || (c >= 97 && c <= 102)) continue;
    if (c >= 65 && c <= 70) {
      hasUpper = true;
      continue;
    }
    return null;
  }
  return hasUpper ? raw.toLowerCase() : raw;
}

export type V3DiscountIntent =
  | { kind: "none" }
  | { kind: "amount"; requestedCents: bigint }
  | { kind: "rate"; rateBp: bigint };

export type NormalizedV3Params = {
  saleCoefficientFo: Decimal;
  saleCoefficientMo: Decimal;
  discount: V3DiscountIntent;
  discountAmountCents: bigint | null;
  discountBp: bigint;
  roundingMode: EstimateV3RoundingMode;
  roundingStepCents: bigint;
  reverseCharge: boolean;
  laborSplitEnabled: boolean;
};

export type NormalizedV3Line = {
  /** uuid en minuscules : clé de départage (ordre `uuid` PostgreSQL). */
  id: string;
  /** Index d'origine dans `items` (sections comprises) pour construire le chemin d'erreur paresseusement. */
  itemIndex: number;
  pricingStatus: EstimateV3PricingStatus;
  taxRateBp: bigint;
  quantity: Decimal;
  unitPriceCents: Decimal;
  /** TI-534 : FO_u = P × provision FO × K FO. */
  foProvision: Decimal;
  kFo: Decimal;
  hoursPerUnit: Decimal | null;
  hoursAtelierPerUnit: Decimal | null;
  hoursChantierPerUnit: Decimal | null;
  majoration: Decimal;
  kMo: Decimal;
  /** Valeurs brutes (nulles possibles) : elles participent au déclenchement de la ventilation. */
  kMoAtelier: Decimal | null;
  kMoChantier: Decimal | null;
  laborRateCents: Decimal | null;
  laborRateAtelierCents: Decimal | null;
  laborRateChantierCents: Decimal | null;
  /** PU de vente HT imposé (centimes) : remplace le PU calculé d'une ligne chiffrée ; nul = PU calculé. */
  imposedPuCents: Decimal | null;
};

export type NormalizedV3Input = { params: NormalizedV3Params; lines: NormalizedV3Line[] };

export type Bag = Record<string, unknown>;

export function isBag(value: unknown): value is Bag {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof JsonNumberLiteral)
  );
}

function optionalParamDecimal(
  bag: Bag,
  key: string,
  bounds: DecimalBounds,
  mode: DecimalReadMode
): Decimal | null {
  const value = bag[key];
  if (value === null || value === undefined) return null;
  return parseDecimalLazy(value, () => `params.${key}`, bounds, mode);
}

function requiredParamDecimal(
  bag: Bag,
  key: string,
  bounds: DecimalBounds,
  mode: DecimalReadMode
): Decimal {
  const value = optionalParamDecimal(bag, key, bounds, mode);
  if (value === null) throw invalidInput(`params.${key}`, "valeur obligatoire");
  return value;
}

function optionalItemDecimal(
  bag: Bag,
  key: string,
  itemIndex: number,
  bounds: DecimalBounds,
  mode: DecimalReadMode
): Decimal | null {
  const value = bag[key];
  if (value === null || value === undefined) return null;
  return parseDecimalLazy(value, () => `items[${itemIndex}].${key}`, bounds, mode);
}

function requiredItemDecimal(
  bag: Bag,
  key: string,
  itemIndex: number,
  bounds: DecimalBounds,
  mode: DecimalReadMode
): Decimal {
  const value = optionalItemDecimal(bag, key, itemIndex, bounds, mode);
  if (value === null) throw invalidInput(`items[${itemIndex}].${key}`, "valeur obligatoire");
  return value;
}

function requiredBoolean(bag: Bag, key: string, path: string): boolean {
  const value = bag[key];
  if (typeof value !== "boolean") throw invalidInput(`${path}.${key}`, "booléen attendu");
  return value;
}

/** Les huit clés du contrat canonique, exigées comme par le jumeau SQL (intégration 2.4 I-03). */
const PARAMS_KEYS = [
  "sale_coefficient_fo",
  "sale_coefficient_mo",
  "discount_amount_cents",
  "discount_bp",
  "rounding_mode",
  "rounding_step_cents",
  "reverse_charge",
  "labor_split_enabled",
] as const;

export function normalizeV3Params(raw: unknown, mode: DecimalReadMode): NormalizedV3Params {
  if (!isBag(raw)) throw invalidInput("params", "objet attendu");
  const path = "params";
  // Une clé présente mais `undefined` n'existe pas en JSON : le jumeau SQL la voit absente.
  for (let i = 0; i < PARAMS_KEYS.length; i += 1) {
    const key = PARAMS_KEYS[i];
    if (!(key in raw) || raw[key] === undefined) {
      throw invalidInput(`${path}.${key}`, "clé de paramètre absente");
    }
  }
  const discountAmount = optionalParamDecimal(raw, "discount_amount_cents", INTEGER_BOUNDS, mode);
  const discountBp = requiredParamDecimal(raw, "discount_bp", BASIS_POINTS_BOUNDS, mode).units;
  if (discountAmount !== null && discountBp !== ZERO) {
    throw invalidInput("params.discount_bp", "intention de remise double (montant et taux)");
  }
  const roundingMode = raw.rounding_mode;
  if (roundingMode !== "none" && roundingMode !== "down") {
    throw invalidInput("params.rounding_mode", "« none » ou « down » attendu");
  }
  const roundingStep = requiredParamDecimal(
    raw,
    "rounding_step_cents",
    ROUNDING_STEP_BOUNDS,
    mode
  ).units;
  const discount: V3DiscountIntent =
    discountAmount !== null
      ? { kind: "amount", requestedCents: discountAmount.units }
      : discountBp > ZERO
        ? { kind: "rate", rateBp: discountBp }
        : { kind: "none" };
  return {
    saleCoefficientFo: requiredParamDecimal(raw, "sale_coefficient_fo", SALE_COEFFICIENT_BOUNDS, mode),
    saleCoefficientMo: requiredParamDecimal(raw, "sale_coefficient_mo", SALE_COEFFICIENT_BOUNDS, mode),
    discount,
    discountAmountCents: discountAmount?.units ?? null,
    discountBp,
    roundingMode,
    roundingStepCents: roundingStep,
    reverseCharge: requiredBoolean(raw, "reverse_charge", path),
    laborSplitEnabled: requiredBoolean(raw, "labor_split_enabled", path),
  };
}

/** Identifiant d'élément (section ou ligne) : uuid, mis en minuscules ; parent nul ou uuid (I-02). */
export function normalizeItemIdentity(
  raw: Bag,
  itemIndex: number,
  lastValidParent: { raw: string | null }
): string {
  const id = typeof raw.id === "string" ? normalizeLowerUuid(raw.id) : null;
  if (id === null) throw invalidInput(`items[${itemIndex}].id`, "uuid attendu");
  const parent = raw.parent_id;
  if (parent !== null && parent !== undefined) {
    if (typeof parent !== "string") {
      throw invalidInput(`items[${itemIndex}].parent_id`, "uuid ou null attendu");
    }
    if (parent !== lastValidParent.raw) {
      if (normalizeLowerUuid(parent) === null) {
        throw invalidInput(`items[${itemIndex}].parent_id`, "uuid ou null attendu");
      }
      lastValidParent.raw = parent;
    }
  }
  return id;
}

export function normalizeV3LineBag(
  raw: Bag,
  itemIndex: number,
  id: string,
  mode: DecimalReadMode
): NormalizedV3Line {
  const status = raw.pricing_status;
  if (typeof status !== "string" || !PRICING_STATUSES.has(status)) {
    throw invalidInput(`items[${itemIndex}].pricing_status`, "statut de chiffrage inconnu");
  }
  const unitCode = raw.unit_code;
  if (unitCode !== null && unitCode !== undefined && typeof unitCode !== "string") {
    throw invalidInput(`items[${itemIndex}].unit_code`, "code d'unité attendu");
  }
  return {
    id,
    itemIndex,
    pricingStatus: status as EstimateV3PricingStatus,
    taxRateBp: requiredItemDecimal(raw, "tax_rate_bp", itemIndex, BASIS_POINTS_BOUNDS, mode).units,
    quantity: optionalItemDecimal(raw, "quantity", itemIndex, QUANTITY_BOUNDS, mode) ?? DECIMAL_ZERO,
    unitPriceCents: optionalItemDecimal(raw, "unit_price_ht_cents", itemIndex, INTEGER_BOUNDS, mode) ?? DECIMAL_ZERO,
    foProvision: optionalItemDecimal(raw, "fo_provision", itemIndex, FO_PROVISION_BOUNDS, mode) ?? DECIMAL_ONE,
    kFo: optionalItemDecimal(raw, "k_fo", itemIndex, K_FO_BOUNDS, mode) ?? DECIMAL_ONE,
    hoursPerUnit: optionalItemDecimal(raw, "h_mo_per_unit", itemIndex, HOURS_PER_UNIT_BOUNDS, mode),
    hoursAtelierPerUnit: optionalItemDecimal(raw, "h_mo_atelier_per_unit", itemIndex, HOURS_PER_UNIT_BOUNDS, mode),
    hoursChantierPerUnit: optionalItemDecimal(raw, "h_mo_chantier_per_unit", itemIndex, HOURS_PER_UNIT_BOUNDS, mode),
    majoration: optionalItemDecimal(raw, "h_mo_majoration", itemIndex, MAJORATION_BOUNDS, mode) ?? DECIMAL_ONE,
    kMo: optionalItemDecimal(raw, "k_mo", itemIndex, COST_COEFFICIENT_BOUNDS, mode) ?? DECIMAL_ONE,
    kMoAtelier: optionalItemDecimal(raw, "k_mo_atelier", itemIndex, COST_COEFFICIENT_BOUNDS, mode),
    kMoChantier: optionalItemDecimal(raw, "k_mo_chantier", itemIndex, COST_COEFFICIENT_BOUNDS, mode),
    laborRateCents: optionalItemDecimal(raw, "labor_rate_cents", itemIndex, INTEGER_BOUNDS, mode),
    laborRateAtelierCents: optionalItemDecimal(raw, "labor_rate_atelier_cents", itemIndex, INTEGER_BOUNDS, mode),
    laborRateChantierCents: optionalItemDecimal(raw, "labor_rate_chantier_cents", itemIndex, INTEGER_BOUNDS, mode),
    imposedPuCents: optionalItemDecimal(raw, "imposed_pu_ht_cents", itemIndex, IMPOSED_PU_BOUNDS, mode),
  };
}

/**
 * Valide l'entrée canonique. Une section est validée (identifiant, parent, unicité des
 * identifiants sur tous les éléments, comme le jumeau SQL : I-02) puis ignorée (aucun montant).
 * En mode `canonical` (contrat partagé avec le jumeau SQL), un champ numérique n'admet qu'un
 * nombre JSON ; l'éditeur (`editor`) admet aussi une chaîne décimale exacte.
 */
export function normalizeEstimateV3Input(raw: unknown, mode: DecimalReadMode = "editor"): NormalizedV3Input {
  if (!isBag(raw)) throw invalidInput("input", "objet { params, items } attendu");
  const params = normalizeV3Params(raw.params, mode);
  if (!Array.isArray(raw.items)) throw invalidInput("items", "tableau attendu");
  const rawItems = raw.items;
  const lines: NormalizedV3Line[] = [];
  const seen = new Set<string>();
  const lastValidParent = { raw: null as string | null };
  for (let index = 0; index < rawItems.length; index += 1) {
    const item: unknown = rawItems[index];
    if (!isBag(item)) throw invalidInput(`items[${index}]`, "objet attendu");
    if (item.item_type !== "section" && item.item_type !== "line") {
      throw invalidInput(`items[${index}].item_type`, "« section » ou « line » attendu");
    }
    const id = normalizeItemIdentity(item, index, lastValidParent);
    if (seen.has(id)) throw invalidInput(`items[${index}].id`, "identifiant d'élément en double");
    seen.add(id);
    if (item.item_type === "line") lines.push(normalizeV3LineBag(item, index, id, mode));
  }
  return { params, lines };
}
