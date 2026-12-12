import type { ImagePoint } from './plan-revision-overlay';
import {
  matchTranslation, registrationInk, spreadLandmarks,
  type RegistrationInk, type RevisionImage, type RevisionRegistration,
} from './revision-registration';

type Fit = { a: number; b: number; dx: number; dy: number };
type Peak = { at: number; strength: number };
const quarter = Math.PI / 2;

// Search the dominant pair of perpendicular axes independently in each raster.
// Projecting pixel centres (not corners) keeps a rotation about the origin unbiased.
function axes(sheet: RegistrationInk) {
  const radius = Math.ceil(Math.hypot(sheet.width, sheet.height)) + 2;
  const x = new Float64Array(2 * radius), y = new Float64Array(2 * radius);
  function project(angle: number) {
    const c = Math.cos(angle), s = Math.sin(angle);
    x.fill(0); y.fill(0);
    for (const point of sheet.points) {
      const px = point.x + 0.5, py = point.y + 0.5;
      const u = radius + px * c + py * s, v = radius - px * s + py * c;
      const i = Math.floor(u), j = Math.floor(v);
      x[i] += 1 - (u - i); x[i + 1] += u - i;
      y[j] += 1 - (v - j); y[j + 1] += v - j;
    }
    let energy = 0;
    for (let i = 1; i < x.length; i++) {
      energy += (x[i] + x[i-1]) ** 2 + (y[i] + y[i-1]) ** 2;
    }
    return energy;
  }
  let angle = 0, best = 0;
  // First find a direction within half a degree, then resolve subpixel drift on a large sheet.
  for (const [range, steps] of [[quarter / 2, 45], [quarter / 90, 40]]) {
    const centre = angle;
    for (let i = -steps; i <= steps; i++) {
      const theta = centre + range * i / steps;
      const energy = project(theta);
      if (energy > best) { angle = theta; best = energy; }
    }
  }
  project(angle);
  const reach = Math.max(2, Math.ceil(radius / 280));
  function peaks(histogram: Float64Array) {
    const result: Peak[] = [];
    // Bound the number of hypotheses regardless of plan density.
    while (result.length < 10) {
      let centre = 0;
      for (let i = 1; i < histogram.length; i++) if (histogram[i] > histogram[centre]) centre = i;
      if (histogram[centre] < 2) break;
      let strength = 0, moment = 0;
      for (let i = Math.max(0, centre - reach); i <= Math.min(histogram.length - 1, centre + reach); i++) {
        strength += histogram[i];
        moment += (i - radius) * histogram[i];
        histogram[i] = 0;
      }
      result.push({ at: moment / strength, strength });
    }
    return result.sort((l, r) => l.at - r.at);
  }
  return { angle, x: peaks(x), y: peaks(y) };
}

// Two separated line correspondences determine a 1-D scale and offset. Score their support
// on the other lines and keep competing peaks so periodic drawings can be rejected.
function axisMatches(old: Peak[], next: Peak[], side: number) {
  const matches: { scale: number; offset: number; score: number }[] = [];
  const tolerance = Math.max(2, side / 300);
  for (const lo of old) for (const hi of old) {
    if (hi.at - lo.at < side / 6) continue;
    for (const left of next) for (const right of next) {
      const scale = (right.at - left.at) / (hi.at - lo.at);
      if (scale < 0.5 || scale > 2) continue;
      const offset = left.at - scale * lo.at;
      let score = 0;
      for (const p of old) {
        let support = 0;
        for (const q of next) {
          const error = Math.abs(q.at - scale * p.at - offset);
          if (error < tolerance) support = Math.max(support, Math.min(p.strength, q.strength) * (1 - error / tolerance));
        }
        score += support;
      }
      matches.push({ scale, offset, score });
    }
  }
  const unique: typeof matches = [];
  for (const candidate of matches.sort((l, r) => r.score - l.score)) {
    if (!unique.some(m => Math.abs(m.offset - candidate.offset) + side * Math.abs(m.scale - candidate.scale) < 3)) {
      unique.push(candidate);
      if (unique.length === 8) break;
    }
  }
  return unique;
}

function hypotheses(before: RegistrationInk, after: RegistrationInk) {
  const old = axes(before), next = axes(after);
  const side = Math.max(before.width, before.height);
  const matches: Fit[] = [];
  // One frame or a single line does not define a unique orientation.
  if (Math.min(old.x.length + old.y.length, next.x.length + next.y.length) < 5) return matches;
  const c = Math.cos(next.angle), s = Math.sin(next.angle);
  let u = old.x, v = old.y;
  for (let turn = 0; turn < 4; turn++) {
    const angle = next.angle - old.angle + turn * quarter;
    const xs = axisMatches(u, next.x, side), ys = axisMatches(v, next.y, side);
    for (const x of xs) for (const y of ys) {
      if (Math.abs(x.scale - y.scale) > Math.max(0.01, 3 / side)) continue;
      const scale = (x.scale + y.scale) / 2;
      matches.push({ a: scale * Math.cos(angle), b: scale * Math.sin(angle),
        dx: c * x.offset - s * y.offset, dy: s * x.offset + c * y.offset });
    }
    [u, v] = [v.map(p => ({ ...p, at: -p.at })).reverse(), u];
  }
  return matches;
}

function invert({a,b,dx,dy}: Fit): Fit {
  const d = a*a + b*b;
  return { a: a/d, b: -b/d, dx: -(a*dx + b*dy)/d, dy: (b*dx - a*dy)/d };
}

// Bilinear coverage rewards precise alignment even between pixel centres. Count ink
// outside the other page against the score, in both directions.
function coverage(source: RegistrationInk, target: RegistrationInk, fit: Fit, hits?: ImagePoint[]) {
  const { width, height, ink } = target;
  const { a, b, dx, dy } = fit;
  let score = 0, supported = 0;
  for (const p of source.points) {
    const x = a * (p.x + 0.5) - b * (p.y + 0.5) + dx - 0.5;
    const y = b * (p.x + 0.5) + a * (p.y + 0.5) + dy - 0.5;
    if (x < 0 || y < 0 || x >= width - 1 || y >= height - 1) continue;
    const i = Math.floor(x), j = Math.floor(y), k = i + j * width;
    const u = x - i, v = y - j;
    const value = (1-v) * ((1-u)*ink[k] + u*ink[k+1]) + v * ((1-u)*ink[k+width] + u*ink[k+width+1]);
    score += value;
    if (value > 0.05) supported++;
    if (value > 0.5) hits?.push({x: p.x + 0.5, y: p.y + 0.5});
  }
  return { score: score / source.points.length, supported: supported / source.points.length };
}

function bestFit(before: RegistrationInk, after: RegistrationInk) {
  const side = Math.max(before.width, before.height);
  const score = (fit: Fit) => Math.min(coverage(before, after, fit).score, coverage(after, before, invert(fit)).score);
  const choices = hypotheses(before, after).map(fit => ({ fit, score: score(fit) })).sort((l,r) => r.score - l.score);
  const best = choices[0];
  if (!best || best.score < 0.32) return null;
  // Fine search around the centre of the sheet instead of its corner. A larger step
  // would otherwise move the far edge twice as much as the near one.
  for (let step = 2; step >= 1/32; step /= 2) {
    for (const [a,b,x,y] of [[0,0,1,0],[0,0,0,1],[2/side,0,0,0],[0,2/side,0,0]]) {
      const fit = best.fit;
      for (const delta of [step,-step]) {
        const trial = { a: fit.a + a*delta, b: fit.b + b*delta,
          dx: fit.dx + delta * (x - (a*before.width - b*before.height)/2),
          dy: fit.dy + delta * (y - (b*before.width + a*before.height)/2) };
        const value = score(trial);
        if (value > best.score) { best.fit = trial; best.score = value; }
      }
    }
  }
  const { a,b,dx,dy } = best.fit;
  if (best.score < 0.5 || choices.some(({fit,score}) => score > best.score - 0.13
    && (Math.hypot(fit.dx-dx, fit.dy-dy) > 5 || side*Math.hypot(fit.a-a,fit.b-b) > 5))) return null;
  return best.fit;
}

/** Only landmarks leave the worker. They go through the same confirmation, storage
 * and physical-scale checks as a manually selected pair. */
export function suggestRevisionRegistration(older: RevisionImage, newer: RevisionImage): RevisionRegistration | null {
  const before = registrationInk(older), after = registrationInk(newer);
  if (!before || !after) return null;
  const shift = matchTranslation(before, after);
  if (shift) {
    // Translation can be a perfect match on a repeated, half-turn symmetric layout.
    // Once rotation is possible its opposite orientation must not be equally credible.
    const centre = (axis: Float64Array) => axis.findIndex(Boolean) + axis.findLastIndex(Boolean) + 1;
    const opposite = { a: -1, b: 0, dx: centre(before.cols) + shift.dx, dy: centre(before.rows) + shift.dy };
    return coverage(before, after, opposite).score >= 0.87 ? null : shift;
  }
  const fit = bestFit(before, after);
  if (!fit) return null;
  const hits: ImagePoint[] = [];
  // A one-pixel stroke may cover only part of two rotated pixels. Require the same
  // 86% bilateral support as a translation, even for these fine strokes.
  if (coverage(before, after, fit, hits).supported < 0.86 || coverage(after, before, invert(fit)).supported < 0.86) return null;
  const pair = spreadLandmarks(hits, before.width, before.height);
  if (!pair) return null;
  const { a,b,dx,dy } = fit;
  const old = ({ x,y }: ImagePoint) => ({ x: x / before.width, y: y / before.height });
  const next = ({ x,y }: ImagePoint) => ({ x: (a*x-b*y+dx)/after.width, y: (b*x+a*y+dy)/after.height });
  return { anchors: [old(pair[0]), next(pair[0]), old(pair[1]), next(pair[1])] };
}
