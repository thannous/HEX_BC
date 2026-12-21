import { drawingTextOverImages } from "@/lib/takeoff/count-mark-labels";
import { checkNetworkDiameter } from "@/lib/takeoff/rules/network-diameters";
import { isDarkColor, isGrey, isNearWhite } from "@/lib/takeoff/vectors/colors";
import {
  MM_PER_POINT, SegmentIndex, boxContains, boxesOverlap, distance, distanceToSegment,
  orientation, orientationGap, segmentEntersBox, textCentre, textFrame, type Box, type Point, type Segment,
} from "@/lib/takeoff/vectors/geometry";
import { readLabelBlocks, type LabelBlock } from "@/lib/takeoff/vectors/labels";
import { labelLegendBoxes } from "@/lib/takeoff/vectors/legend";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import { pipeIdentity, pipeTip } from "@/lib/takeoff/vectors/pipe-gaps";
import { isRasterExtraction } from "@/lib/takeoff/vectors/pipeline";
import { cartoucheScale } from "@/lib/takeoff/vectors/scale";
import { printedSize } from "@/lib/takeoff/vectors/vocabulary";
import type { LabSideHint } from "./contracts";

// A hint is a pair of straight, coextensive coloured strokes near a compatible label
// or one joint away from a directly labelled pair.
// The ink and the gap do not establish network, nominal size or material. Never add
// these lengths to the vector totals or use them to calibrate a drawing.
const CELL = 14; // maximum separation in paper points
const MATCH = 0.035; // compare both ends at the extractor's 0.01 pt precision
const MAX_GUIDES = 30_000, MAX_CHORDS = 500_000, MAX_COMPARISONS = 2_000_000;
type Side = Segment & { length: number; x: number; y: number; group: number; matches: number };
type Pair = { a: Side; b: Side; gap: number };
type Tube = Pair & { axis: Segment; near: LabelBlock[]; marks: LabelBlock[]; ambiguous: boolean };
type Tip = ReturnType<typeof pipeTip>;
type Budget = { left: number };

// Account for every spatial lookup, including searches inside a candidate joint.
// Exhaustion invalidates the whole reading, never just the last neighbourhood.
function nearby(index: SegmentIndex, at: Point, radius: number, budget: Budget) {
  const ids = index.near(at, radius);
  budget.left -= ids.length;
  return budget.left < 0 ? null : ids;
}

function separation(a: Side, b: Side) {
  if (a.group !== b.group || Math.abs(a.length - b.length) > MATCH) return;
  const dx = (a.x1 - a.x0) / a.length, dy = (a.y1 - a.y0) / a.length;
  const along = (b.x - a.x) * dx + (b.y - a.y) * dy;
  if (Math.abs(along) > MATCH || Math.abs(dx * (b.y1 - b.y0) - dy * (b.x1 - b.x0)) > MATCH) return;
  const gap = Math.abs((b.y - a.y) * dx - (b.x - a.x) * dy);
  if (gap > CELL || gap < 0.4 || gap * 2 > a.length) return;
  return gap;
}

// Index midpoints, keeping a match only when neither stroke has another partner.
// On a dense hatch, drop the supplemental reading instead of returning a prefix.
function pairSides(model: PageModel) {
  const { extraction: p } = model;
  const ink = p.groups.map(g => !g.dash && !g.fill && /^#[0-9a-f]{6}$/i.test(g.color) && !isGrey(g.color) && !isNearWhite(g.color));
  const neutral = p.groups.map(g => !g.dash && !g.fill && isGrey(g.color) && isDarkColor(g.color));
  const grid = new Map<string, Side[]>();
  const known = new Set<string>();
  const pairs: Pair[] = [], sides: Side[] = [], guides: Segment[] = [], short: number[] = [];
  for (const [id, path] of p.paths.entries()) {
    if ((!ink[path.group] && !neutral[path.group]) || path.closed || path.count !== 2 || path.clipped) continue;
    const i = path.start * 2;
    const x0 = p.points[i], y0 = p.points[i + 1], x1 = p.points[i + 2], y1 = p.points[i + 3];
    if (Math.min(x0, x1, y0, y1) < 0 || Math.max(x0, x1) > p.width || Math.max(y0, y1) > p.height) continue;
    const length = Math.hypot(x1 - x0, y1 - y0);
    if (neutral[path.group]) {
      if (length < 4 || length > 140) continue;
      if (guides.length >= MAX_GUIDES) return null;
      guides.push({ x0, y0, x1, y1 });
      continue;
    }
    if (length < 5) {
      if (length <= MATCH) continue;
      if (short.length >= MAX_CHORDS) return null;
      short.push(model.pathSegment[id]);
      continue;
    }
    const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
    const key = x0 < x1 || (x0 === x1 && y0 < y1) ? [path.group, x0, y0, x1, y1].join() : [path.group, x1, y1, x0, y0].join();
    if (known.has(key)) continue;
    if (known.size === 30_000) return null;
    known.add(key);
    const a = { x0, y0, x1, y1, x, y, group: path.group, length, matches: 0 };
    sides.push(a);
    const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL);
    for (let u = gx - 1; u <= gx + 1; u++) for (let v = gy - 1; v <= gy + 1; v++) {
      const cell = grid.get(u + ":" + v);
      if (!cell) continue;
      for (const b of cell) {
        const gap = separation(a, b);
        if (!gap) continue;
        if (++b.matches === 1 && a.matches === 0) pairs.push({ a, b, gap });
        a.matches++;
      }
    }
    const cell = grid.get(gx + ":" + gy) ?? [];
    if (cell.length >= 128) return null;
    cell.push(a);
    grid.set(gx + ":" + gy, cell);
  }
  return { pairs: pairs.filter(({ a, b }) => a.matches === 1 && b.matches === 1), sides, guides, short };
}

function centreLine({ a, b }: Pair) {
  const aligned = (a.x1 - a.x0) * (b.x1 - b.x0) + (a.y1 - a.y0) * (b.y1 - b.y0) > 0;
  return {
    x0: (a.x0 + (aligned ? b.x0 : b.x1)) / 2, y0: (a.y0 + (aligned ? b.y0 : b.y1)) / 2,
    x1: (a.x1 + (aligned ? b.x1 : b.x0)) / 2, y1: (a.y1 + (aligned ? b.y1 : b.y0)) / 2,
  };
}

// Only a single straight leader leaving the actual glyphs. Do not follow a
// chain of grey lines through a crowded detail or choose between two tips.
function straightTips(block: LabelBlock, guides: SegmentIndex, budget: Budget) {
  const { box, glyphs, centre } = block;
  const radius = Math.max(box.x1 - box.x0, box.y1 - box.y0) + 1.2 * block.height;
  if (radius > 160 || glyphs.length > 8) return null;
  const ids = nearby(guides, centre, radius, budget);
  if (!ids || ids.length > 512) return null;
  const touches = (x: number, y: number) => glyphs.some(g => {
    const f = textFrame(g.angle), margin = 1.2 * g.height;
    const along = f.along(x - g.x, y - g.y), up = f.up(x - g.x, y - g.y);
    return along >= -margin && along <= g.width + margin && up >= -margin && up <= g.height + margin;
  });
  const tips: Point[] = [];
  for (const id of ids) {
    const { x0, y0, x1, y1 } = guides.at(id);
    const start = touches(x0, y0), end = touches(x1, y1);
    if (start !== end) tips.push(start ? { x: x1, y: y1 } : { x: x0, y: y0 });
    if (tips.length > 8) return null;
  }
  return tips;
}

// Proximity alone retains the original hint. A nominal-to-outer correspondence or
// a further joint needs a unique landing on the axis or an inline inscription.
function markTubes(tubes: Tube[], labels: LabelBlock[], mm: number, guides: SegmentIndex, budget: Budget) {
  const radius = Math.min(1, MATCH * mm);
  for (const block of labels) {
    const { label, centre, height } = block;
    const tips = straightTips(block, guides, budget);
    if (budget.left < 0) return false;
    const pointed: Tube[] = [], inline: Tube[] = [];
    for (const tube of tubes) {
      const d = distanceToSegment(centre, tube.axis);
      if (d > Math.min(140, 20 * height)) continue;
      if (label.network && label.dn && Math.abs(label.dn - tube.gap * mm) <= radius) tube.near.push(block);
      if (!tips) {
        tube.ambiguous = true;
        continue;
      }
      if (tips.some(t => distanceToSegment(t, tube.axis) <= MATCH)) pointed.push(tube);
      if (d <= 2.5 * height && orientationGap(orientation(tube.axis), block.angle) <= Math.PI / 18) inline.push(tube);
    }
    const targets = pointed.length ? pointed : inline;
    if (targets.length !== 1 || block.superposed) {
      for (const tube of targets) tube.ambiguous = true;
      continue;
    }
    targets[0].marks.push(block);
  }
  for (const tube of tubes) {
    if (tube.ambiguous || !tube.marks.length || !pipeIdentity([...tube.marks, ...tube.near])) continue;
    for (const block of tube.marks) {
      const { label } = block;
      if (!label.network || !label.material || !label.dn || label.notation !== "DN" || tube.near.includes(block)) continue;
      const check = checkNetworkDiameter(label.network, label.material, printedSize(label.dn, label.notation));
      if (check.status === "compatible" && Math.abs(check.size.od_mm - tube.gap * mm) <= radius) tube.near.push(block);
    }
  }
  return true;
}

function nearbySize(near: LabelBlock[]) {
  const source = near[0]?.label;
  if (!source?.dn || near.some(l => l.label.dn !== source.dn || l.label.notation !== source.notation)) return;
  return printedSize(source.dn, source.notation);
}

function railEnds(pair: Pair, tip: Tip) {
  const nearest = (s: Side) => {
    const start = { x: s.x0, y: s.y0 }, end = { x: s.x1, y: s.y1 };
    return distance(tip.at, start) < distance(tip.at, end) ? start : end;
  };
  const a = nearest(pair.a), b = nearest(pair.b);
  return (a.x - tip.at.x) * tip.y > (a.y - tip.at.y) * tip.x ? [a, b] : [b, a];
}

// Both tips face into the bend, so left at one end meets right at the other.
// Follow each rail from end to end. Every chord must advance towards the
// destination in the original pen. Neither an end cap nor a fork proves a turn.
function drawnElbow(a: Pair, p: Tip, b: Pair, q: Tip, chords: SegmentIndex, style: (id: number) => number, budget: Budget) {
  function connected(from: Point, to: Point) {
    let at = from;
    for (;;) {
      const ids = nearby(chords, at, MATCH, budget);
      if (!ids) return null;
      const remaining = distance(at, to);
      let next: Point | undefined;
      for (const id of ids) {
        if (style(id) !== a.a.group) continue;
        const s = chords.at(id);
        const u = { x: s.x0, y: s.y0 }, v = { x: s.x1, y: s.y1 };
        const [start, end] = distance(at, u) < distance(at, v) ? [u, v] : [v, u];
        if (distance(at, start) > MATCH || distance(end, to) >= remaining - MATCH) continue;
        const dx = end.x - start.x, dy = end.y - start.y;
        const leave = dx * p.x + dy * p.y, enter = -dx * q.x - dy * q.y;
        if (Math.min(leave, enter) < -MATCH || (at === from && leave <= MATCH) || (distance(end, to) <= MATCH && enter <= MATCH)) continue;
        if (next && distance(next, end) > 0) return false;
        next = end;
      }
      if (!next) return false;
      if (distance(next, to) <= MATCH) return true;
      at = next;
    }
  }
  const [leftA, rightA] = railEnds(a, p), [leftB, rightB] = railEnds(b, q);
  return connected(leftA, rightB) && connected(rightA, leftB);
}

// A centre stroke or an outer jacket may end flush with a rail. It follows
// the same arm back from its end. A branch or a crossing extends beyond it.
function followsArm(line: Segment, tip: Tip) {
  const first = (line.x0 - tip.at.x) * tip.x + (line.y0 - tip.at.y) * tip.y;
  const last = (line.x1 - tip.at.x) * tip.x + (line.y1 - tip.at.y) * tip.y;
  return Math.abs(Math.max(first, last)) <= MATCH
    && Math.abs((line.x1 - line.x0) * tip.y - (line.y1 - line.y0) * tip.x) <= MATCH;
}

// Check the open length between the ends in the tube's own frame. A tee
// ending on a face and a through-going crossing both interrupt the link.
function crossedBody(tube: Tube, tubes: Tube[]) {
  const { at, x, y, length } = pipeTip(tube.axis, 1);
  const body = { x0: MATCH, x1: length - MATCH, y0: -tube.gap / 2 - MATCH, y1: tube.gap / 2 + MATCH };
  return tubes.some(({ axis }) => {
    const dx = at.x - axis.x0, dy = at.y - axis.y0, ex = at.x - axis.x1, ey = at.y - axis.y1;
    const start = dx * y - dy * x, end = ex * y - ey * x;
    return Math.abs(start - end) > MATCH && segmentEntersBox(dx * x + dy * y, start, ex * x + ey * y, end, body);
  });
}

function linkedSizes(model: PageModel, tubes: Tube[], sides: Side[], short: number[], boxes: Box[], budget: Budget) {
  const sizes = new Map<Tube, string>();
  const axes = new SegmentIndex(tubes.map(t => t.axis), model.extraction.width);
  const ink = new SegmentIndex(sides, model.extraction.width);
  const crossings = new Map<Tube, boolean>();
  function crossed(tube: Tube) {
    const known = crossings.get(tube);
    if (known !== undefined) return known;
    budget.left -= tubes.length;
    if (budget.left < 0) return null;
    const result = crossedBody(tube, tubes);
    crossings.set(tube, result);
    return result;
  }
  let chords: SegmentIndex | undefined;
  function joins(a: Tube, p: Tip, b: Tube, q: Tip) {
    const gap = Math.min(a.gap, b.gap);
    const dx = q.at.x - p.at.x, dy = q.at.y - p.at.y, span = Math.hypot(dx, dy);
    const dot = p.x * q.x + p.y * q.y;
    if (dot > 0.015 || span > 3 * gap) return false;
    const first = dx * p.x + dy * p.y, last = -dx * q.x - dy * q.y;
    if (Math.min(first, last) < -MATCH || Math.abs(first - last) > MATCH) return false;
    if (dot < -0.9998) {
      if (span > Math.min(2, gap) || Math.abs(dx * p.y - dy * p.x) > MATCH || Math.abs(dx * q.y - dy * q.x) > MATCH) return false;
    } else if (span > MATCH) {
      const bendRadius = span / Math.sqrt(2 * (1 + dot));
      if (bendRadius < gap / 2 || bendRadius > 2 * gap) return false;
      chords ??= new SegmentIndex(short.map(id => model.segments[id]), model.extraction.width, 6);
      const style = (id: number) => model.segmentStyle[short[id]];
      const joined = drawnElbow(a, p, b, q, chords, style, budget);
      if (!joined) return joined;
    }
    const middle = { x: p.at.x + dx / 2, y: p.at.y + dy / 2 }, reach = (span + gap) / 2 + MATCH;
    const joint = { x0: middle.x - reach, y0: middle.y - reach, x1: middle.x + reach, y1: middle.y + reach };
    budget.left -= boxes.length;
    if (budget.left < 0) return null;
    if (boxes.some(box => boxesOverlap(box, joint))) return false;
    // A third arm, a through-going axis or a stray stroke at the joint vetoes it.
    const arms = nearby(axes, middle, reach, budget);
    if (!arms) return null;
    if (arms.some(id => {
      const axis = axes.at(id);
      return tubes[id] !== a && tubes[id] !== b && distanceToSegment(middle, axis) <= reach
        && !(followsArm(axis, p) && distanceToSegment(p.at, axis) <= MATCH)
        && !(followsArm(axis, q) && distanceToSegment(q.at, axis) <= MATCH);
    })) return false;
    const strokes = nearby(ink, middle, reach, budget);
    if (!strokes) return null;
    return !strokes.some(id => {
      const s = sides[id];
      return s !== a.a && s !== a.b && s !== b.a && s !== b.b && distanceToSegment(middle, s) <= reach
        && !followsArm(s, p) && !followsArm(s, q);
    });
  }
  for (const tube of tubes) {
    if (tube.near.length || tube.ambiguous || tube.marks.length) continue;
    const neighbours = new Set<Tube>();
    for (const end of [0, 1] as const) {
      const p = pipeTip(tube.axis, end);
      const candidates = nearby(axes, p.at, 3 * tube.gap, budget);
      if (!candidates) return null;
      for (const id of candidates) {
        const other = tubes[id];
        if (other === tube || tube.a.group !== other.a.group || Math.abs(tube.gap - other.gap) > MATCH) continue;
        if (!other.near.length && !other.marks.length && !other.ambiguous) continue;
        for (const side of [0, 1] as const) {
          const joined = joins(tube, p, other, pipeTip(other.axis, side));
          if (joined === null) return null;
          if (joined) {
            neighbours.add(other);
            break;
          }
        }
      }
    }
    const adjacent = [...neighbours];
    if (adjacent.some(t => t.ambiguous) || !adjacent.some(t => t.marks.some(l => t.near.includes(l)))) continue;
    const evidence = adjacent.flatMap(t => [...t.near, ...t.marks]);
    const size = nearbySize(adjacent.flatMap(t => t.near));
    if (!size || !pipeIdentity(evidence)) continue;
    // A tee on the labelled arm also interrupts the path to the joint.
    const blocked = [tube, ...adjacent].some(t => crossed(t) !== false);
    if (budget.left < 0) return null;
    if (!blocked) sizes.set(tube, size);
  }
  return sizes;
}

export function pairedStrokeHints(model: PageModel, excluded: Box[]): LabSideHint[] | null {
  const { extraction: p } = model;
  if (!p.paths.length || p.layers.some(l => !l.visible) || (isRasterExtraction(p) && !drawingTextOverImages(p))) return [];
  if (p.texts.length > 30_000 || excluded.length > 200) return null;
  const sheet = { x0: 0, y0: 0, x1: p.width, y1: p.height };
  const texts = p.texts.filter(t => boxContains(sheet, textCentre(t)));
  const { scale, multipleScales } = cartoucheScale(texts);
  if (!scale?.labelled || multipleScales) return [];
  const boxes = [...excluded, ...labelLegendBoxes(model)];
  if (boxes.length > 200) return null;
  const labels = readLabelBlocks(texts).filter(({ centre }) => !boxes.some(box => boxContains(box, centre)));
  if (!labels.some(({ label }) => label.network && label.dn)) return [];
  if (labels.length > 2000) return null;
  const strokes = pairSides(model);
  if (!strokes || strokes.pairs.length * labels.length > MAX_COMPARISONS) return null;
  const { pairs, sides, short, guides } = strokes;
  const crosses = (r: Segment) => boxes.some(box => segmentEntersBox(r.x0, r.y0, r.x1, r.y1, box));
  const tubes: Tube[] = [];
  for (const pair of pairs) {
    const axis = centreLine(pair);
    if (crosses(pair.a) || crosses(pair.b) || crosses(axis)) continue;
    tubes.push({ ...pair, axis, near: [], marks: [], ambiguous: false });
  }
  if (tubes.length < 2) return [];
  if (sides.reduce((cells, s) => cells + (2 + Math.abs(s.x1 - s.x0) / 24) * (2 + Math.abs(s.y1 - s.y0) / 24), 0) > MAX_COMPARISONS) return null;
  const budget = { left: MAX_COMPARISONS - tubes.length * labels.length };
  const leaders = new SegmentIndex(guides.filter(g => !crosses(g)), p.width);
  if (!markTubes(tubes, labels, MM_PER_POINT * scale.denominator, leaders, budget)) return null;
  const linked = linkedSizes(model, tubes, sides, short, boxes, budget);
  if (!linked) return null;
  const groups = new Map<string, LabSideHint>();
  const axes = new Set<string>();
  for (const tube of tubes.sort((u, v) => v.a.length - u.a.length)) {
    const size = nearbySize(tube.near) ?? linked.get(tube);
    if (!size) continue;
    const { a, b, axis: axisLine } = tube;
    const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
    const color = p.groups[a.group].color;
    const { x0, y0, x1, y1 } = axisLine;
    const sign = x0 < x1 || (x0 === x1 && y0 < y1) ? 1 : -1;
    const axis = [x, y, sign * (x1 - x0), sign * (y1 - y0)].map(v => v.toFixed(2)).join();
    if (axes.has(axis)) continue;
    axes.add(axis);
    const key = [color, size].join();
    const g = groups.get(key) ?? { color, nearby_size: size, pairs: 0, paper_mm: 0,
      x_pct: Math.round(1000 * x / p.width) / 10, y_pct: Math.round(1000 * y / p.height) / 10 };
    g.paper_mm += (a.length + b.length) / 2 * MM_PER_POINT;
    g.pairs++;
    if (linked.has(tube)) g.linked_pairs = (g.linked_pairs ?? 0) + 1;
    groups.set(key, g);
  }
  // An isolated pair can be a fitting, a joint or an equipment detail.
  return [...groups.values()].filter(g => g.pairs > 1).map(g => ({ ...g, paper_mm: Math.round(g.paper_mm * 100) / 100 }))
    .sort((a, b) => b.paper_mm - a.paper_mm);
}
