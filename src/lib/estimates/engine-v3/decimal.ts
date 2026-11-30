/**
 * Lot 2, sous-lot 2.4 - décimal exact du moteur v3 (conception D13).
 *
 * Un `Decimal` vaut `units / 10^scale`, avec `units >= 0` : le moteur v3 n'admet aucune valeur
 * négative (D13 ne définit le demi supérieur que pour des valeurs positives). Aucune opération
 * flottante sur un montant : les nombres JS sont lus par leur écriture la plus courte (`String`).
 */
import { amountOverflow, invalidInput } from "@/lib/estimates/engine-v3/errors";

export type Decimal = { readonly units: bigint; readonly scale: number };

export const ZERO = BigInt(0);
export const ONE = BigInt(1);
export const TWO = BigInt(2);
const TEN = BigInt(10);

/** Plus grand entier PostgreSQL (`integer`) : au-delà, `ESTIMATE_AMOUNT_OVERFLOW`. */
export const INT32_MAX = BigInt(2147483647);

const POWERS: bigint[] = [ONE];

export function pow10(scale: number): bigint {
  while (POWERS.length <= scale) POWERS.push(POWERS[POWERS.length - 1] * TEN);
  return POWERS[scale];
}

export const DECIMAL_ZERO: Decimal = { units: ZERO, scale: 0 };
export const DECIMAL_ONE: Decimal = { units: ONE, scale: 0 };

export function decimalFromInteger(value: bigint): Decimal {
  return { units: value, scale: 0 };
}

export function multiply(left: Decimal, right: Decimal): Decimal {
  if (left.units === ZERO || right.units === ZERO) return DECIMAL_ZERO;
  if (left.scale === 0 && left.units === ONE) return right;
  if (right.scale === 0 && right.units === ONE) return left;
  return { units: left.units * right.units, scale: left.scale + right.scale };
}

/** Unités de `value` à l'échelle `scale >= value.scale` (exact). */
export function unitsAtScale(value: Decimal, scale: number): bigint {
  if (value.scale === scale || value.units === ZERO) return value.units;
  return value.units * pow10(scale - value.scale);
}

export function add(left: Decimal, right: Decimal): Decimal {
  if (left.units === ZERO) return right;
  if (right.units === ZERO) return left;
  if (left.scale === right.scale) {
    return { units: left.units + right.units, scale: left.scale };
  }
  const scale = Math.max(left.scale, right.scale);
  return { units: unitsAtScale(left, scale) + unitsAtScale(right, scale), scale };
}

export function compare(left: Decimal, right: Decimal): number {
  if (left.scale === right.scale) {
    return left.units === right.units ? 0 : left.units < right.units ? -1 : 1;
  }
  const scale = Math.max(left.scale, right.scale);
  const a = unitsAtScale(left, scale);
  const b = unitsAtScale(right, scale);
  return a === b ? 0 : a < b ? -1 : 1;
}

/** ⌊(2·numerator + denominator) / (2·denominator)⌋ : demi supérieur, opérandes positifs. */
export function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (TWO * numerator + denominator) / (TWO * denominator);
}

/** ⌈x⌋ = ⌊x + 1/2⌋, pour x >= 0 (= `round(numeric)` PostgreSQL, `ARRONDI` Excel). */
export function roundHalfUp(value: Decimal): bigint {
  return divideHalfUp(value.units, pow10(value.scale));
}

/** Unités à l'échelle `scale`, arrondies au demi supérieur. */
export function roundHalfUpToScale(value: Decimal, scale: number): bigint {
  if (value.scale <= scale) return unitsAtScale(value, scale);
  return divideHalfUp(value.units, pow10(value.scale - scale));
}

/** Écriture à échelle fixe (`"39.820"`, `"1.243188"`). */
export function formatScaled(units: bigint, scale: number): string {
  if (scale === 0) return units.toString();
  const digits = units.toString().padStart(scale + 1, "0");
  return `${digits.slice(0, digits.length - scale)}.${digits.slice(digits.length - scale)}`;
}

/** Centimes vérifiés : au-delà de 2 147 483 647, `ESTIMATE_AMOUNT_OVERFLOW`. */
export function toCents(value: bigint, field: string): number {
  if (value > INT32_MAX) throw amountOverflow(field);
  return Number(value);
}

/** Grammaire d'un nombre JSON et de `String(n)` d'un nombre JS fini : signe et exposant permis. */
const NUMBER_LITERAL_PATTERN = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

/** Au-delà de 20 chiffres entiers, toute valeur dépasse les bornes des colonnes (< 10^12). */
const MAX_INTEGER_DIGITS = 20;

/**
 * Littéral numérique JSON gardé tel qu'écrit dans le texte (accès à la source de `JSON.parse`) :
 * il est lu en décimal exact, comme `jsonb` le lit en `numeric`, jamais à travers un double.
 */
export class JsonNumberLiteral {
  constructor(readonly source: string) {}
}

/**
 * `editor` : entrée typée de l'éditeur (nombres JS et chaînes décimales exactes) ;
 * `canonical` : contrat JSON partagé avec le jumeau SQL (nombres JSON seulement).
 */
export type DecimalReadMode = "editor" | "canonical";

/**
 * Valeur exacte d'une écriture décimale, exposant développé en entier exact. Les zéros de tête et
 * de queue ne comptent pas (`min_scale` PostgreSQL) ; un zéro signé (« -0 ») vaut 0 comme en
 * `numeric`. Refus (`ESTIMATE_V3_INPUT_INVALID`) : écriture illisible, valeur négative, plus de
 * `maxScale` décimales, plus de 20 chiffres entiers.
 */
export function decimalFromLiteral(text: string, field: string, maxScale: number): Decimal {
  const match = NUMBER_LITERAL_PATTERN.exec(text);
  if (!match) throw invalidInput(field, `écriture décimale illisible « ${text} »`);
  const [, sign, whole, fraction = "", exponentText = "0"] = match;
  const significant = `${whole}${fraction}`.replace(/^0+/, "");
  const digits = significant.replace(/0+$/, "");
  if (digits === "") return DECIMAL_ZERO;
  if (sign === "-") throw invalidInput(field, "valeur négative refusée");
  // Valeur = digits × 10^exponent (un exposant démesuré donne ±Infinity : refusé ci-dessous).
  const exponent = Number(exponentText) - fraction.length + (significant.length - digits.length);
  if (exponent >= 0) {
    if (digits.length + exponent > MAX_INTEGER_DIGITS) throw invalidInput(field, "valeur hors limite");
    return { units: BigInt(digits) * pow10(exponent), scale: 0 };
  }
  if (-exponent > maxScale) throw invalidInput(field, `plus de ${maxScale} décimale(s)`);
  return { units: BigInt(digits), scale: -exponent };
}

export type DecimalBounds = {
  /** Nombre maximal de décimales (échelle de la colonne). */
  scale: number;
  /** Borne supérieure incluse. */
  max: Decimal;
  /** Refuse 0 (coefficients de vente : ]0 ; 10]). */
  positive?: boolean;
  /** Plus grand entier <= max (si <= MAX_SAFE_INTEGER), pour le chemin rapide entier. */
  readonly maxInteger?: number;
  readonly maxIntegerBi?: bigint;
};

const FAST_POW10_NUM = [1, 10, 100, 1_000, 10_000, 100_000, 1_000_000] as const;

function parsePlainDecimalString(
  text: string,
  field: () => string,
  maxScale: number,
  allowSignCheck: boolean
): Decimal | null {
  const len = text.length;
  if (len === 0) throw invalidInput(field(), `écriture décimale illisible « ${text} »`);
  if (text.charCodeAt(0) === 45 /* '-' */) {
    if (allowSignCheck) throw invalidInput(field(), "valeur négative refusée");
    return null;
  }

  let dot = -1;
  let firstNz = -1;
  let lastNz = -1;
  for (let i = 0; i < len; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      if (code !== 48) {
        if (firstNz < 0) firstNz = i;
        lastNz = i;
      }
    } else if (code === 46 /* '.' */) {
      if (dot >= 0 || i === 0 || i === len - 1) {
        if (allowSignCheck) throw invalidInput(field(), `écriture décimale illisible « ${text} »`);
        return null;
      }
      dot = i;
    } else {
      if (allowSignCheck) throw invalidInput(field(), `écriture décimale illisible « ${text} »`);
      return null;
    }
  }

  if (firstNz < 0) return DECIMAL_ZERO;

  const intEnd = dot >= 0 ? dot : len;
  if (lastNz < intEnd) {
    const intDigits = intEnd - firstNz;
    if (intDigits > MAX_INTEGER_DIGITS) throw invalidInput(field(), "valeur hors limite");
    if (intDigits <= 15) {
      let val = 0;
      for (let i = firstNz; i < intEnd; i += 1) {
        val = val * 10 + (text.charCodeAt(i) - 48);
      }
      return val === 1 ? DECIMAL_ONE : { units: BigInt(val), scale: 0 };
    }
    return { units: BigInt(text.slice(firstNz, intEnd)), scale: 0 };
  }

  const scale = lastNz - dot;
  if (scale > maxScale) throw invalidInput(field(), `plus de ${maxScale} décimale(s)`);
  const sigCount = firstNz < dot ? lastNz - firstNz : lastNz - firstNz + 1;
  if (sigCount <= 15) {
    let val = 0;
    for (let i = firstNz; i <= lastNz; i += 1) {
      if (i === dot) continue;
      val = val * 10 + (text.charCodeAt(i) - 48);
    }
    return { units: BigInt(val), scale };
  }
  const raw =
    firstNz < dot
      ? text.slice(firstNz, dot) + text.slice(dot + 1, lastNz + 1)
      : text.slice(firstNz, lastNz + 1);
  return { units: BigInt(raw), scale };
}

function parseFiniteNumberFast(
  value: number,
  field: () => string,
  bounds: DecimalBounds
): Decimal {
  if (!Number.isFinite(value)) throw invalidInput(field(), "valeur non finie");
  if (value === 0) {
    if (bounds.positive) throw invalidInput(field(), "valeur nulle refusée");
    return DECIMAL_ZERO;
  }
  if (value < 0) throw invalidInput(field(), "valeur négative refusée");
  if (Number.isSafeInteger(value)) {
    if (bounds.maxInteger !== undefined) {
      if (value > bounds.maxInteger) throw invalidInput(field(), "valeur hors limite");
      return value === 1 ? DECIMAL_ONE : { units: BigInt(value), scale: 0 };
    }
    const parsed = value === 1 ? DECIMAL_ONE : { units: BigInt(value), scale: 0 };
    if (compare(parsed, bounds.max) > 0) throw invalidInput(field(), "valeur hors limite");
    return parsed;
  }
  const maxFast = bounds.scale <= 4 ? 1_000_000_000 : bounds.scale <= 6 ? 1_000_000 : 0;
  if (bounds.scale > 0 && value <= maxFast) {
    const factor = FAST_POW10_NUM[bounds.scale];
    let scaled = Math.round(value * factor);
    if (scaled / factor === value) {
      let scale = bounds.scale;
      while (scale > 0 && scaled % 10 === 0) {
        scaled /= 10;
        scale -= 1;
      }
      const parsed: Decimal =
        scale === 0 && scaled === 1 ? DECIMAL_ONE : { units: BigInt(scaled), scale };
      if (compare(parsed, bounds.max) > 0) throw invalidInput(field(), "valeur hors limite");
      return parsed;
    }
  }
  const parsed = decimalFromLiteral(String(value), field(), bounds.scale);
  if (compare(parsed, bounds.max) > 0) throw invalidInput(field(), "valeur hors limite");
  if (bounds.positive && parsed.units === ZERO) throw invalidInput(field(), "valeur nulle refusée");
  return parsed;
}

/**
 * Variante interne avec nom de champ paresseux : aucune concaténation `${path}.${key}`
 * sur le chemin nominal (sans erreur).
 */
export function parseDecimalLazy(
  value: unknown,
  field: () => string,
  bounds: DecimalBounds,
  mode: DecimalReadMode = "editor"
): Decimal {
  if (typeof value === "number") {
    return parseFiniteNumberFast(value, field, bounds);
  }
  let parsed: Decimal;
  if (typeof value === "string" && mode === "editor") {
    parsed = parsePlainDecimalString(value, field, bounds.scale, true)!;
  } else if (value instanceof JsonNumberLiteral) {
    parsed =
      parsePlainDecimalString(value.source, field, bounds.scale, false) ??
      decimalFromLiteral(value.source, field(), bounds.scale);
  } else {
    throw invalidInput(field(), mode === "canonical" ? "nombre JSON attendu" : "nombre attendu");
  }
  if (
    parsed.scale === 0 &&
    bounds.maxIntegerBi !== undefined &&
    parsed.units <= bounds.maxIntegerBi
  ) {
    // Fast-path: fits within integer bound without pow10 scaling.
  } else if (compare(parsed, bounds.max) > 0) {
    throw invalidInput(field(), "valeur hors limite");
  }
  if (bounds.positive && parsed.units === ZERO) throw invalidInput(field(), "valeur nulle refusée");
  return parsed;
}

/**
 * Lit un nombre JS (écriture la plus courte, `String`), un littéral JSON à sa source ou, pour
 * l'éditeur seulement, une chaîne décimale. Refuse (`ESTIMATE_V3_INPUT_INVALID`) : valeur non
 * finie, négative, plus de décimales que l'échelle, valeur hors bornes, chaîne sur le chemin
 * canonique. Les zéros finaux ne comptent pas comme décimales.
 */
export function parseDecimal(
  value: unknown,
  field: string,
  bounds: DecimalBounds,
  mode: DecimalReadMode = "editor"
): Decimal {
  return parseDecimalLazy(value, () => field, bounds, mode);
}

/** Bornes des colonnes du schéma vivant (`numeric(p,s)` : valeur < 10^(p−s)). */
export function columnBounds(precision: number, scale: number): DecimalBounds {
  const intDigits = precision - scale;
  if (intDigits >= 0 && intDigits <= 15) {
    const maxInteger = 10 ** intDigits - 1;
    return {
      scale,
      max: { units: pow10(precision) - ONE, scale },
      maxInteger,
      maxIntegerBi: BigInt(maxInteger),
    };
  }
  return {
    scale,
    max: { units: pow10(precision) - ONE, scale },
  };
}

export const INTEGER_BOUNDS: DecimalBounds = {
  scale: 0,
  max: decimalFromInteger(INT32_MAX),
  maxInteger: 2147483647,
  maxIntegerBi: INT32_MAX,
};
