import { normalizedLettering, penDifference, PEN_DIFFERENCE } from "./bench/count-pins/symbol-doubts";
import { yieldToOthers } from "./count-marks-symbol-bits";
import { IDENTICAL_SYMBOLS_LIMITS } from "./identical-symbols-contracts";
import { isNearWhite, lightnessSaturation, parseHexColor } from "./vectors/colors";
import { shownGroups, type VectorPageExtraction, type VectorPath } from "./vectors/extraction";
import {
  boxCentre, boxContains, distance, emptyBox, extendBox, pointInRing, textCentre, type Box, type Point,
} from "./vectors/geometry";

export type OutlinePage = Pick<VectorPageExtraction, "points" | "layers" | "groups" | "texts" | "width" | "height">;
export type OutlineTap = Point & { radiusOnPage: number };

/** A full page or a view of the zone directory. Path ids stay in PDF paint order. */
export type OutlineSource = {
  length: number;
  path: (id: number) => VectorPath;
  /** Skip unrelated pens directly in the compact directory, without decoding paths. */
  groupAt?: (id: number) => number;
  nearby: (box: Box) => Iterable<number>;
};

const SAMPLES = 40;
const MAX_EDGE = 64;
const MAX_OFFSET = 0.36 * MAX_EDGE;
const JOIN = 0.06;
const LIMITED = "limited";
const span = (box: Box) => Math.max(box.x1 - box.x0, box.y1 - box.y0);
type Outline = { box: Box; length: number; samples: Point[]; ring: number[]; anchor: number; mask: boolean; paint: Int32Array };
type Ink = { color: string; paint: Int32Array; samples: Point[]; inset?: Outline };

/** A faint architectural outline can be picked if a sequence of curves really closes.
 * A white paint can only suggest a boundary, never prove the presence of equipment. */
export function faintOutline(color: string) {
  const rgb = parseHexColor(color);
  return !!rgb && lightnessSaturation(rgb).lightness <= 0.85;
}

function trace(points: Float32Array, raw: OutlineSource, id: number, mask: boolean, frameOnly: boolean): Outline | null {
  const path = raw.path(id);
  const ring: number[] = [], edges: number[] = [];
  // Closed masks dominate large sheets. Collect their vertices without
  // setting up open-path joins for every filled polygon.
  if (mask) {
    // An ambiguous fill may only suggest a rectangle. Verify its ink separately.
    if (frameOnly) {
      const bounds = emptyBox();
      for (let i = path.start; i < path.start + path.count; i++) extendBox(bounds, points[2 * i], points[2 * i + 1]);
      const { x0, y0, x1, y1 } = bounds;
      ring.push(x0, y0, x1, y0, x1, y1, x0, y1);
    } else {
      for (let k = path.start * 2; k < (path.start + path.count) * 2; k++) ring.push(points[k]);
    }
  } else {
    // CAD exports often paint consecutive pieces of one curve as separate open paths.
    // Never jump to another pen or decide between two branches of a pipe.
    const x = (k: number) => points[2 * k], y = (k: number) => points[2 * k + 1];
    function append(part: VectorPath, reverse: boolean, source: number) {
      for (let i = ring.length ? 1 : 0; i < part.count; i++) {
        const k = part.start + (reverse ? part.count - 1 - i : i);
        if (ring.length) edges.push(source);
        ring.push(x(k), y(k));
      }
    }
    append(path, false, id);
    const used = new Set([id]);
    let previous = path.start;
    const same = (i: number, j: number) => Math.abs(x(i) - x(j)) < JOIN && Math.abs(y(i) - y(j)) < JOIN;
    const joins = (k: number) => Math.abs(x(k) - ring[ring.length - 2]) < JOIN && Math.abs(y(k) - ring[ring.length - 1]) < JOIN;
    while (!joins(path.start)) {
      if (used.size >= 16 || ring.length > 256) return null;
      let next = -1, reverse = false, crossbar = false;
      for (let i = Math.max(0, id - 32); i < Math.min(raw.length, id + 33); i++) {
        if (used.has(i)) continue;
        const other = raw.path(i);
        if (other.group !== path.group || other.closed || other.filled || other.clipped || other.count > 128) continue;
        const end = other.start + other.count - 1;
        const front = joins(other.start), back = joins(end);
        // A short closing stroke can be inset slightly where a curved outline meets a wall.
        if (used.size >= 3 && other.count === 2 && !front && !back) {
          const gap = Math.min(1.75, 0.12 * Math.hypot(x(end) - x(other.start), y(end) - y(other.start)));
          const spans = (a: number, b: number) => Math.hypot(x(a) - ring[0], y(a) - ring[1]) <= gap
            && Math.hypot(x(b) - ring[ring.length - 2], y(b) - ring[ring.length - 1]) <= gap;
          crossbar ||= spans(other.start, end) || spans(end, other.start);
        }
        if (front === back) continue;
        const far = front ? end : other.start;
        // Duplicate paints of the same edge are common, including in the opposite direction.
        if (same(far, previous)) continue;
        if (next !== -1) {
          const prior = raw.path(next);
          if (same(far, reverse ? prior.start : prior.start + prior.count - 1)) continue;
          // A wall tangent to a bowl can extend past its rim. Follow the curve
          // over a straight spur, but never choose between two curves.
          if (other.count === 2 && prior.count > 2 && !same(far, path.start)) continue;
          if (prior.count === 2 && other.count > 2 && !same(reverse ? prior.start : prior.start + 1, path.start)) {
            next = i;
            reverse = back;
            continue;
          }
          return null;
        }
        next = i;
        reverse = back;
      }
      if (next < 0 && crossbar) break;
      if (next < 0) return null;
      used.add(next);
      const piece = raw.path(next);
      previous = reverse ? piece.start + piece.count - 1 : piece.start;
      append(piece, reverse, next);
    }
    if (ring.length < 16) return null;
  }
  return sampleOutline(ring, edges, id, mask);
}

function sampleOutline(ring: number[], edges: number[], id: number, mask: boolean): Outline | null {
  const box = emptyBox(), lengths = [];
  let length = 0, area = 0;
  for (let i = 0; i < ring.length; i += 2) {
    const j = (i + 2) % ring.length;
    extendBox(box, ring[i], ring[i + 1]);
    area += ring[i] * ring[j + 1] - ring[j] * ring[i + 1];
    length += Math.hypot(ring[i] - ring[j], ring[i + 1] - ring[j + 1]);
    lengths.push(length);
  }
  const edge = span(box);
  if (edge < 6 || edge > MAX_EDGE || Math.abs(area) < 0.62 * edge * edge || length > 5 * edge) return null;
  const samples: Point[] = [], paint = new Int32Array(SAMPLES);
  for (let i = 0, k = 0; i < SAMPLES; i++) {
    const d = (i + 0.5) * length / SAMPLES;
    while (lengths[k] < d) k++;
    paint[i] = edges[k] ?? id;
    const a = 2 * k, b = (a + 2) % ring.length;
    const t = (lengths[k] - d) / (lengths[k] - (lengths[k - 1] ?? 0));
    samples.push({ x: ring[a] * t + ring[b] * (1 - t), y: ring[a + 1] * t + ring[b + 1] * (1 - t) });
  }
  return { box, length, samples, ring, anchor: id, mask, paint };
}

/** Compare at equal arc lengths, allowing a different starting vertex, rotation and reflection.
 * Distances to two separated samples and to the opposite side constrain the whole contour. */
function resembles(a: Outline, b: Outline) {
  if (Math.abs(b.length / a.length - 1) > 0.08) return false;
  const tolerance = 0.022 * a.length;
  for (let shift = 0; shift < SAMPLES; shift++) {
    for (const step of [1, -1]) {
      const at = (i: number) => b.samples[(shift + 2 * SAMPLES + i * step) % SAMPLES];
      let ok = true;
      for (let i = 0; ok && i < SAMPLES; i++) {
        for (const j of [0, 10, (i + 20) % SAMPLES]) {
          if (Math.abs(distance(a.samples[i], a.samples[j]) - distance(at(i), at(j)) * a.length / b.length) > tolerance) {
            ok = false;
            break;
          }
        }
      }
      if (ok) return true;
    }
  }
  return false;
}

// Allow a shortened housing at a duct, in either reading direction and orientation.
function similarHousing(a: Box, b: Box) {
  const narrow = (box: Box) => Math.min(box.x1 - box.x0, box.y1 - box.y0);
  const close = (x: number, y: number) => Math.min(x, y) >= 0.8 * Math.max(x, y);
  return close(span(a), span(b)) && close(narrow(a), narrow(b));
}

/** Some CAD exports use hundreds of consecutive short lines for the inset rim,
 * while the white backing is interrupted by the service duct. Require a second
 * closed, substantial contour in the same pen before comparing those fixtures. */
function insetRim(page: OutlinePage, raw: OutlineSource, outer: Outline, parts: number[], color: string) {
  const { points } = page, { box } = outer;
  const ring: number[] = [], edges: number[] = [];
  let previous = -2, group = -1;
  for (const id of parts) {
    const p = raw.path(id);
    if (page.groups[p.group].color !== color) continue;
    const k = 2 * p.start, x = points[k], y = points[k + 1], endX = points[k + 2], endY = points[k + 3];
    if (previous + 1 !== id || group !== p.group || edges.length >= 512 ||
        Math.abs(ring[ring.length - 2] - x) > JOIN || Math.abs(ring[ring.length - 1] - y) > JOIN) {
      ring.length = edges.length = 0;
      ring.push(x, y);
    }
    previous = id;
    group = p.group;
    edges.push(id);
    ring.push(endX, endY);
    if (Math.hypot(endX - ring[0], endY - ring[1]) > JOIN) continue;
    const rim = edges.length >= 12 && sampleOutline(ring, edges, edges[0], false);
    if (rim) {
      const b = rim.box;
      const w = (b.x1 - b.x0) / (box.x1 - box.x0), h = (b.y1 - b.y0) / (box.y1 - box.y0);
      if (Math.min(w, h) >= 0.4 && Math.max(w, h) <= 0.9 && b.x0 > box.x0 && b.y0 > box.y0 &&
          b.x1 < box.x1 && b.y1 < box.y1 && pointInRing(boxCentre(box), rim.ring, 0, rim.ring.length / 2)) return rim;
    }
    previous = -2;
  }
}

/** The PDF's white knock-out behind a symbol also occurs under labels and on empty paper.
 * Verify printed strokes of one colour along the boundary, independently of the mask. */
function outlineInk(page: OutlinePage, raw: OutlineSource, outline: Outline, visible: boolean[], stop: () => boolean) {
  const { box, samples } = outline;
  const background = page.groups[raw.path(outline.anchor).group];
  const minimum = Math.ceil(SAMPLES * (background.ambiguousFill ? 0.95 : 0.78));
  const inset = !background.ambiguousFill && background.compoundFill !== undefined &&
    span(box) > 1.4 * Math.min(box.x1 - box.x0, box.y1 - box.y0);
  const parts: number[] = [];
  const covered = new Map<string, Ink>();
  // Pens are only appended to `covered`: a pen's first match among them never changes.
  const resolved = new Map<string, string>();
  const { points } = page;
  let budget = 16384;
  for (const id of raw.nearby({ x0: box.x0 - 1, y0: box.y0 - 1, x1: box.x1 + 1, y1: box.y1 + 1 })) {
    if (--budget < 0 || (budget % 64 === 0 && stop())) return LIMITED;
    // Ink underneath the white mask may have been fully covered in PDF paint order.
    if (id <= outline.anchor) continue;
    const path = raw.path(id), group = page.groups[path.group];
    if (!visible[path.group] || group.fill || isNearWhite(group.color) || path.clipped || !parseHexColor(group.color)) continue;
    if (inset && path.count === 2 && !path.closed) parts.push(id);
    const tolerance = Math.min(0.8, 0.38 + group.width / 2);
    for (let k = path.start + 1; k < path.start + path.count; k++) {
      if (--budget < 0) return LIMITED;
      const x0 = points[2 * k - 2], y0 = points[2 * k - 1], x1 = points[2 * k], y1 = points[2 * k + 1];
      if (Math.min(x0, x1) < box.x0 - 1 || Math.max(x0, x1) > box.x1 + 1 ||
          Math.min(y0, y1) < box.y0 - 1 || Math.max(y0, y1) > box.y1 + 1) continue;
      let color = resolved.get(group.color);
      if (color === undefined) {
        color = group.color;
        for (const c of covered.keys()) {
          if (c === group.color || penDifference(c, group.color) <= PEN_DIFFERENCE) { color = c; break; }
        }
        resolved.set(group.color, color);
      }
      if (covered.size >= 16 && !covered.has(color)) continue;
      const ink = covered.get(color) ?? { color, paint: new Int32Array(SAMPLES).fill(-1), samples: samples.slice() };
      covered.set(color, ink);
      const dx = x1 - x0, dy = y1 - y0, norm = dx * dx + dy * dy;
      if (!norm) continue;
      for (let j = 0; j < samples.length; j++) {
        if (ink.paint[j] >= id) continue;
        // A cover may hide an inset stroke while leaving the edge of its white background bare.
        const p = samples[j];
        const t = Math.max(0, Math.min(1, ((p.x - x0) * dx + (p.y - y0) * dy) / norm));
        const x = x0 + t * dx, y = y0 + t * dy;
        if (Math.hypot(p.x - x, p.y - y) > tolerance) continue;
        ink.paint[j] = id;
        ink.samples[j] = { x, y };
      }
    }
  }
  if (parts.length >= 12) {
    parts.sort((a, b) => a - b);
    for (const ink of covered.values()) {
      if (sampleCount(ink) < 0.7 * SAMPLES) continue;
      if (stop()) return LIMITED;
      const rim = insetRim(page, raw, outline, parts, ink.color);
      if (rim) return { ...ink, inset: rim };
    }
  }
  return [...covered.values()].find(ink => sampleCount(ink) >= minimum) ?? null;
}

const sampleCount = ({ paint }: Pick<Ink, "paint">) => paint.reduce((n, id) => n + Number(id >= 0), 0);

/** An opaque fill can start far outside the indexed neighbourhood. Check all candidates
 * together in one pass, keeping only samples whose last stroke still shows through. */
async function printedBoxes(page: OutlinePage, raw: OutlineSource, found: { shape: Outline; ink: Ink }[],
  layerShown: boolean[], stop: () => boolean) {
  const fills = page.groups.map((g, i) => !!g.fill && layerShown[i]);
  if (!fills.some(Boolean)) return found.map(c => c.shape.box);
  let first = raw.length;
  const sorted = found.flatMap(({ ink }) => ink.inset ? [ink, ink.inset] : [ink]).map(ink => {
    const box = emptyBox();
    ink.samples.forEach(({ x, y }, j) => {
      if (ink.paint[j] < 0) return;
      first = Math.min(first, ink.paint[j]);
      extendBox(box, x, y);
    });
    return { ink, box };
  }).sort((a, b) => a.box.x0 - b.box.x0);
  const { points } = page;
  let work = 0, compound: number | undefined;
  // The extractor emits the successive filled rings and holes of one paint together.
  const pending = new Set<number>();
  const flush = () => {
    for (const key of pending) sorted[Math.floor(key / SAMPLES)].ink.paint[key % SAMPLES] = -1;
    pending.clear();
  };
  for (let id = first + 1; id < raw.length; id++) {
    if (id % 32768 === 0 || work >= 65536) {
      await yieldToOthers();
      if (stop()) return LIMITED;
      work = 0;
    }
    if (raw.groupAt && !fills[raw.groupAt(id)]) continue;
    const path = raw.path(id);
    if (!fills[path.group]) continue;
    const group = page.groups[path.group];
    if (compound !== group.compoundFill) { flush(); compound = group.compoundFill; }
    const box = emptyBox();
    for (let k = path.start; k < path.start + path.count; k++) extendBox(box, points[2 * k], points[2 * k + 1]);
    work += path.count;
    for (let index = 0; index < sorted.length; index++) {
      const { box: b, ink } = sorted[index];
      if (b.x0 > box.x1) break;
      if (b.x1 < box.x0 || b.y0 > box.y1 || b.y1 < box.y0) continue;
      for (let j = 0; j < SAMPLES; j++) {
        const p = ink.samples[j];
        if (ink.paint[j] < 0 || ink.paint[j] >= id || p.x < box.x0 || p.x > box.x1 || p.y < box.y0 || p.y > box.y1) continue;
        if ((work += path.count) >= 65536) {
          await yieldToOthers();
          if (stop()) return LIMITED;
          work = 0;
        }
        if (!pointInRing(p, points, path.start, path.count)) continue;
        if (compound === undefined) ink.paint[j] = -1;
        else {
          const key = index * SAMPLES + j;
          if (!pending.delete(key)) pending.add(key);
        }
      }
    }
  }
  flush();
  // The complete shape was verified above. A label can hide part of a diffuser,
  // but a sliver or just one side of a square is too little even for a suggestion.
  const visible = ({ ink }: { ink: Ink }) => sampleCount(ink) >= 0.4 * SAMPLES &&
    (!ink.inset || sampleCount(ink.inset) >= 0.7 * SAMPLES);
  if (!visible(found[0])) return [];
  return found.filter(visible).map(c => c.shape.box);
}

export async function recoverOutline(page: OutlinePage, raw: OutlineSource, point: OutlineTap, picked: Box | undefined,
  stop: () => boolean): Promise<{ found: Box[]; limited: boolean } | typeof LIMITED | null> {
  if (stop()) return null;
  const layerShown = shownGroups(page);
  const mask = page.groups.map((g) => !!g.fill && isNearWhite(g.color));
  const usable = page.groups.map((g, i) => (!g.ambiguousFill || mask[i]) && !g.knockout && layerShown[i]);
  const stroke = page.groups.map((g) => !g.fill && !!parseHexColor(g.color) && (!isNearWhite(g.color) || faintOutline(g.color)));
  const eligible = (p: VectorPath) => p.count >= 4 && p.count <= 128 && !p.clipped && usable[p.group] &&
    (mask[p.group] ? p.closed : !p.closed && !p.filled && stroke[p.group]);
  const ink = (o: Outline): Ink | typeof LIMITED | null => o.mask ? outlineInk(page, raw, o, usable, stop)
    : { color: page.groups[raw.path(o.anchor).group].color, paint: o.paint, samples: o.samples };
  const seeds: Outline[] = [];
  let trials = 0, visited = 0, scanned = 0, previousRange = -1;
  // The compact directory indexes the first vertex. Include the far corner of an
  // off-centre symbol, searching nearby cells first on heavily hatched pages.
  for (const range of [MAX_EDGE / 3, MAX_EDGE / 2, MAX_EDGE / 2 + MAX_OFFSET]) {
    for (const id of raw.nearby({ x0: point.x - range, x1: point.x + range, y0: point.y - range, y1: point.y + range })) {
      if (++scanned % 256 === 0 && stop()) return LIMITED;
      const path = raw.path(id);
      const dx = Math.abs(page.points[2 * path.start] - point.x), dy = Math.abs(page.points[2 * path.start + 1] - point.y);
      if (Math.max(dx, dy) > range || Math.max(dx, dy) <= previousRange) continue;
      if (++visited > 32768) return LIMITED;
      if (!eligible(path)) continue;
      if (picked && !mask[path.group] && isNearWhite(page.groups[path.group].color)) continue;
      if (++trials > 2048 || stop()) return LIMITED;
      const shape = trace(page.points, raw, id, mask[path.group], !!page.groups[path.group].ambiguousFill);
      if (!shape || (picked && (span(shape.box) < 2 * span(picked) ||
        !pointInRing(boxCentre(picked), shape.ring, 0, shape.ring.length / 2)))) continue;
      // A tiny symbol at fit-to-page zoom can be just five pixels across. Allow
      // rounding towards the edge inside a mask whose ink is checked separately.
      const edge = span(shape.box);
      const reach = Math.min(MAX_OFFSET, (shape.mask && edge < point.radiusOnPage ? 0.45 : 0.36) * edge);
      if (distance(point, boxCentre(shape.box)) > reach || !pointInRing(point, shape.ring, 0, shape.ring.length / 2)) continue;
      if (!seeds.some((s) => distance(boxCentre(s.box), boxCentre(shape.box)) < 0.5 && Math.abs(s.length - shape.length) < 1)) seeds.push(shape);
    }
    if (seeds.length) break;
    previousRange = range;
  }
  if (!seeds.length) return null;
  if (page.texts.length > 20000) return LIMITED;
  seeds.sort((a, b) => distance(point, boxCentre(a.box)) / span(a.box) - distance(point, boxCentre(b.box)) / span(b.box));
  const captions = page.texts.map(t => ({ ...textCentre(t), width: Math.abs(t.width), str: t.str }));
  const label = (o: Outline) => normalizedLettering(captions.filter((t) =>
    boxContains(o.box, t) && t.width <= span(o.box) && pointInRing(t, o.ring, 0, o.ring.length / 2)).map((t) => t.str));
  for (const seed of seeds.slice(0, 3)) {
    if (stop()) break;
    const model = ink(seed);
    if (model === LIMITED) return LIMITED;
    if (!model) continue;
    const anchor = raw.path(seed.anchor);
    const possible = usable.map((shown, group) => shown && (seed.mask ? mask[group] : group === anchor.group));
    const found = [{ shape: seed, ink: model }];
    const text = label(seed);
    if (text && seed.mask && (anchor.count <= 6 || page.groups[anchor.group].ambiguousFill)) continue;
    let limited = false, tries = 0;
    for (let i = 0; i < raw.length; i++) {
      if (i % 32768 === 0) {
        await yieldToOthers();
        if (stop()) { limited = true; break; }
      }
      if (raw.groupAt && !possible[raw.groupAt(i)]) continue;
      const p = raw.path(i);
      if (!possible[p.group] || !eligible(p)) continue;
      if (++tries % 256 === 0) {
        await yieldToOthers();
        if (stop() || tries > 100_000) { limited = true; break; }
      }
      const shape = trace(page.points, raw, i, seed.mask, !!page.groups[p.group].ambiguousFill);
      if (!shape || (model.inset
        ? !similarHousing(seed.box, shape.box) || page.groups[p.group].compoundFill === undefined
        : !resembles(seed, shape))) continue;
      const at = boxCentre(shape.box);
      if (found.some(({ shape: { box: b } }) => distance(at, boxCentre(b)) < 0.4 * span(b))) continue;
      const pen = ink(shape);
      if (pen === LIMITED) { limited = true; break; }
      if (!pen || penDifference(model.color, pen.color) > PEN_DIFFERENCE || text !== label(shape)) continue;
      if (model.inset ? !pen.inset || !resembles(model.inset, pen.inset) : pen.inset) continue;
      found.push({ shape, ink: pen });
      if (found.length >= IDENTICAL_SYMBOLS_LIMITS.occurrences) { limited = true; break; }
    }
    if (found.length > 1) {
      const boxes = await printedBoxes(page, raw, found, layerShown, stop);
      if (boxes === LIMITED) return LIMITED;
      if (boxes.length > 1) return { found: boxes, limited };
    }
    if (limited) return LIMITED;
  }
  return null;
}
