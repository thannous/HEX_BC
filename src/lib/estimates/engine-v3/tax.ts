/**
 * Lot 2, sous-lot 2.4 - TVA par taux sur la base nette (conception §4, étape 10 ; D8).
 *
 * base_r = Σ des nets des lignes chiffrées au taux r ; T_r = ⌈base_r × r / 10 000⌋ (0 en
 * autoliquidation) ; TVA de ligne = répartition exacte de T_r selon les nets du groupe. Le
 * récapitulatif a une ligne par taux distinct des lignes chiffrées, par taux croissant.
 */
import { allocateExactInt32 } from "@/lib/estimates/engine-v3/allocate";
import { exactFloorDiv } from "@/lib/estimates/engine-v3/decimal";

export type V3TaxGroupNum = { rateBp: number; base: number; tax: number };

/**
 * Variante `Int32Array` zéro-BigInt pour le chemin rapide du moteur v3 :
 * `base <= INT32_MAX` et `rateBp <= 10 000` garantissent `base * rateBp + 5000 <= 2.15e13 < 4e15`.
 */
export function computeTaxByRateInt32(
  keys: readonly string[],
  pricedFlags: Uint8Array,
  rateBps: Int32Array,
  nets: Int32Array,
  count: number,
  reverseCharge: boolean
): { groups: V3TaxGroupNum[]; lineTax: Int32Array } {
  if (count === 0) return { groups: [], lineTax: new Int32Array(0) };

  let firstRate = -1;
  let singleRate = true;
  let pricedCount = 0;
  let singleBase = 0;
  let singleMaxNet = 0;
  for (let i = 0; i < count; i += 1) {
    if (pricedFlags[i] === 0) continue;
    const rate = rateBps[i];
    if (firstRate < 0) {
      firstRate = rate;
    } else if (rate !== firstRate) {
      singleRate = false;
      break;
    }
    pricedCount += 1;
    const net = nets[i];
    singleBase += net;
    if (net > singleMaxNet) singleMaxNet = net;
  }

  if (firstRate < 0) return { groups: [], lineTax: new Int32Array(count) };

  if (singleRate) {
    const tax = reverseCharge ? 0 : exactFloorDiv(singleBase * firstRate + 5000, 10000);
    if (tax === 0) {
      return { groups: [{ rateBp: firstRate, base: singleBase, tax: 0 }], lineTax: new Int32Array(count) };
    }
    if (pricedCount === count) {
      const lineTax = allocateExactInt32(tax, keys, nets, count, singleBase, singleMaxNet);
      return { groups: [{ rateBp: firstRate, base: singleBase, tax }], lineTax };
    }
    const lineTax = new Int32Array(count);
    const groupKeys = new Array<string>(pricedCount);
    const groupWeights = new Int32Array(pricedCount);
    const groupIndexes = new Int32Array(pricedCount);
    let pos = 0;
    for (let i = 0; i < count; i += 1) {
      if (pricedFlags[i] === 0) continue;
      groupKeys[pos] = keys[i];
      groupWeights[pos] = nets[i];
      groupIndexes[pos] = i;
      pos += 1;
    }
    const parts = allocateExactInt32(tax, groupKeys, groupWeights, pricedCount, singleBase, singleMaxNet);
    for (let i = 0; i < pricedCount; i += 1) {
      lineTax[groupIndexes[i]] = parts[i];
    }
    return { groups: [{ rateBp: firstRate, base: singleBase, tax }], lineTax };
  }

  const lineTax = new Int32Array(count);
  const indexesByRate = new Map<number, number[]>();
  for (let i = 0; i < count; i += 1) {
    if (pricedFlags[i] === 0) continue;
    const rate = rateBps[i];
    let indexes = indexesByRate.get(rate);
    if (!indexes) {
      indexes = [];
      indexesByRate.set(rate, indexes);
    }
    indexes.push(i);
  }
  const rates = [...indexesByRate.keys()].sort((left, right) => left - right);
  const groups = new Array<V3TaxGroupNum>(rates.length);
  for (let r = 0; r < rates.length; r += 1) {
    const rateBp = rates[r];
    const indexes = indexesByRate.get(rateBp)!;
    const groupSize = indexes.length;
    let base = 0;
    let maxNet = 0;
    for (let i = 0; i < groupSize; i += 1) {
      const net = nets[indexes[i]];
      base += net;
      if (net > maxNet) maxNet = net;
    }
    const tax = reverseCharge ? 0 : exactFloorDiv(base * rateBp + 5000, 10000);
    if (tax > 0) {
      const groupKeys = new Array<string>(groupSize);
      const groupWeights = new Int32Array(groupSize);
      for (let i = 0; i < groupSize; i += 1) {
        const lineIdx = indexes[i];
        groupKeys[i] = keys[lineIdx];
        groupWeights[i] = nets[lineIdx];
      }
      const parts = allocateExactInt32(tax, groupKeys, groupWeights, groupSize, base, maxNet);
      for (let i = 0; i < groupSize; i += 1) {
        lineTax[indexes[i]] = parts[i];
      }
    }
    groups[r] = { rateBp, base, tax };
  }
  return { groups, lineTax };
}
