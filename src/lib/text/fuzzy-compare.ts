/**
 * Comparable form of a free-text label: accent-free, lowercase, punctuation
 * turned into single spaces. Used before measuring how close two labels are.
 */
export function normalizeCompareText(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

let levenshteinBuffer = new Int32Array(256);

function getLevenshteinRow(minLength: number): Int32Array {
  if (levenshteinBuffer.length < minLength) {
    let nextLength = levenshteinBuffer.length * 2;
    while (nextLength < minLength) nextLength *= 2;
    levenshteinBuffer = new Int32Array(nextLength);
  }
  return levenshteinBuffer;
}

const BAND_INF = 0x3fffffff;

/**
 * Edit distance (insertions, deletions, substitutions) between two strings.
 * When `maxDistance` is supplied, uses Ukkonen banded DP with early exit and
 * returns `maxDistance + 1` whenever the true distance exceeds `maxDistance`.
 */
export function levenshteinDistance(
  left: string,
  right: string,
  maxDistance?: number
): number {
  if (left === right) return 0;

  let a = left;
  let b = right;
  if (a.length < b.length) {
    a = right;
    b = left;
  }

  let aEnd = a.length;
  let bEnd = b.length;
  if (bEnd === 0) {
    return maxDistance !== undefined && aEnd > maxDistance ? maxDistance + 1 : aEnd;
  }

  if (maxDistance !== undefined) {
    if (maxDistance <= 0) return 1;
    if (aEnd - bEnd > maxDistance) return maxDistance + 1;
  }

  // Strip common prefix and suffix to shrink the DP matrix.
  let start = 0;
  while (start < bEnd && a.charCodeAt(start) === b.charCodeAt(start)) {
    start += 1;
  }
  while (bEnd > start && a.charCodeAt(aEnd - 1) === b.charCodeAt(bEnd - 1)) {
    aEnd -= 1;
    bEnd -= 1;
  }

  const aLen = aEnd - start;
  const bLen = bEnd - start;
  if (bLen === 0) {
    return maxDistance !== undefined && aLen > maxDistance ? maxDistance + 1 : aLen;
  }

  const row = getLevenshteinRow(bLen + 1);

  if (maxDistance !== undefined && maxDistance < bLen) {
    const limit = maxDistance;
    if (aLen - bLen > limit) return limit + 1;

    const initEnd = bLen < limit ? bLen : limit;
    for (let j = 0; j <= initEnd; j += 1) {
      row[j] = j;
    }

    for (let i = 1; i <= aLen; i += 1) {
      const aChar = a.charCodeAt(start + i - 1);
      const jStart = i > limit ? i - limit : 1;
      const jEnd = i + limit < bLen ? i + limit : bLen;

      let previous: number;
      if (jStart === 1) {
        previous = i - 1;
        row[0] = i;
      } else {
        previous = row[jStart - 1]!;
        row[jStart - 1] = BAND_INF;
      }
      if (i + limit <= bLen) {
        row[jEnd] = BAND_INF;
      }

      let rowMin = BAND_INF;
      for (let j = jStart; j <= jEnd; j += 1) {
        const temp = row[j]!;
        const substitutionCost = aChar === b.charCodeAt(start + j - 1) ? 0 : 1;
        let best = previous + substitutionCost;
        const del = temp + 1;
        if (del < best) best = del;
        const ins = row[j - 1]! + 1;
        if (ins < best) best = ins;
        row[j] = best;
        if (best < rowMin) rowMin = best;
        previous = temp;
      }

      if (rowMin > limit) return limit + 1;
    }

    const result = row[bLen]!;
    return result <= limit ? result : limit + 1;
  }

  for (let j = 0; j <= bLen; j += 1) {
    row[j] = j;
  }

  for (let i = 1; i <= aLen; i += 1) {
    const aChar = a.charCodeAt(start + i - 1);
    let previous = i - 1;
    row[0] = i;

    for (let j = 1; j <= bLen; j += 1) {
      const temp = row[j]!;
      const substitutionCost = aChar === b.charCodeAt(start + j - 1) ? 0 : 1;
      let best = previous + substitutionCost;
      const del = temp + 1;
      if (del < best) best = del;
      const ins = row[j - 1]! + 1;
      if (ins < best) best = ins;
      row[j] = best;
      previous = temp;
    }
  }

  const result = row[bLen]!;
  return maxDistance !== undefined && result > maxDistance ? maxDistance + 1 : result;
}
