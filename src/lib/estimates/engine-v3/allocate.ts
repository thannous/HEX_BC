/**
 * Lot 2, sous-lot 2.4 - répartition exacte au plus grand reste (conception D13).
 *
 * part_i = ⌊A·w_i / W⌋ ; les unités restantes vont aux plus grands restes A·w_i mod W, ex aequo
 * départagés par clé croissante (ordre lexical : uuid en minuscules = ordre `uuid` PostgreSQL ;
 * composantes de ligne `fo` < `mo`, `atelier` < `chantier`). Si W = 0 : parts égales, le reste
 * par clé croissante. Le résultat, rendu dans l'ordre d'entrée, ne dépend pas de cet ordre.
 * Nouvelle fonction : `allocateProRata` (`estimate-allocation.ts`) sert aux documents du moteur historique.
 */
import {
  type Decimal,
  exactFloorDiv,
  INT32_MAX,
  MAX_EXACT_SAFE,
  ONE,
  pow10,
  TWO,
  unitsAtScale,
  ZERO,
} from "@/lib/estimates/engine-v3/decimal";

export type AllocationEntry = { readonly key: string; readonly weight: bigint };

const MAX_EXACT_SAFE_BI = BigInt(MAX_EXACT_SAFE);

/** Sortie réutilisable (zéro allocation) de `allocateExactPairNum`. */
export const ALLOCATED_PAIR = { a: 0, b: 0 };

function compareKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Partitionne `indexes` en place (`O(N)` moyen, pivot médiane de 3) de sorte que `indexes[0..k-1]`
 * contienne exactement les `k` plus petites clés (ordre lexical strict).
 */
function quickselectByKeyInt32(
  indexes: Int32Array,
  keys: readonly string[],
  k: number
): void {
  const n = indexes.length;
  if (k <= 0 || k >= n) return;
  let left = 0;
  let right = n - 1;
  while (left < right) {
    const mid = (left + right) >>> 1;
    let pIdx = mid;
    const kA = keys[indexes[left]];
    const kB = keys[indexes[mid]];
    const kC = keys[indexes[right]];
    const ab = kA < kB;
    const bc = kB < kC;
    const ac = kA < kC;
    if (ab !== bc) {
      pIdx = ab === ac ? right : left;
    }
    const pivot = indexes[pIdx];
    const pivotKey = keys[pivot];
    indexes[pIdx] = indexes[right];
    indexes[right] = pivot;

    let store = left;
    for (let i = left; i < right; i += 1) {
      const idx = indexes[i];
      if (keys[idx] < pivotKey) {
        if (i !== store) {
          indexes[i] = indexes[store];
          indexes[store] = idx;
        }
        store += 1;
      }
    }
    indexes[right] = indexes[store];
    indexes[store] = pivot;

    if (store === k || store === k - 1) return;
    if (store < k) {
      left = store + 1;
    } else {
      right = store - 1;
    }
  }
}

/**
 * Partitionne `indexes` en place (`O(N)` moyen, pivot médiane de 3) de sorte que `indexes[0..k-1]`
 * contienne exactement les `k` gagnants selon `(remainder desc, key asc)`. Les clés étant uniques,
 * l'ordre est strictement total (aucun élément égal au pivot).
 */
function quickselectTopKInt32(
  indexes: Int32Array,
  remainders: Int32Array,
  keys: readonly string[],
  k: number
): void {
  const n = indexes.length;
  if (k <= 0 || k >= n) return;
  let left = 0;
  let right = n - 1;
  while (left < right) {
    const mid = (left + right) >>> 1;
    let pIdx = mid;
    const a = indexes[left];
    const b = indexes[mid];
    const c = indexes[right];
    const rA = remainders[a];
    const rB = remainders[b];
    const rC = remainders[c];
    const ab = rA !== rB ? rA > rB : keys[a] < keys[b];
    const bc = rB !== rC ? rB > rC : keys[b] < keys[c];
    const ac = rA !== rC ? rA > rC : keys[a] < keys[c];
    if (ab !== bc) {
      pIdx = ab === ac ? right : left;
    }
    const pivot = indexes[pIdx];
    const pivotRem = remainders[pivot];
    const pivotKey = keys[pivot];
    indexes[pIdx] = indexes[right];
    indexes[right] = pivot;

    let store = left;
    for (let i = left; i < right; i += 1) {
      const idx = indexes[i];
      const rem = remainders[idx];
      if (rem > pivotRem || (rem === pivotRem && keys[idx] < pivotKey)) {
        if (i !== store) {
          indexes[i] = indexes[store];
          indexes[store] = idx;
        }
        store += 1;
      }
    }
    indexes[right] = indexes[store];
    indexes[store] = pivot;

    if (store === k || store === k - 1) return;
    if (store < k) {
      left = store + 1;
    } else {
      right = store - 1;
    }
  }
}

/**
 * Répartition exacte à 2 entrées (`key0 < key1`) en `number` exact sans allocation,
 * résultat écrit dans `ALLOCATED_PAIR.a` et `ALLOCATED_PAIR.b`.
 * Préconditions : `0 <= amount <= INT32_MAX`, `0 <= w0, w1 < MAX_EXACT_SAFE`, `w0 + w1 < MAX_EXACT_SAFE`.
 */
export function allocateExactPairNum(amount: number, w0: number, w1: number): void {
  if (amount === 0) {
    ALLOCATED_PAIR.a = 0;
    ALLOCATED_PAIR.b = 0;
    return;
  }
  if (w0 === 0 && w1 === 0) {
    const half = Math.floor(amount / 2);
    ALLOCATED_PAIR.a = amount - half;
    ALLOCATED_PAIR.b = half;
    return;
  }
  if (w0 === 0) {
    ALLOCATED_PAIR.a = 0;
    ALLOCATED_PAIR.b = amount;
    return;
  }
  if (w1 === 0) {
    ALLOCATED_PAIR.a = amount;
    ALLOCATED_PAIR.b = 0;
    return;
  }
  let u0 = w0;
  let u1 = w1;
  if (amount * u0 >= MAX_EXACT_SAFE) {
    while (u0 >= 1000 && u1 >= 1000 && u0 % 1000 === 0 && u1 % 1000 === 0) {
      u0 /= 1000;
      u1 /= 1000;
    }
    while (u0 >= 10 && u1 >= 10 && u0 % 10 === 0 && u1 % 10 === 0) {
      u0 /= 10;
      u1 /= 10;
    }
  }
  const total = u0 + u1;
  const num0 = amount * u0;
  if (num0 < MAX_EXACT_SAFE && total < MAX_EXACT_SAFE) {
    const p0 = exactFloorDiv(num0, total);
    const r0 = num0 - p0 * total;
    const part0 = r0 !== 0 && r0 * 2 >= total ? p0 + 1 : p0;
    ALLOCATED_PAIR.a = part0;
    ALLOCATED_PAIR.b = amount - part0;
    return;
  }
  const [p0Bi, p1Bi] = allocateExactPair(BigInt(amount), BigInt(u0), BigInt(u1));
  ALLOCATED_PAIR.a = Number(p0Bi);
  ALLOCATED_PAIR.b = Number(p1Bi);
}

/**
 * Répartition exacte en `Int32Array` pour les lignes déjà validées (`0 <= amount, total <= INT32_MAX`,
 * clés uniques). Zéro `BigInt` sur le chemin nominal, `O(N)` via Quickselect.
 */
export function allocateExactInt32(
  amount: number,
  keys: readonly string[],
  weights: Int32Array,
  count: number,
  total: number,
  maxWeight: number
): Int32Array {
  const parts = new Int32Array(count);
  if (amount === 0) return parts;
  if (count === 1) {
    parts[0] = amount;
    return parts;
  }
  if (count === 2) {
    if (keys[0] < keys[1]) {
      allocateExactPairNum(amount, weights[0], weights[1]);
      parts[0] = ALLOCATED_PAIR.a;
      parts[1] = ALLOCATED_PAIR.b;
    } else {
      allocateExactPairNum(amount, weights[1], weights[0]);
      parts[0] = ALLOCATED_PAIR.b;
      parts[1] = ALLOCATED_PAIR.a;
    }
    return parts;
  }
  if (total === 0) {
    const base = Math.floor(amount / count);
    const extra = amount - base * count;
    if (base > 0) parts.fill(base);
    if (extra > 0) {
      const indexes = new Int32Array(count);
      for (let i = 0; i < count; i += 1) indexes[i] = i;
      quickselectByKeyInt32(indexes, keys, extra);
      for (let i = 0; i < extra; i += 1) {
        parts[indexes[i]] += 1;
      }
    }
    return parts;
  }

  const remainders = new Int32Array(count);
  let allocated = 0;
  if (amount * maxWeight < MAX_EXACT_SAFE) {
    for (let i = 0; i < count; i += 1) {
      const prod = amount * weights[i];
      const part = exactFloorDiv(prod, total);
      parts[i] = part;
      remainders[i] = prod - part * total;
      allocated += part;
    }
  } else {
    const amountBi = BigInt(amount);
    const totalBi = BigInt(total);
    for (let i = 0; i < count; i += 1) {
      const prod = amountBi * BigInt(weights[i]);
      const partBi = prod / totalBi;
      const part = Number(partBi);
      parts[i] = part;
      remainders[i] = Number(prod - partBi * totalBi);
      allocated += part;
    }
  }

  const leftover = amount - allocated;
  if (leftover > 0) {
    const indexes = new Int32Array(count);
    for (let i = 0; i < count; i += 1) indexes[i] = i;
    quickselectTopKInt32(indexes, remainders, keys, leftover);
    for (let i = 0; i < leftover; i += 1) {
      parts[indexes[i]] += 1;
    }
  }
  return parts;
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
      const indexes = new Int32Array(count);
      for (let i = 0; i < count; i += 1) indexes[i] = i;
      quickselectByKeyInt32(indexes, keys, extra);
      for (let i = 0; i < extra; i += 1) {
        parts[indexes[i]] += ONE;
      }
    }
    return parts;
  }

  const parts = new Array<bigint>(count);
  let allocated = ZERO;

  // Fast path: when total fits in int32, every remainder (< total) fits in Int32Array for O(N) Quickselect.
  if (total <= INT32_MAX) {
    const remainders = new Int32Array(count);
    if (amount * maxWeight < MAX_EXACT_SAFE_BI) {
      const amountNum = Number(amount);
      const totalNum = Number(total);
      let allocatedNum = 0;
      for (let i = 0; i < count; i += 1) {
        const wNum = Number(weights[i]);
        const prod = amountNum * wNum;
        const part = exactFloorDiv(prod, totalNum);
        parts[i] = BigInt(part);
        remainders[i] = prod - part * totalNum;
        allocatedNum += part;
      }
      const leftover = amountNum - allocatedNum;
      if (leftover > 0) {
        const indexes = new Int32Array(count);
        for (let i = 0; i < count; i += 1) indexes[i] = i;
        quickselectTopKInt32(indexes, remainders, keys, leftover);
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
      const indexes = new Int32Array(count);
      for (let i = 0; i < count; i += 1) indexes[i] = i;
      quickselectTopKInt32(indexes, remainders, keys, leftover);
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
