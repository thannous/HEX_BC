import type { indexRasterPage, RasterPage } from "./count-marks-symbol-bits";
import { boxArea, type Box } from "./vectors/geometry";

export type SymbolOccurrence = { box: Box; x: number; y: number; confidence: number };

export function collapseSymbolOccurrences<T extends SymbolOccurrence>(hits: T[], separate?: (a: T, b: T) => boolean) {
  const found: T[] = [];
  for (const hit of hits.sort((a, b) => b.confidence - a.confidence)) {
    const { box } = hit;
    const spans = (value: Box) => Math.min(value.x1 - value.x0, value.y1 - value.y0);
    if (found.some((other) => {
      const overlapX = Math.min(box.x1, other.box.x1) - Math.max(box.x0, other.box.x0);
      if (overlapX <= 0) return false;
      const overlapY = Math.min(box.y1, other.box.y1) - Math.max(box.y0, other.box.y0);
      if (overlapY <= 0) return false;
      const area = Math.min(boxArea(box), boxArea(other.box));
      return area > 0 && overlapX * overlapY >= area * 0.55
        && Math.hypot(hit.x - other.x, hit.y - other.y) <= 0.42 * Math.min(spans(box), spans(other.box))
        && !separate?.(hit, other);
    })) continue;
    found.push(hit);
  }
  return found;
}

// An excluded copy must not reappear as an approximation shifted just
// across a boundary. Two bits per origin on affected rows only, one
// for exact copies and the other for noisy copies. Neither
// takes a place in the page's result or candidate budget.
export type ExcludedOrigins = {
  width: number; height: number; rows: Array<Uint32Array | undefined>;
  score?: (x: number, y: number) => number;
};

function nearExcluded({ rows, width, height }: ExcludedOrigins, b: Box, suppress: (box: Box, noisy: boolean) => boolean) {
  const firstWord = Math.max(0, b.x0 - width + 1) >>> 5;
  for (let y = Math.max(0, b.y0 - height + 1); y < b.y1 && y < rows.length; y++) {
    const row = rows[y];
    if (!row) continue;
    for (let k = firstWord; k * 32 < b.x1; k++) {
      const perfect = row[2 * k];
      let mask = perfect | row[2 * k + 1];
      while (mask) {
        const bit = mask & -mask;
        const x = k * 32 + 31 - Math.clz32(bit);
        if (suppress({ x0: x, y0: y, x1: x + width, y1: y + height }, !(perfect & bit))) return true;
        mask &= mask - 1;
      }
    }
  }
  return false;
}

// Only a full-size, pixel-checked copy can absorb a shifted match or a
// smaller crop. Unrelated approximations retain their usual distance test.
export function prepareCompleteSymbols<T extends SymbolOccurrence>(exact: T[], anchored: T[],
  countInk: ReturnType<typeof indexRasterPage>["countInk"], page: Pick<RasterPage, "width" | "height">, expired: () => boolean,
  exclusions: ExcludedOrigins[] = [], template?: { width: number; height: number; ink: Uint8Array }) {
  if (!exact.length && !anchored.length && !exclusions.length) return (found: T[]) => found;
  const preferred: T[] = [];
  let confirmedExact = 0;
  let work = 0, stopped = false;
  function interrupted() {
    if (!stopped && work++ % 32 === 0) stopped = expired();
    return stopped;
  }
  const complete = exact.concat(anchored);
  // In a repeating symbol the last stripe can coincide with a pipe
  // running beyond both ends of a side. For the same pixel score,
  // prefer an alignment that doesn't cut that line out of the page.
  function clipsLine({ x0, y0, x1, y1 }: Box) {
    const w = x1 - x0 + 2, h = y1 - y0 + 2;
    return (y0 > 0 && y1 < page.height &&
      (countInk(x0, y0 - 1, 1, h) === h || countInk(x1 - 1, y0 - 1, 1, h) === h)) ||
      (x0 > 0 && x1 < page.width &&
      (countInk(x0 - 1, y0, w, 1) === w || countInk(x0 - 1, y1 - 1, w, 1) === w));
  }
  function byFit(candidates: T[]) {
    if (candidates.length < 2) return candidates;
    return candidates.map(hit => ({ hit, cut: Number(clipsLine(hit.box)) }))
      .sort((a, b) => b.hit.confidence - a.hit.confidence || a.cut - b.cut)
      .map(entry => entry.hit);
  }
  // A noisy copy can lack one pixel. Require two pixels unique to
  // each placement inside the overlap, plus visible space between
  // corresponding strokes. A single thick line can fit both origins.
  const repeating = new Set<number>();
  function distinct(a: Box, b: Box) {
    if (!template) return false;
    const { width, height, ink } = template;
    const dx = a.x0 - b.x0, dy = a.y0 - b.y0;
    const xGap = Math.abs(dx) - 1, yGap = Math.abs(dy) - 1;
    if (xGap <= 0 && yGap <= 0) return false;
    // Ignore the endpoints. A missing pixel there is not a gap.
    const w = Math.max(1, xGap), h = Math.max(1, yGap);
    const x0 = Math.min(a.x0, b.x0) + Number(xGap > 0);
    const y0 = Math.min(a.y0, b.y0) + Number(yGap > 0);
    // Only overlapping placements reach this point, so |dx| < width.
    const key = dy * 2 * width + dx;
    if (repeating.has(key)) return false;
    let left = 0, right = 0, openLeft = 0, openRight = 0;
    const shift = dy * width + dx;
    const endX = Math.min(width, width - dx), endY = Math.min(height, height - dy);
    for (let y = Math.max(0, -dy); y < endY; y++) {
      for (let x = Math.max(0, -dx); x < endX; x++) {
        const i = y * width + x;
        if (ink[i] === ink[i + shift]) continue;
        const px = x0 + x + (ink[i] ? 0 : dx), py = y0 + y + (ink[i] ? 0 : dy);
        const gap = countInk(px, py, w, h) < w * h;
        if (ink[i]) {
          left++;
          if (gap) openLeft++;
        } else {
          right++;
          if (gap) openRight++;
        }
      }
    }
    // Only the template's periodicity is independent of page content.
    if (left < 2 || right < 2) {
      repeating.add(key);
      return false;
    }
    // A crossing pipe can obscure one side. On at least one side
    // require a gap over most of the stroke, not isolated pinholes.
    return openLeft * 2 > left || openRight * 2 > right;
  }
  // A third placement can borrow a different bar from each of two
  // stronger grids. Compare the actual pattern, not the area of their
  // boxes: two overlapping frames can still have independent strokes.
  type Source = { box: Box; noisy: boolean };
  function borrowed(b: Box, sources: Source[]) {
    if (!template || sources.length < 2) return false;
    const { ink, width, height } = template;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!ink[y * width + x]) continue;
        const px = x + b.x0, py = y + b.y0;
        let explained = false;
        for (const { box: a, noisy } of sources) {
          if (interrupted()) return true;
          // Every ink pixel inside an exact match belongs to that
          // symbol. For a noisy match check the actual template.
          if (px >= a.x0 && py >= a.y0 && px < a.x1 && py < a.y1 &&
            (!noisy || ink[(py - a.y0) * width + px - a.x0])) {
            explained = true;
            break;
          }
        }
        if (!explained) return false;
      }
    }
    return true;
  }
  // A shared divider can make one frame exact and its neighbour
  // noisy. Each exposed end must contain more than a single stripe
  // and a speck, with at least one stripe's worth of white space.
  function extendsBoth(a: Box, b: Box) {
    const width = b.x1 - b.x0, height = b.y1 - b.y0;
    if (a.x1 - a.x0 !== width || a.y1 - a.y0 !== height) return false;
    const x = Math.max(a.x0, b.x0), y = Math.max(a.y0, b.y0);
    const w = Math.min(a.x1, b.x1) - x, h = Math.min(a.y1, b.y1) - y;
    const stripe = w === width ? width : h === height ? height : 0;
    if (!stripe) return false;
    const area = width * height - w * h;
    const shared = countInk(x, y, w, h);
    const separate = (ink: number) => ink - shared > stripe + 1 && area - (ink - shared) >= stripe;
    return separate(countInk(b.x0, b.y0, width, height)) && separate(countInk(a.x0, a.y0, width, height));
  }
  function covered(hit: T, rank: "exact" | "noisy" | "approximate") {
    if (interrupted()) return true;
    const b = hit.box;
    const clipped = rank !== "approximate" && clipsLine(b);
    let partial: Box | undefined, previous = 0;
    let sources: Source[] | undefined;
    const covers = (a: Box, stronger: boolean, noisy = false) => {
      if (b.x0 >= a.x0 && b.y0 >= a.y0 && b.x1 <= a.x1 && b.y1 <= a.y1) return true;
      const x = Math.max(a.x0, b.x0), y = Math.max(a.y0, b.y0);
      const w = Math.min(a.x1, b.x1) - x, h = Math.min(a.y1, b.y1) - y;
      if (w <= 0 || h <= 0) return false;
      if (rank === "noisy" && stronger) (sources ??= []).push({ box: a, noisy });
      const fraction = rank !== "exact" || (clipped && !clipsLine(a)) ? 0.45 : 0.9;
      const minArea = fraction * Math.max(boxArea(a), boxArea(b));
      // A smaller-scale crop may fit almost entirely within the full
      // symbol even when it doesn't occupy half of its area.
      const small = w * h < minArea && w * h * 3 < 2 * boxArea(b);
      // A faint alignment may borrow all its ink from two separate
      // stronger copies, even if it is only missing one central pixel.
      const fragment = rank === "approximate" || (rank === "noisy" && stronger);
      if (!fragment && w * h < minArea) return false;
      // Downsampling can erase whole stripes. A crop can also span
      // the gap between two copies. For small overlaps require every
      // dark pixel to belong to one or two disjoint full copies.
      const shared = countInk(x, y, w, h);
      const total = countInk(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
      if (shared >= (small ? 1 : fraction) * total && !(rank === "noisy" && !clipped && extendsBoth(a, b))) {
        return !(rank === "noisy" && noisy && distinct(a, b));
      }
      if (!fragment) return false;
      if (partial && shared + previous === total &&
        (a.x0 >= partial.x1 || a.x1 <= partial.x0 || a.y0 >= partial.y1 || a.y1 <= partial.y0)) return true;
      if (shared > previous) { partial = a; previous = shared; }
      return false;
    };
    // Another alignment of the full symbol can contain a smaller
    // crop even when that alignment wasn't the best one.
    const blockers = rank === "approximate" ? complete : preferred;
    // Preferred candidates start with the accepted exact copies.
    if (blockers.some((other, i) => {
      const perfect = i < confirmedExact;
      return covers(other.box, perfect || other.confidence > hit.confidence, !perfect);
    })) return true;
    if (rank === "exact" && !clipped) return false;
    // Use the same priority across the selection boundary. An equally
    // good match outside the selection cannot veto an admitted copy.
    const blocked = exclusions.some(excluded => nearExcluded(excluded, b, (other, noisy) => {
      if (interrupted()) return true;
      if (rank === "approximate") return covers(other, true);
      if (rank === "exact" && noisy) return false;
      if (rank === "noisy" && !noisy) return covers(other, true);
      const betterFit = clipped && !clipsLine(other);
      // The scoring pass can't exceed one unless padded offsets overlap.
      if (!betterFit && hit.confidence >= 1 && excluded.width < page.width) return false;
      const score = noisy ? excluded.score?.(other.x0, other.y0) ?? 0 : 1;
      // Only a stronger neighbour can contribute ink to a fragment.
      if (score > hit.confidence) return covers(other, true, noisy);
      return score === hit.confidence && betterFit && covers(other, false, noisy);
    }));
    return blocked || (sources !== undefined && borrowed(b, sources));
  }
  // Exact matches need almost complete overlap unless one cuts a
  // continuous line. Like a noisy match, that alignment can land in
  // the gap between adjacent copies.
  for (const hit of byFit(exact)) if (!covered(hit, "exact")) preferred.push(hit);
  confirmedExact = preferred.length;
  for (const hit of byFit(anchored)) if (!covered(hit, "noisy")) preferred.push(hit);
  // Retain scan order for unrelated, equally good matches at the result cap.
  const selected = new Set(preferred);
  const confirmed = complete.filter(hit => selected.has(hit));
  const noisy = new Set(preferred.slice(confirmedExact));
  // Once verified, the copies survive a timeout in any later pass.
  return (found: T[]) => {
    const remaining = stopped || expired() ? [] : found.filter(hit => !covered(hit, "approximate"));
    return collapseSymbolOccurrences(confirmed.concat(remaining),
      (a, b) => (noisy.has(a) && noisy.has(b) && distinct(a.box, b.box))
        || (selected.has(a) && selected.has(b) && extendsBoth(a.box, b.box)));
  };
}

/** A damaged scan may yield both a good, full-size match and a weaker
 * crop. Only discard a smaller box if at least four fifths of both its
 * area and ink belong to a more confident full-size match. */
export function removeWeakerCrops<T extends SymbolOccurrence>(hits: T[], supported: Set<T>,
  countInk: ReturnType<typeof indexRasterPage>["countInk"], expired: () => boolean) {
  if (!supported.size || expired()) return hits;
  const full = hits.filter(hit => supported.has(hit));
  if (!full.length) return hits;
  const kept: T[] = [];
  let work = 0;
  next: for (const hit of hits) {
    if (!supported.has(hit) && hit.confidence < 1) {
      const b = hit.box, area = boxArea(b);
      for (const match of full) {
        if (work++ % 32 === 0 && expired()) return hits;
        const a = match.box;
        if (hit.confidence > match.confidence - 0.01 || area >= boxArea(a)) continue;
        const x = Math.max(a.x0, b.x0), y = Math.max(a.y0, b.y0);
        const w = Math.min(a.x1, b.x1) - x, h = Math.min(a.y1, b.y1) - y;
        if (w <= 0 || h <= 0 || w * h < area * 0.8) continue;
        if (countInk(x, y, w, h) >= 0.8 * countInk(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0)) continue next;
      }
    }
    kept.push(hit);
  }
  return kept;
}
