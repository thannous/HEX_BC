import { bankersRound, MAX_CENTS } from "@/lib/money";

// Exact decimal arithmetic on integer cents for the historical engine
// (estimate-calculations): decimal products are summed, rounded once half up
// and capped at MAX_CENTS. A safe-integer path covers factors with at most
// four decimals; BigInt takes every other case with the same result.

/** Cap a cents value to the PostgreSQL integer range. */
export function capCents(value: number): number {
  return Math.min(value, MAX_CENTS);
}

/**
 * Banker-rounded product of a subtotal and a coefficient; a non-finite
 * product reads as just above MAX_CENTS so the caller flags it as capped.
 */
export function roundActiveCoefficientProduct(subtotalCents: number, coefficient: number): number {
  const product = subtotalCents * coefficient;
  return Number.isFinite(product) ? bankersRound(product) : MAX_CENTS + 1;
}

/**
 * Vrai quand un montant dépasse la capacité de stockage (integer PostgreSQL,
 * soit 21 474 836,47 €). capCents l'écrête alors SANS erreur : le total
 * affiché, le PDF et les exports annoncent un montant inférieur au vrai
 * montant. Sur des marchés d'infrastructure ou multi-lots, ce plafond est
 * franchissable — il doit donc être signalé à l'utilisateur, pas subi.
 */
export function exceedsMaxCents(value: number): boolean {
  return Number.isFinite(value) && value > MAX_CENTS;
}

const ZERO_BI = BigInt(0);
const ONE_BI = BigInt(1);
const TWO_BI = BigInt(2);
const TEN_BI = BigInt(10);
const MAX_CENTS_BI = BigInt(MAX_CENTS);
const POW10_BI: bigint[] = [ONE_BI];
const POW10_NUM = [
  1, 10, 100, 1_000, 10_000, 100_000, 1_000_000, 10_000_000, 100_000_000, 1_000_000_000,
] as const;
/** Upper bound ensuring every intermediate JS number product/sum is exact (< 2^52 < 2^53). */
const MAX_EXACT_PROD = 4_000_000_000_000_000;
const FAST_FACTOR_MAX = 1_000_000_000;

function pow10BigInt(exponent: number): bigint {
  while (POW10_BI.length <= exponent) {
    POW10_BI.push(POW10_BI[POW10_BI.length - 1] * TEN_BI);
  }
  return POW10_BI[exponent];
}

export type ParsedDecimalFactor = {
  /** Exact scaled integer when representable at scale 0..4; -1 when BigInt fallback is required. */
  fastCoeff: number;
  fastScale: number;
  biCoeff: bigint;
  biExp: number;
};

function parseDecimalFactorToBigInt(factor: number): { coefficient: bigint; exponent: number } {
  if (factor === 0) return { coefficient: ZERO_BI, exponent: 0 };
  if (factor === 1) return { coefficient: ONE_BI, exponent: 0 };
  if (Number.isSafeInteger(factor)) {
    return { coefficient: BigInt(factor), exponent: 0 };
  }
  if (factor > 0 && factor <= FAST_FACTOR_MAX) {
    const k2 = Math.round(factor * 100);
    if (k2 / 100 === factor) return { coefficient: BigInt(k2), exponent: -2 };
    const k3 = Math.round(factor * 1_000);
    if (k3 / 1_000 === factor) return { coefficient: BigInt(k3), exponent: -3 };
    const k4 = Math.round(factor * 10_000);
    if (k4 / 10_000 === factor) return { coefficient: BigInt(k4), exponent: -4 };
  }
  const text = factor.toString();
  const expIdx = text.indexOf("e");
  const mantissa = expIdx >= 0 ? text.slice(0, expIdx) : text;
  const scientificExponent = expIdx >= 0 ? Number(text.slice(expIdx + 1)) : 0;
  const dotIdx = mantissa.indexOf(".");
  if (dotIdx < 0) {
    return { coefficient: BigInt(mantissa), exponent: scientificExponent };
  }
  const fractionLen = mantissa.length - dotIdx - 1;
  return {
    coefficient: BigInt(mantissa.slice(0, dotIdx) + mantissa.slice(dotIdx + 1)),
    exponent: scientificExponent - fractionLen,
  };
}

export function parseDecimalFactor(factor: number): ParsedDecimalFactor {
  if (factor === 0) {
    return { fastCoeff: 0, fastScale: 0, biCoeff: ZERO_BI, biExp: 0 };
  }
  if (factor === 1) {
    return { fastCoeff: 1, fastScale: 0, biCoeff: ONE_BI, biExp: 0 };
  }
  if (Number.isSafeInteger(factor) && factor >= 0) {
    return { fastCoeff: factor, fastScale: 0, biCoeff: BigInt(factor), biExp: 0 };
  }
  if (factor > 0 && factor <= FAST_FACTOR_MAX) {
    const k2 = Math.round(factor * 100);
    if (k2 / 100 === factor) {
      return { fastCoeff: k2, fastScale: 2, biCoeff: BigInt(k2), biExp: -2 };
    }
    const k3 = Math.round(factor * 1_000);
    if (k3 / 1_000 === factor) {
      return { fastCoeff: k3, fastScale: 3, biCoeff: BigInt(k3), biExp: -3 };
    }
    const k4 = Math.round(factor * 10_000);
    if (k4 / 10_000 === factor) {
      return { fastCoeff: k4, fastScale: 4, biCoeff: BigInt(k4), biExp: -4 };
    }
  }
  const bi = parseDecimalFactorToBigInt(factor);
  return { fastCoeff: -1, fastScale: 0, biCoeff: bi.coefficient, biExp: bi.exponent };
}

/** Exact half-away-from-zero rounding of `integerCents * parsedFactor`, capped at MAX_CENTS. */
export function roundCentsByParsedFactor(
  integerCents: number,
  factor: ParsedDecimalFactor
): { cents: number; isCapped: boolean } {
  if (integerCents <= 0 || factor.biCoeff === ZERO_BI) {
    return { cents: 0, isCapped: false };
  }
  if (factor.fastCoeff === 1 && factor.fastScale === 0) {
    const isCapped = integerCents > MAX_CENTS;
    return { cents: isCapped ? MAX_CENTS : integerCents, isCapped };
  }
  if (factor.fastCoeff > 0 && integerCents * factor.fastCoeff <= MAX_EXACT_PROD) {
    const prod = integerCents * factor.fastCoeff;
    const rounded =
      factor.fastScale === 0
        ? prod
        : Math.floor((2 * prod + POW10_NUM[factor.fastScale]) / (2 * POW10_NUM[factor.fastScale]));
    const isCapped = rounded > MAX_CENTS;
    return { cents: isCapped ? MAX_CENTS : rounded, isCapped };
  }
  let rounded: bigint;
  if (factor.biExp >= 0) {
    rounded = BigInt(integerCents) * factor.biCoeff * pow10BigInt(factor.biExp);
  } else {
    const denominator = pow10BigInt(-factor.biExp);
    const product = BigInt(integerCents) * factor.biCoeff;
    rounded = (product * TWO_BI + denominator) / (denominator * TWO_BI);
  }
  const isCapped = rounded > MAX_CENTS_BI;
  return { cents: Number(isCapped ? MAX_CENTS_BI : rounded), isCapped };
}

/**
 * Exact 2-way largest-remainder split matching `allocateProRata(amount, [w0, w1])` bit-for-bit
 * without intermediate array or sort allocations.
 */
export function allocateProRataPair(amount: number, w0: number, w1: number): [number, number] {
  const safeAmount = Math.max(Math.round(Number.isFinite(amount) ? amount : 0), 0);
  if (safeAmount === 0) return [0, 0];
  const sw0 = Math.max(Number.isFinite(w0) ? w0 : 0, 0);
  const sw1 = Math.max(Number.isFinite(w1) ? w1 : 0, 0);
  const totalWeight = sw0 + sw1;
  const e0 = totalWeight > 0 ? safeAmount * (sw0 / totalWeight) : safeAmount / 2;
  const e1 = totalWeight > 0 ? safeAmount * (sw1 / totalWeight) : safeAmount / 2;
  let p0 = Math.floor(e0);
  let p1 = Math.floor(e1);
  const f0 = e0 - p0;
  const f1 = e1 - p1;
  let remainder = safeAmount - (p0 + p1);
  if (remainder > 0) {
    if (f1 > f0) {
      p1 += 1;
      remainder -= 1;
      if (remainder > 0) {
        p0 += 1;
        remainder -= 1;
      }
    } else {
      p0 += 1;
      remainder -= 1;
      if (remainder > 0) {
        p1 += 1;
        remainder -= 1;
      }
    }
  }
  const leftover = safeAmount - (p0 + p1);
  if (leftover !== 0) {
    if (sw1 > sw0) {
      p1 = Math.max(p1 + leftover, 0);
    } else {
      p0 = Math.max(p0 + leftover, 0);
    }
  }
  return [p0, p1];
}

/**
 * Try decomposing a single nonnegative factor into exact `coeff / 10^scale` (`scale <= 4`).
 * Returns `-1` for `fastCoeff` when BigInt fallback is required.
 */
function tryFastFactor(factor: number): number {
  if (factor === 1) return 1;
  if (Number.isSafeInteger(factor) && factor >= 0) return factor;
  return -1;
}

/** Round the sum of normalized, nonnegative decimal products once, then cap it. */
export function roundDecimalCentsProducts(terms: readonly (readonly number[])[]): {
  cents: number;
  isCapped: boolean;
} {
  // Fast safe-integer path (exact IEEE-754 integer math up to 4e15 < 2^52 < 2^53).
  const termCount = terms.length;
  let fastOk = true;
  let fastMaxScale = 0;
  // At most 3 terms in practice (FO + MO atelier + MO chantier); avoid heap arrays for <= 3 terms.
  let c0 = 0;
  let s0 = 0;
  let c1 = 0;
  let s1 = 0;
  let c2 = 0;
  let s2 = 0;
  let nonZeroCount = 0;

  if (termCount <= 3) {
    for (let t = 0; t < termCount; t += 1) {
      const factors = terms[t];
      let prod = 1;
      let scale = 0;
      let zero = false;
      for (let i = 0; i < factors.length; i += 1) {
        const f = factors[i];
        if (f === 0) {
          zero = true;
          break;
        }
        if (f === 1) continue;
        let coeff = tryFastFactor(f);
        let fScale = 0;
        if (coeff < 0) {
          if (f > 0 && f <= FAST_FACTOR_MAX) {
            const k2 = Math.round(f * 100);
            if (k2 / 100 === f) {
              coeff = k2;
              fScale = 2;
            } else {
              const k3 = Math.round(f * 1_000);
              if (k3 / 1_000 === f) {
                coeff = k3;
                fScale = 3;
              } else {
                const k4 = Math.round(f * 10_000);
                if (k4 / 10_000 === f) {
                  coeff = k4;
                  fScale = 4;
                }
              }
            }
          }
          if (coeff < 0) {
            fastOk = false;
            break;
          }
        }
        scale += fScale;
        if (scale > 9 || prod * coeff > MAX_EXACT_PROD) {
          fastOk = false;
          break;
        }
        prod *= coeff;
      }
      if (!fastOk) break;
      if (zero) continue;
      if (scale > fastMaxScale) fastMaxScale = scale;
      if (nonZeroCount === 0) {
        c0 = prod;
        s0 = scale;
      } else if (nonZeroCount === 1) {
        c1 = prod;
        s1 = scale;
      } else {
        c2 = prod;
        s2 = scale;
      }
      nonZeroCount += 1;
    }

    if (fastOk) {
      if (nonZeroCount === 0) return { cents: 0, isCapped: false };
      let sum = 0;
      if (nonZeroCount >= 1) {
        const mul = POW10_NUM[fastMaxScale - s0];
        if (c0 * mul > MAX_EXACT_PROD) {
          fastOk = false;
        } else {
          sum = c0 * mul;
        }
      }
      if (fastOk && nonZeroCount >= 2) {
        const mul = POW10_NUM[fastMaxScale - s1];
        if (c1 * mul > MAX_EXACT_PROD || sum + c1 * mul > MAX_EXACT_PROD) {
          fastOk = false;
        } else {
          sum += c1 * mul;
        }
      }
      if (fastOk && nonZeroCount === 3) {
        const mul = POW10_NUM[fastMaxScale - s2];
        if (c2 * mul > MAX_EXACT_PROD || sum + c2 * mul > MAX_EXACT_PROD) {
          fastOk = false;
        } else {
          sum += c2 * mul;
        }
      }
      if (fastOk) {
        const den = POW10_NUM[fastMaxScale];
        const rounded =
          fastMaxScale === 0 ? sum : Math.floor((2 * sum + den) / (2 * den));
        const isCapped = rounded > MAX_CENTS;
        return { cents: isCapped ? MAX_CENTS : rounded, isCapped };
      }
    }
  }

  // Exact BigInt fallback (arbitrary exponents / > 3 terms / values > 4e15).
  let minExponent = 0;
  const coeffs: bigint[] = [];
  const exps: number[] = [];
  for (let t = 0; t < termCount; t += 1) {
    const factors = terms[t];
    let coefficient = ONE_BI;
    let exponent = 0;
    let zero = false;
    for (let i = 0; i < factors.length; i += 1) {
      const factor = factors[i];
      if (factor === 0) {
        zero = true;
        break;
      }
      if (factor === 1) continue;
      const parsed = parseDecimalFactorToBigInt(factor);
      coefficient *= parsed.coefficient;
      exponent += parsed.exponent;
    }
    if (zero) continue;
    coeffs.push(coefficient);
    exps.push(exponent);
    if (exponent < minExponent) minExponent = exponent;
  }
  if (coeffs.length === 0) return { cents: 0, isCapped: false };
  const denominator = pow10BigInt(-minExponent);
  let sum = ZERO_BI;
  for (let i = 0; i < coeffs.length; i += 1) {
    const shift = exps[i] - minExponent;
    sum += shift === 0 ? coeffs[i] : coeffs[i] * pow10BigInt(shift);
  }
  // Decimal values sent in JSON match PostgreSQL numeric, including half cents.
  const rounded =
    minExponent === 0 ? sum : (sum * TWO_BI + denominator) / (denominator * TWO_BI);
  const isCapped = rounded > MAX_CENTS_BI;
  return { cents: Number(isCapped ? MAX_CENTS_BI : rounded), isCapped };
}
