import type { ImagePoint } from './plan-revision-overlay';

export type RevisionAnchors = [ImagePoint, ImagePoint, ImagePoint, ImagePoint];
export type RevisionImage = { width: number; height: number; data: Uint8ClampedArray };
export type RevisionRegistration = { anchors: RevisionAnchors };
export type RevisionTranslation = RevisionRegistration & { dx: number; dy: number };

// The reader renders at most 1800 px per side. The independent ceiling also bounds worker memory
// if the reader's rendering policy changes. All candidate scores use at most 2048 points per page.
export const REGISTRATION_MAX_SIDE = 2000;
const SAMPLE_LIMIT = 2048;

export function registrationInk({ width, height, data }: RevisionImage) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || Math.max(width, height) > REGISTRATION_MAX_SIDE
    || Math.min(width, height) < 32 || data.length !== width * height * 4) return null;
  const ink = new Uint8Array(width * height);
  const cols = new Float64Array(width), rows = new Float64Array(height);
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x, i = p * 4;
      if (data[i + 3] < 128 || Math.min(data[i], data[i + 1], data[i + 2]) >= 176) continue;
      ink[p] = 1;
      cols[x]++;
      rows[y]++;
      count++;
    }
  }
  if (count < 64 || count > width * height * 0.30) return null;
  const points: ImagePoint[] = [];
  const stride = Math.max(1, count / SAMPLE_LIMIT);
  let seen = 0;
  for (let p = 0; p < ink.length; p++) {
    if (ink[p] && seen++ >= Math.floor(points.length * stride) && points.length < SAMPLE_LIMIT) {
      points.push({ x: p % width, y: Math.floor(p / width) });
    }
  }
  return { width, height, ink, cols, rows, points };
}

export type RegistrationInk = NonNullable<ReturnType<typeof registrationInk>>;

/** Peaks of the dot product of the horizontal/vertical ink projections. Keep separate peaks
 * so a repeated axis grid has to beat its neighbours in the 2-D verification. */
function axisOffsets(a: Float64Array, b: Float64Array) {
  const radius = Math.floor(a.length / 5);
  const peaks: { shift: number; score: number }[] = [];
  for (let shift = -radius; shift <= radius; shift++) {
    let score = 0;
    for (let i = Math.max(0, -shift); i < Math.min(a.length, b.length - shift); i++) score += a[i] * b[i + shift];
    peaks.push({ shift, score });
  }
  const selected: number[] = [];
  for (const peak of peaks.sort((l, r) => r.score - l.score)) {
    if (selected.every(value => Math.abs(peak.shift - value) > 2)) selected.push(peak.shift);
    if (selected.length >= 5) break;
  }
  if (!selected.includes(0)) selected.push(0);
  return selected;
}

function agrees({x,y}: ImagePoint, dx: number, dy: number, target: Uint8Array, width: number, height: number) {
  const u = x + dx, v = y + dy;
  return u >= 0 && u < width && v >= 0 && v < height && target[v * width + u] === 1;
}

/** Suggest translation only. Count unexplained ink on BOTH sheets, including displaced ink outside
 * their overlap. A repeated motif, sparse page or substantial change needs the user's landmarks. */
export function suggestRevisionTranslation(older: RevisionImage, newer: RevisionImage): RevisionTranslation | null {
  const before = registrationInk(older), after = registrationInk(newer);
  return before && after ? matchTranslation(before, after) : null;
}

export function matchTranslation(before: RegistrationInk, after: RegistrationInk): RevisionTranslation | null {
  const { width, height } = before;
  if (width !== after.width || height !== after.height) return null;
  const candidates: { dx: number; dy: number; score: number }[] = [];
  const ys = axisOffsets(before.rows, after.rows);
  for (const dx of axisOffsets(before.cols, after.cols)) {
    for (const dy of ys) {
      let oldHits = 0, newHits = 0;
      for (const point of before.points) if (agrees(point, dx, dy, after.ink, width, height)) oldHits++;
      for (const point of after.points) if (agrees(point, -dx, -dy, before.ink, width, height)) newHits++;
      candidates.push({ dx, dy, score: Math.min(oldHits / before.points.length, newHits / after.points.length) });
    }
  }
  candidates.sort((a,b) => b.score - a.score);
  const best = candidates[0];
  if (best.score < 0.86 || candidates.some(other => (Math.abs(other.dx-best.dx) > 2 || Math.abs(other.dy-best.dy) > 2)
    && other.score > best.score - 0.13)) return null;
  const { dx, dy } = best;
  const hits = before.points.filter(p => agrees(p, dx, dy, after.ink, width, height));
  const pair = spreadLandmarks(hits, width, height);
  if (!pair) return null;
  const [start, end] = pair;
  const normalized = (p: ImagePoint, shiftX: number, shiftY: number) => ({ x: (p.x + shiftX) / width, y: (p.y + shiftY) / height });
  return { dx, dy, anchors: [normalized(start, 0, 0), normalized(start, dx, dy), normalized(end, 0, 0), normalized(end, dx, dy)] };
}

export function spreadLandmarks(hits: ImagePoint[], width: number, height: number) {
  if (hits.length < 3) return null;
  const start = hits[0];
  let end = start;
  for (const p of hits) if (Math.hypot(p.x - start.x, p.y - start.y) > Math.hypot(end.x - start.x, end.y - start.y)) end = p;
  const distance = Math.hypot(end.x - start.x, end.y - start.y);
  // Two distant marks anchor the translation. A third, well away from their line, checks
  // that the proposal has independent support across the drawing (one long pipe is insufficient).
  if (distance < Math.max(width, height) * 0.2 || !hits.some(p => Math.abs((end.x - start.x) * (p.y - start.y)
    - (end.y - start.y) * (p.x - start.x)) > distance * Math.min(width, height) * 0.08)) return null;
  return [start, end];
}
