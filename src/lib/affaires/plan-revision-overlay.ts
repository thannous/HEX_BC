import { compose, translation, type Affine } from "../cad/geometry";

export type ImagePoint = { x: number; y: number };
export type ImageSize = { width: number; height: number };

/** Match two pairs of landmarks in rendered pixel space, preserving angles and proportions. */
export function alignRevision(oldA: ImagePoint, newA: ImagePoint, oldB: ImagePoint, newB: ImagePoint): Affine | null {
  const u = oldB.x - oldA.x, v = oldB.y - oldA.y, x = newB.x - newA.x, y = newB.y - newA.y;
  const length = u * u + v * v;
  if (length < 16 || x * x + y * y < 16) return null;
  const a = (x * u + y * v) / length, b = (y * u - x * v) / length;
  return [a, b, -b, a, newA.x - a * oldA.x + b * oldA.y, newA.y - b * oldA.x - a * oldA.y];
}

/** Include both page footprints, even when registration puts a deleted mark outside the new crop. */
export function revisionFrame(older: ImageSize, newer: ImageSize, matrix: Affine) {
  const [a,b,c,d,e,f] = matrix;
  const corners = [[0,0],[older.width,0],[0,older.height],[older.width,older.height]]
    .map(([x,y]) => [a*x+c*y+e, b*x+d*y+f]);
  const x = Math.floor(Math.min(0, ...corners.map(p => p[0]))), y = Math.floor(Math.min(0, ...corners.map(p => p[1])));
  const width = Math.ceil(Math.max(newer.width, ...corners.map(p => p[0]))) - x;
  const height = Math.ceil(Math.max(newer.height, ...corners.map(p => p[1]))) - y;
  const scale = Math.min(1, 2000 / Math.max(width, height));
  const newerMatrix = compose([scale, 0, 0, scale, 0, 0], translation(-x, -y));
  return { width: Math.max(1, Math.ceil(width * scale)), height: Math.max(1, Math.ceil(height * scale)),
    newer: newerMatrix, older: compose(newerMatrix, matrix) };
}

type ResampledStrip = { older: Uint8ClampedArray; newer: Uint8ClampedArray; width: number; start: number };

// Rotation and scaling spread a stroke's edge over adjacent pixels. Only discount partial
// coverage at a matching edge, never solid-to-white changes, isolated marks or a colour change.
function edgeFringe(strip: ResampledStrip, pixel: number, old: number, next: number) {
  const { width, start } = strip;
  const source = old > next ? strip.newer : strip.older;
  const i = start + pixel, column = i % width;
  // The contrasting edge must itself carry ink. On thin resampled glyphs even the
  // darkest pixel may lose coverage, but still qualifies as a stroke at 70% opacity.
  const threshold = 255 - Math.min(179, Math.max(25, Math.max(old, next) - 24));
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (column + dx < 0 || column + dx >= width) continue;
      const j = 4 * (i + dx + dy * width);
      if (j >= 0 && j < source.length && Math.min(source[j], source[j+1], source[j+2]) <= threshold) return true;
    }
  }
  return false;
}

/** Ink common to both sheets is grey, old ink orange and new ink green. Anti-aliasing preserves line weights. */
export function compareRevisionInk(older: Uint8ClampedArray, newer: Uint8ClampedArray, output: Uint8ClampedArray, changes?: Uint8Array, strip?: ResampledStrip) {
  let additions = 0, removals = 0, recolored = 0;
  for (let i = 0; i < output.length; i += 4) {
    // Strongly coloured CAD lines (including yellow) still count as ink on white paper.
    const old = 255 - Math.min(older[i], older[i+1], older[i+2]), next = 255 - Math.min(newer[i], newer[i+1], newer[i+2]);
    const common = Math.min(old, next), removed = old - common, added = next - common;
    const white = 255 - Math.max(old, next), neutral = common * 0.26;
    // A redrawn pipe can change both hue and darkness. Compare inks at the same
    // coverage so that a lighter network colour cannot be mistaken for an edge.
    const delta = Math.abs(old - next);
    const colorChange = common > 24 && (delta <= 24
      ? Math.max(Math.abs(older[i] - newer[i]), Math.abs(older[i+1] - newer[i+1]), Math.abs(older[i+2] - newer[i+2])) > 40
      : Math.max(
        Math.abs((255 - older[i]) * next - (255 - newer[i]) * old),
        Math.abs((255 - older[i+1]) * next - (255 - newer[i+1]) * old),
        Math.abs((255 - older[i+2]) * next - (255 - newer[i+2]) * old),
      ) > 40 * Math.max(old, next));
    if (changes) changes[i/4] = Number(added > 8 || removed > 8 || colorChange);
    // The transfer mask above always includes the raw difference. Only the visual overlay
    // and its nine navigation zones may discount sampling fringes.
    if (strip && !colorChange && delta > 24 && delta < 200 && edgeFringe(strip, i/4, old, next)) {
      output[i] = output[i+1] = output[i+2] = white + Math.max(old, next) * 0.26;
      output[i+3] = 255;
      continue;
    }
    if (colorChange) { recolored++; output[i] = white + common * 0.55; output[i+1] = white; output[i+2] = white + common * 0.65; output[i+3] = 255; continue; }
    if (removed > 24) removals++;
    if (added > 24) additions++;
    output[i] = white + neutral + removed * 0.86;
    output[i+1] = white + neutral + removed * 0.32 + added * 0.48;
    output[i+2] = white + neutral + added * 0.27;
    output[i+3] = 255;
  }
  return { additions, removals, recolored };
}

export type RevisionCounts = ReturnType<typeof compareRevisionInk>;
export type RevisionZone = RevisionCounts & { column: number; row: number; left: number; top: number; right: number; bottom: number };
const emptyCounts = (): RevisionCounts => ({ additions: 0, removals: 0, recolored: 0 });

/** Read bounded strips, yielding between them on a large rendering. The nine areas are a map
 * for the reader, independent of how many tiny marks, additions or CAD lines the PDF contains. */
export async function inspectRevisionInk(older: Uint8ClampedArray, newer: Uint8ClampedArray, output: Uint8ClampedArray,
  changes: Uint8Array, width: number, height: number, signal: AbortSignal, resampled = false) {
  const counts = emptyCounts();
  const zones: RevisionZone[] = [];
  let tick = performance.now();
  for (let row = 0; row < 3; row++) {
    const top = Math.floor(row * height / 3), bottom = Math.floor((row + 1) * height / 3);
    for (let column = 0; column < 3; column++) {
      const left = Math.floor(column * width / 3), right = Math.floor((column + 1) * width / 3);
      const zone = { column, row, left, top, right, bottom, ...emptyCounts() };
      for (let y = top; y < bottom; y++) {
        const start = y * width + left, end = y * width + right;
        const strip = compareRevisionInk(older.subarray(4*start, 4*end), newer.subarray(4*start, 4*end),
          output.subarray(4*start, 4*end), changes.subarray(start, end), resampled ? { older, newer, width, start } : undefined);
        zone.additions += strip.additions; zone.removals += strip.removals; zone.recolored += strip.recolored;
        if (performance.now() - tick > 12) {
          if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
          else await new Promise<void>(resolve => setTimeout(resolve, 0));
          tick = performance.now();
        }
        if (signal.aborted) return null;
      }
      if (zone.additions || zone.removals || zone.recolored) zones.push(zone);
      counts.additions += zone.additions; counts.removals += zone.removals; counts.recolored += zone.recolored;
    }
  }
  return { counts, zones };
}
