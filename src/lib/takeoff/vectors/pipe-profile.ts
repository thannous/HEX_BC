// A reducer changes the distance between two coaxial pipe outlines for a sustained
// run on either side. The drawn width detects a transition; it never supplies a DN.
type Stroke = { lo: number; hi: number; offset: number; printedOffset?: number; jacket?: true };
type Plateau = { a: number; b: number; width: number; support: number; minimum: number; maximum: number };
export type WidthSection = { a: number; b: number; profileWidth: number | null };
export type BoreHints = Map<string, Set<number>>;

function sameWidth(a: number, b: number) {
  // Half a 25% bore change is available for drawing/export variation. A fixed tolerance in page points
  // would swallow a real quarter-step on thin pipes and change the verdict with the sheet scale.
  return Math.abs(a - b) <= Math.min(a, b) / 8;
}

/** Weight by the measured distance, so splitting the PDF paths or repeating a blank gap changes no width.
 * The complete range must agree: a succession of individually small steps cannot hide a reducer. */
function joinPlateau(previous: Plateau | undefined, next: Plateau) {
  if (!previous) return false;
  const minimum = Math.min(previous.minimum, next.minimum), maximum = Math.max(previous.maximum, next.maximum);
  if (!sameWidth(minimum, maximum)) return false;
  const support = previous.support + next.support;
  previous.width += (next.width - previous.width) * next.support / support;
  previous.support = support;
  previous.minimum = minimum;
  previous.maximum = maximum;
  previous.b = next.b;
  return true;
}

/** Once a reducer was observed, a size must not travel across its body or between its unlike bores. */
export function passesProfile(from: number | null | undefined, to: number | null | undefined) {
  return from !== null && to !== null && (from === undefined || to === undefined || sameWidth(from, to));
}

/** Entering the profile from an unprofiled elbow can establish a size on its first bore. Collect a whole
 * propagation wave before recording anything. A tee reaching two unlike bores at once names neither of them. */
export function recordFirstBores(entries: { hints: BoreHints; size: string; width: number }[]) {
  const first = new Map<BoreHints, BoreHints>();
  for (const { hints, size, width } of entries) {
    if (hints.has(size)) continue;
    const sizes = first.get(hints) ?? new Map<string, Set<number>>();
    if (!first.has(hints)) first.set(hints, sizes);
    const widths = sizes.get(size) ?? new Set<number>();
    widths.add(width);
    sizes.set(size, widths);
  }
  for (const [hints, sizes] of first) {
    for (const [size, widths] of sizes) {
      hints.set(size, sameWidth(Math.min(...widths), Math.max(...widths)) ? widths : new Set());
    }
  }
}

/** The insulation can touch a neighbour without connecting the two pipes. */
export function connectionWidth(strokes: readonly Stroke[]) {
  if (!strokes.some(stroke => stroke.jacket)) return undefined;
  let low = Infinity, high = -Infinity;
  for (const stroke of strokes) {
    if (stroke.jacket) continue;
    const offset = stroke.printedOffset ?? stroke.offset;
    low = Math.min(low, offset);
    high = Math.max(high, offset);
  }
  return high >= low ? high - low : 0;
}

export function widthSections(strokes: readonly Stroke[], axis: number, a: number, b: number): WidthSection[] {
  if (strokes.length < 4) return [];
  const events = strokes.flatMap((stroke, id) => stroke.jacket ? [] : [
    { at: stroke.lo, id, start: true },
    { at: stroke.hi, id, start: false },
  ]).sort((left, right) => left.at - right.at);
  const active = new Set<number>();
  const bands: Plateau[] = [];
  if (events.length === 0) return [];
  let at = events[0].at;
  for (const event of events) {
    if (event.at > at && active.size >= 2) {
      let low = Infinity, high = -Infinity;
      for (const id of active) {
        const offset = strokes[id].printedOffset ?? strokes[id].offset;
        low = Math.min(low, offset);
        high = Math.max(high, offset);
      }
      const width = high - low;
      // The rails must straddle the axis. A single neighbouring trace on
      // one side, or a gap leaving only a rail and centre dash, proves no bore.
      if (width >= 0.5 && Math.abs((low + high) / 2 - axis) <= Math.min(0.25, 0.1 * width)) {
        const last = bands.at(-1);
        const band = { a: at, b: event.at, width, minimum: width, maximum: width, support: event.at - at };
        if (!last || at - last.b > 1 || !joinPlateau(last, band)) bands.push(band);
      }
    }
    if (event.start) active.add(event.id);
    else active.delete(event.id);
    at = event.at;
  }
  // A local flare that returns to the same diameter is a collar or fitting.
  // Require two sustained bores. Keep unresolved material between their faces unsized.
  const stable: Plateau[] = [];
  for (const band of bands) {
    if (band.support < Math.max(5, 3 * band.width)) continue;
    if (!joinPlateau(stable.at(-1), band)) stable.push(band);
  }
  if (stable.length < 2) return [];
  const result: WidthSection[] = [];
  for (let i = 0; i < stable.length; i++) {
    const current = stable[i], previous = stable[i - 1];
    if (previous && current.a > previous.b) result.push({ a: previous.b, b: current.a, profileWidth: null });
    result.push({ a: i === 0 ? a : current.a, b: i === stable.length - 1 ? b : current.b, profileWidth: current.width });
  }
  return result;
}
