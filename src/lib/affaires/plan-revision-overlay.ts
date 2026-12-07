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

/** Ink common to both sheets is grey, old ink orange and new ink green. Anti-aliasing preserves line weights. */
export function compareRevisionInk(older: Uint8ClampedArray, newer: Uint8ClampedArray, output: Uint8ClampedArray, changes?: Uint8Array) {
  let additions = 0, removals = 0, recolored = 0;
  for (let i = 0; i < output.length; i += 4) {
    // Strongly coloured CAD lines (including yellow) still count as ink on white paper.
    const old = 255 - Math.min(older[i], older[i+1], older[i+2]), next = 255 - Math.min(newer[i], newer[i+1], newer[i+2]);
    const common = Math.min(old, next), removed = old - common, added = next - common;
    if (removed > 24) removals++;
    if (added > 24) additions++;
    const white = 255 - Math.max(old, next), neutral = common * 0.26;
    const colorChange = common > 24 && Math.abs(removed - added) <= 24
      && Math.max(Math.abs(older[i] - newer[i]), Math.abs(older[i+1] - newer[i+1]), Math.abs(older[i+2] - newer[i+2])) > 40;
    if (changes) changes[i/4] = Number(added > 8 || removed > 8 || colorChange);
    if (colorChange) { recolored++; output[i] = white + common * 0.55; output[i+1] = white; output[i+2] = white + common * 0.65; output[i+3] = 255; continue; }
    output[i] = white + neutral + removed * 0.86;
    output[i+1] = white + neutral + removed * 0.32 + added * 0.48;
    output[i+2] = white + neutral + added * 0.27;
    output[i+3] = 255;
  }
  return { additions, removals, recolored };
}
