/**
 * Lot 2, sous-lot 2.4 - répartition exacte au plus grand reste (conception D13).
 *
 * part_i = ⌊A·w_i / W⌋ ; les unités restantes vont aux plus grands restes A·w_i mod W, ex aequo
 * départagés par clé croissante (ordre lexical : uuid en minuscules = ordre `uuid` PostgreSQL ;
 * composantes de ligne `fo` < `mo`, `atelier` < `chantier`). Si W = 0 : parts égales, le reste
 * par clé croissante. Le résultat, rendu dans l'ordre d'entrée, ne dépend pas de cet ordre.
 * Nouvelle fonction : `allocateProRata` (`estimate-allocation.ts`) reste celle de la v2.
 */
import { type Decimal, INT32_MAX, ONE, pow10, TWO, unitsAtScale, ZERO } from "@/lib/estimates/engine-v3/decimal";

export type AllocationEntry = { readonly key: string; readonly weight: bigint };

const MAX_SAFE_INT_BI = BigInt(Number.MAX_SAFE_INTEGER);

function compareKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Allocation exacte à 2 entrées où `key0 < key1` (ex. `"fo" < "mo"`, `"atelier" < "chantier"`).
 * Bit-exact par rapport à `allocateExact(amount, [{ key: key0, weight: w0 }, { key: key1, weight: w1 }])`
 * sans aucune allocation de Set, tableau ou tri.
 */
export function allocateExactPair(amount: bigint, w0: bigint, w1: bigint): [bigint, bigint] {
  if (amount < ZERO) throw new Error("ESTIMATE_V3_ALLOCATION_NEGATIVE_AMOUNT");
  if (w0 < ZERO || w1 < ZERO) throw new Error("ESTIMATE_V3_ALLOCATION_NEGATIVE_WEIGHT");
  if (amount === ZERO) return [ZERO, ZERO];
  const total = w0 + w1;
  if (total === ZERO) {
    const base = amount >> ONE;
    return [base + (amount & ONE), base];
  }
  if (w0 === ZERO) return [ZERO, amount];
  if (w1 === ZERO) return [amount, ZERO];
  const num0 = amount * w0;
  const p0 = num0 / total;
  const r0 = num0 - p0 * total;
  if (r0 === ZERO) return [p0, amount - p0];
  // r1 = total - r0 ; key0 < key1 donc entrée 0 gagne ssi r0 >= r1 <=> 2*r0 >= total.
  if (r0 * TWO >= total) return [p0 + ONE, amount - p0 - ONE];
  return [p0, amount - p0];
}

/** Même répartition à 2 entrées pour des poids décimaux (`key0 < key1`). */
export function allocateExactPairByDecimal(amount: bigint, w0: Decimal, w1: Decimal): [bigint, bigint] {
  if (w0.units === ZERO && w1.units === ZERO) return allocateExactPair(amount, ZERO, ZERO);
  if (w0.units === ZERO) return allocateExactPair(amount, ZERO, w1.units);
  if (w1.units === ZERO) return allocateExactPair(amount, w0.units, ZERO);
  if (w0.scale === w1.scale) return allocateExactPair(amount, w0.units, w1.units);
  if (w0.scale < w1.scale) {
    return allocateExactPair(amount, w0.units * pow10(w1.scale - w0.scale), w1.units);
  }
  return allocateExactPair(amount, w0.units, w1.units * pow10(w0.scale - w1.scale));
}

function allocateCore(
  amount: bigint,
  keys: readonly string[],
  weights: readonly bigint[],
  total: bigint,
  maxWeight: bigint
): bigint[] {
  const count = keys.length;
  if (amount === ZERO) return new Array<bigint>(count).fill(ZERO);
  if (count === 1) return [amount];
  if (count === 2) {
    if (keys[0] < keys[1]) {
      return allocateExactPair(amount, weights[0], weights[1]);
    }
    const [p1, p0] = allocateExactPair(amount, weights[1], weights[0]);
    return [p0, p1];
  }

  if (total === ZERO) {
    const countBi = BigInt(count);
    const base = amount / countBi;
    const extra = Number(amount % countBi);
    const parts = new Array<bigint>(count).fill(base);
    if (extra > 0) {
      const indexes = new Array<number>(count);
      for (let i = 0; i < count; i += 1) indexes[i] = i;
      indexes.sort((left, right) => compareKeys(keys[left], keys[right]));
      for (let i = 0; i < extra; i += 1) {
        parts[indexes[i]] += ONE;
      }
    }
    return parts;
  }

  const parts = new Array<bigint>(count);
  let allocated = ZERO;

  // Fast path: when total fits in int32, every remainder (< total) fits in Int32Array for fast sorting.
  if (total <= INT32_MAX) {
    const remainders = new Int32Array(count);
    if (amount * maxWeight <= MAX_SAFE_INT_BI) {
      const amountNum = Number(amount);
      const totalNum = Number(total);
      let allocatedNum = 0;
      for (let i = 0; i < count; i += 1) {
        const wNum = Number(weights[i]);
        const prod = amountNum * wNum;
        const part = Math.floor(prod / totalNum);
        parts[i] = BigInt(part);
        remainders[i] = prod - part * totalNum;
        allocatedNum += part;
      }
      const leftover = amountNum - allocatedNum;
      if (leftover > 0) {
        const indexes = new Array<number>(count);
        for (let i = 0; i < count; i += 1) indexes[i] = i;
        indexes.sort((left, right) => {
          const diff = remainders[right] - remainders[left];
          if (diff !== 0) return diff;
          return compareKeys(keys[left], keys[right]);
        });
        for (let i = 0; i < leftover; i += 1) {
          parts[indexes[i]] += ONE;
        }
      }
      return parts;
    }

    for (let i = 0; i < count; i += 1) {
      const prod = amount * weights[i];
      const part = prod / total;
      parts[i] = part;
      remainders[i] = Number(prod - part * total);
      allocated += part;
    }
    const leftover = Number(amount - allocated);
    if (leftover > 0) {
      const indexes = new Array<number>(count);
      for (let i = 0; i < count; i += 1) indexes[i] = i;
      indexes.sort((left, right) => {
        const diff = remainders[right] - remainders[left];
        if (diff !== 0) return diff;
        return compareKeys(keys[left], keys[right]);
      });
      for (let i = 0; i < leftover; i += 1) {
        parts[indexes[i]] += ONE;
      }
    }
    return parts;
  }

  const remainders = new Array<bigint>(count);
  for (let i = 0; i < count; i += 1) {
    const prod = amount * weights[i];
    const part = prod / total;
    parts[i] = part;
    remainders[i] = prod - part * total;
    allocated += part;
  }
  const leftover = Number(amount - allocated);
  if (leftover > 0) {
    const indexes = new Array<number>(count);
    for (let i = 0; i < count; i += 1) indexes[i] = i;
    indexes.sort((left, right) => {
      if (remainders[left] !== remainders[right]) {
        return remainders[left] > remainders[right] ? -1 : 1;
      }
      return compareKeys(keys[left], keys[right]);
    });
    for (let i = 0; i < leftover; i += 1) {
      parts[indexes[i]] += ONE;
    }
  }
  return parts;
}

/**
 * Variante interne lorsque les clés sont déjà garanties uniques et les poids >= 0
 * (lignes déjà validées par `normalizeEstimateV3Input`).
 */
export function allocateExactTrusted(
  amount: bigint,
  keys: readonly string[],
  weights: readonly bigint[]
): bigint[] {
  if (amount < ZERO) throw new Error("ESTIMATE_V3_ALLOCATION_NEGATIVE_AMOUNT");
  const count = keys.length;
  if (amount === ZERO) return new Array<bigint>(count).fill(ZERO);
  if (count === 0) throw new Error("ESTIMATE_V3_ALLOCATION_WITHOUT_ENTRY");
  let total = ZERO;
  let maxWeight = ZERO;
  for (let i = 0; i < count; i += 1) {
    const w = weights[i];
    if (w < ZERO) throw new Error("ESTIMATE_V3_ALLOCATION_NEGATIVE_WEIGHT");
    total += w;
    if (w > maxWeight) maxWeight = w;
  }
  return allocateCore(amount, keys, weights, total, maxWeight);
}

export function allocateExact(amount: bigint, entries: readonly AllocationEntry[]): bigint[] {
  if (amount < ZERO) throw new Error("ESTIMATE_V3_ALLOCATION_NEGATIVE_AMOUNT");
  const count = entries.length;
  const seenKeys = new Set<string>();
  const keys = new Array<string>(count);
  const weights = new Array<bigint>(count);
  let total = ZERO;
  let maxWeight = ZERO;
  for (let i = 0; i < count; i += 1) {
    const entry = entries[i];
    if (entry.weight < ZERO) throw new Error("ESTIMATE_V3_ALLOCATION_NEGATIVE_WEIGHT");
    if (seenKeys.has(entry.key)) throw new Error("ESTIMATE_V3_ALLOCATION_DUPLICATE_KEY");
    seenKeys.add(entry.key);
    keys[i] = entry.key;
    weights[i] = entry.weight;
    total += entry.weight;
    if (entry.weight > maxWeight) maxWeight = entry.weight;
  }
  if (amount === ZERO) return new Array<bigint>(count).fill(ZERO);
  if (count === 0) throw new Error("ESTIMATE_V3_ALLOCATION_WITHOUT_ENTRY");
  return allocateCore(amount, keys, weights, total, maxWeight);
}

/** Même répartition, poids décimaux ramenés à une échelle commune (rapports inchangés). */
export function allocateExactByDecimal(
  amount: bigint,
  entries: readonly { readonly key: string; readonly weight: Decimal }[]
): bigint[] {
  let scale = 0;
  for (let i = 0; i < entries.length; i += 1) {
    if (entries[i].weight.scale > scale) scale = entries[i].weight.scale;
  }
  const scaled = new Array<AllocationEntry>(entries.length);
  for (let i = 0; i < entries.length; i += 1) {
    scaled[i] = { key: entries[i].key, weight: unitsAtScale(entries[i].weight, scale) };
  }
  return allocateExact(amount, scaled);
}
