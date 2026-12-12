import { levenshteinDistance } from "@/lib/text/fuzzy-compare";

/**
 * Prepare one label for repeated comparisons. Myers' bit-vector algorithm updates
 * the edit-distance column using one or two 32-bit words. For longer labels (or
 * non-ASCII patterns) use the ordinary bounded Levenshtein implementation.
 * Only distances within the caller's bound are significant.
 */
export function prepareLabelDistance(pattern: string) {
  const size = pattern.length;
  if (!size || size > 64 || /[^a-z0-9 ]/.test(pattern)) {
    return (text: string, limit: number) => levenshteinDistance(pattern, text, limit);
  }
  if (size > 32) return prepareLongLabel(pattern);
  const masks = new Int32Array(128);
  for (let i = 0; i < size; i++) masks[pattern.charCodeAt(i)] |= 1 << i;
  const last = 1 << (size - 1);
  return (text: string, limit: number) => {
    if (text === pattern) return 0;
    if (Math.abs(size - text.length) > limit) return limit + 1;
    let positive = -1;
    let negative = 0;
    let distance = size;
    for (let i = 0; i < text.length; i++) {
      const equal = masks[text.charCodeAt(i)] ?? 0;
      const vertical = equal | negative;
      const horizontal = (((equal & positive) + positive) ^ positive) | equal;
      const add = negative | ~(horizontal | positive);
      const subtract = positive & horizontal;
      if (add & last) distance++;
      if (subtract & last) distance--;
      positive = (subtract << 1) | ~(vertical | (add << 1) | 1);
      negative = ((add << 1) | 1) & vertical;
    }
    return distance > limit ? limit + 1 : distance;
  };
}

function prepareLongLabel(pattern: string) {
  const size = pattern.length;
  const low = new Int32Array(128);
  const high = new Int32Array(128);
  for (let i = 0; i < 32; i++) low[pattern.charCodeAt(i)] |= 1 << i;
  for (let i = 32; i < size; i++) high[pattern.charCodeAt(i)] |= 1 << (i - 32);
  const last = 1 << (size - 33);
  return (text: string, limit: number) => {
    if (text === pattern) return 0;
    if (Math.abs(size - text.length) > limit) return limit + 1;
    let posLow = -1, posHigh = -1;
    let negLow = 0, negHigh = 0;
    let distance = size;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      const eqLow = low[code] ?? 0;
      const eqHigh = high[code] ?? 0;
      const vLow = eqLow | negLow;
      const vHigh = eqHigh | negHigh;
      // The unsigned low sum is exact in a JS number, including its carry.
      const sum = ((eqLow & posLow) >>> 0) + (posLow >>> 0);
      const carry = sum >= 0x100000000 ? 1 : 0;
      const hLow = (sum ^ posLow) | eqLow;
      const hHigh = (((eqHigh & posHigh) + posHigh + carry) ^ posHigh) | eqHigh;
      const addLow = negLow | ~(hLow | posLow);
      const subLow = posLow & hLow;
      const addHigh = negHigh | ~(hHigh | posHigh);
      const subHigh = posHigh & hHigh;
      if (addHigh & last) distance++;
      if (subHigh & last) distance--;
      const shifted = (addHigh << 1) | (addLow >>> 31);
      posHigh = (subHigh << 1) | (subLow >>> 31) | ~(vHigh | shifted);
      negHigh = shifted & vHigh;
      posLow = (subLow << 1) | ~(vLow | (addLow << 1) | 1);
      negLow = ((addLow << 1) | 1) & vLow;
    }
    return distance > limit ? limit + 1 : distance;
  };
}
