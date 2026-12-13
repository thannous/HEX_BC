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

// A small sample only selects the algorithm, never which pairs are eligible.
function frequentSmallEdits(bases: string[], others: string[]) {
  let matches = 0;
  for (let i = 0; i < 8; i++) {
    const edits = prepareLabelDistance(bases[Math.floor(i * bases.length / 8)]);
    if (others.some(other => edits(other, 1) <= 1) && ++matches >= 2) return true;
  }
  return false;
}

export function commonLabelPrefix(bases: ReadonlyMap<string, unknown>, others: string[]) {
  // A common prefix contributes no edits. A deletion in a run crossing
  // the boundary can be placed at its first remaining character.
  if (!others.length || !bases.size) return 0;
  let first = others[0].length;
  for (const token of [...bases.keys(), ...others]) {
    let i = 0;
    while (i < first && token[i] === others[0][i]) i++;
    first = i;
    if (!first) break;
  }
  return first;
}

// Immediate neighbours for a batch of edited designations. Dropping one
// character from the longer word catches insertions. Dropping one character
// at the same offset on both sides catches substitutions. Only one offset's
// index is live at a time.
export function oneEditLabels(bases: ReadonlyMap<string, unknown>, others: string[], first: number) {
  // Avoid the index on small comparisons, distant labels and the long
  // archived designations whose scores require the original tie handling.
  if (Math.min(bases.size, others.length) < 192) return;
  const tokens = [...bases.keys()];
  if (tokens.some(t => t.length > 96) || others.some(t => t.length > 96)
    || !frequentSmallEdits(tokens, others)) return;
  const found = new Map<string, number[]>();
  const byToken = new Map(others.map((token, i) => [token, i]));
  const add = (base: string, index: number) => {
    const list = found.get(base);
    if (list) list.push(index);
    else found.set(base, [index]);
  };
  let longest = 0;
  for (const token of tokens) {
    longest = Math.max(longest, token.length);
    const exact = byToken.get(token);
    if (exact !== undefined) add(token, exact);
  }
  for (let pos = first; pos <= longest; pos++) {
    const shortened = new Map<string, number | number[]>();
    for (let i = 0; i < others.length; i++) {
      const token = others[i];
      if (pos >= token.length) continue;
      const key = token.slice(0, pos) + token.slice(pos + 1);
      const group = shortened.get(key);
      if (group === undefined) shortened.set(key, i);
      else if (typeof group === "number") shortened.set(key, [group, i]);
      else group.push(i);
      if ((pos === first || token[pos] !== token[pos - 1]) && bases.has(key)) add(key, i);
    }
    for (const token of tokens) {
      if (pos >= token.length) continue;
      const key = token.slice(0, pos) + token.slice(pos + 1);
      const match = byToken.get(key);
      if (match !== undefined && (pos === first || token[pos] !== token[pos - 1])) add(token, match);
      const group = shortened.get(key);
      if (typeof group === "number") {
        if (token !== others[group]) add(token, group);
      } else if (group) for (const i of group) if (token !== others[i]) add(token, i);
    }
  }
  for (const list of found.values()) list.sort((a, b) => a - b);
  return found;
}

// Count up to two occurrences per bucket. Characters sharing the low five
// bits collide, so this may underestimate the edits but never overestimate.
// This uses the same UTF-16 code units as the exact distance.
export function labelCounts(text: string) {
  let once = 0, twice = 0;
  for (let i = 0; i < text.length; i++) {
    const bit = 1 << (text.charCodeAt(i) & 31);
    twice |= once & bit;
    once |= bit;
  }
  return { once, twice, length: text.length };
}

type Counts = ReturnType<typeof labelCounts>;

function countBits(bits: number) {
  // Sum the bits within pairs, nibbles, then bytes and add the four bytes.
  bits -= (bits >>> 1) & 0x55555555;
  bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
  return (((bits + (bits >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// Each surplus occurrence requires a deletion or substitution. If the
// target is longer, the required net insertions are additional edits.
function minimumEdits(from: Counts, to: Counts) {
  return countBits(from.once & ~to.once) + countBits(from.twice & ~to.twice) + Math.max(0, to.length - from.length);
}

export function mayMatchLabels(a: Counts, b: Counts, limit: number) {
  return minimumEdits(a, b) <= limit && minimumEdits(b, a) <= limit;
}
