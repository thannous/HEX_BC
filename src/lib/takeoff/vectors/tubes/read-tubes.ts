import { NETWORK_CODES, type MaterialCode, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { boxContains, distance, distanceToSegment, MM_PER_POINT, SegmentIndex, type SegmentGrid, type Box, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import { isMeasuredNetwork, type GroupClass } from "@/lib/takeoff/vectors/classify";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import { axisPoint, pairOf, RailIndex, railsOf, type Pen, type Rail, type RailPair, type Strokes } from "@/lib/takeoff/vectors/tubes/rails";
import { sizesDrawn, type DrawnWidth } from "@/lib/takeoff/vectors/tubes/drawn-sizes";
import { chooseSizeSystems, fluidOf, GAP_MAX_PT, GAP_MIN_PT, isHalfTube, matchingPairs, OVERLAP_MIN_PT, readPipeDrawing, readPrintedNames, roundingOf, widthTolerance, type LabelledPair, type PrintedName, type SizedLabel } from "@/lib/takeoff/vectors/tubes/tube-labels";
import type { SizeNotation } from "@/lib/takeoff/vectors/vocabulary";

/** What a pen draws at one outer diameter. */
type Size = {
  outer: number;
  /** The network, or the code the plan prints for a fluid outside the nomenclature; null while nothing names the pen. */
  fluid: string | null;
  network: NetworkCode | null;
  dn: number;
  notation: SizeNotation | null;
  material: MaterialCode | null;
  /** Labels ending in such a tube; 0 for a size the page prints elsewhere for this network, −1 for one only the drawing shows. */
  votes: number;
};

export type Tube = Omit<Size, "votes"> & {
  segment: Segment;
  pen: number;
  color: string;
  /** Bridged under a wall or a symbol: nothing is drawn there. */
  bridge?: true;
};

/** A label and where its leader ends in a tube of its size. */
export type TubeLanding = { label: SizedLabel; pen: number; outer: number; tip: Point };
export type TubeReading = {
  tubes: Tube[];
  landings: TubeLanding[];
  pens: Array<{ pen: Pen; sizes: Size[] }>;
  labels: SizedLabel[];
  axisDrawn: boolean;
  strokes: Strokes;
};

const tally = <K>(counts: Map<K, number>, key: K, by = 1) => counts.set(key, (counts.get(key) ?? 0) + by);
function leading<K>(counts: ReadonlyMap<K, number>): { key: K; count: number; total: number } | null {
  let best: { key: K; count: number } | null = null, total = 0;
  for (const [key, count] of counts) {
    total += count;
    if (!best || count > best.count) best = { key, count };
  }
  return best && { ...best, total };
}

/** Waste and soil water share their pipes on many plans. */
const FAMILY: Readonly<Record<string, string>> = { EU: "EUV", EV: "EUV", RECS: "ECS" };
const familyOf = (fluid: string) => FAMILY[fluid] ?? fluid;

const AXIS_OFFSET_PT = 0.15;
const AXIS_REACH_PT = 3.2;
const AXIS_ANGLE = 0.03;
/** A shorter edge is a fitting's. */
const WIDTH_STROKE_PT = 4;

/** Whether a stroke of the pen runs along the axis of a pair, as a tube's own axis line does. */
function hasAxis(pair: RailPair, axes: RailIndex) {
  let hits = 0;
  for (const share of [0.25, 0.5, 0.75]) {
    const at = axisPoint(pair, pair.from + (pair.to - pair.from) * share);
    if (axes.near(at, AXIS_REACH_PT).some((id) => {
      const rail = axes.rails[id];
      return Math.abs(rail.ux * pair.a.uy - rail.uy * pair.a.ux) < AXIS_ANGLE
        && Math.abs((at.x - rail.x0) * rail.uy - (at.y - rail.y0) * rail.ux) < AXIS_OFFSET_PT
        && distanceToSegment(at, rail) <= AXIS_REACH_PT;
    })) hits += 1;
  }
  return hits >= 2;
}

type Vote = { pen: number; outer: number; label: SizedLabel; pair: LabelledPair };
const familyOfLabel = (block: LabelBlock) => { const fluid = fluidOf(block); return fluid === null ? null : familyOf(fluid); };
const sizeKey = (block: LabelBlock) => JSON.stringify([fluidOf(block), block.label.dn, block.label.notation, block.label.material]);

const named = (fluid: string | null) => ({ fluid, network: NETWORK_CODES.find((code) => code === fluid) ?? null });

/** What the legend, the layers, the dossier or a member say a pen draws; the label votes of its strokes are read again here. */
function saidNetworks(model: PageModel, classes: readonly GroupClass[], penOfStyle: readonly number[]) {
  const said = new Map<number, Set<NetworkCode>>();
  penOfStyle.forEach((pen, style) => {
    const entry = classes[model.groupOf[style]];
    if (pen < 0 || !entry || entry.source === "label") return;
    const named = isMeasuredNetwork(entry) ? [entry.class] : entry.candidates;
    if (named.length) said.set(pen, new Set([...(said.get(pen) ?? []), ...named]));
  });
  return said;
}

const NAMES_MIN = 3, NAMES_SHARE = 0.8;

/** A code printed again and again inside the tubes of a pen names it, whatever the legend was read to say. */
function printedNetworks(names: readonly PrintedName[], pens: readonly Pen[]) {
  const counts = new Map<number, Map<string, number>>();
  for (const { fluid, pairs } of names) for (const pen of new Set(pairs.map((pair) => pair.pen))) {
    if (pens[pen].neutral) continue;
    let own = counts.get(pen);
    if (!own) counts.set(pen, own = new Map());
    tally(own, fluid);
  }
  const found = new Map<number, NetworkCode>();
  for (const [pen, own] of counts) {
    const best = leading(own)!, { network } = named(best.key);
    if (network && best.count >= NAMES_MIN && best.count >= NAMES_SHARE * best.total) found.set(pen, network);
  }
  return found;
}

/** A label ending where two tubes meet names the one its network is known to draw, not both. */
function castVotes(ballots: readonly Vote[][], said: ReadonlyMap<number, ReadonlySet<NetworkCode>>) {
  const families = new Map<number, Map<string, number>>();
  for (const ballot of ballots) for (const { pen, label } of ballot) {
    const family = familyOfLabel(label.block);
    if (family === null) continue;
    let counts = families.get(pen);
    if (!counts) families.set(pen, counts = new Map());
    tally(counts, family, 1 / ballot.length);
  }
  return ballots.flatMap((ballot) => {
    const family = ballot.length < 2 ? null : familyOfLabel(ballot[0].label.block);
    if (family === null) return ballot;
    const named = ballot.filter(({ pen }) => [...said.get(pen) ?? []].some((network) => familyOf(network) === family));
    const own = named.length ? named : ballot.filter(({ pen }) => leading(families.get(pen) ?? new Map<string, number>())?.key === family);
    return own.length ? own : ballot;
  });
}

/** What each pen draws, by outer diameter: the page's own labels decide. */
function readPenSizes(pens: readonly Pen[], labels: readonly SizedLabel[], votes: readonly Vote[],
  systems: ReturnType<typeof chooseSizeSystems>["systems"], said: ReadonlyMap<number, ReadonlySet<NetworkCode>>, drawn: ((pen: number) => DrawnWidth[]) | null, rounding: number) {
  const byPen = new Map<number, Vote[]>();
  for (const vote of votes) byPen.set(vote.pen, [...(byPen.get(vote.pen) ?? []), vote]);
  // Every size the page prints for a family of networks, or for pipes its labels do not name.
  const printed = new Map<string, Size>();
  for (const label of labels) {
    const { block, dn } = label, { notation, material } = block.label, fluid = fluidOf(block);
    const outer = systems.of(label).outerDiameter(dn);
    if (outer) printed.set(sizeKey(block), { outer, ...named(fluid), dn, notation, material, votes: 0 });
  }
  // A colour the legend or a member gives to one network draws its tubes, labelled or not, where axes prove them.
  if (drawn) said.forEach((networks, pen) => { if (!byPen.has(pen) && !pens[pen].neutral && new Set([...networks].map(familyOf)).size === 1) byPen.set(pen, []); });
  const result = new Map<number, Size[]>();
  for (const [pen, own] of byPen) {
    const { neutral } = pens[pen];
    // The legend, the layer or a member may have named the pen: a label printed beside another tube does not rename it.
    const names = said.has(pen) ? new Set([...said.get(pen)!].map(familyOf)) : null;
    const only = names?.size === 1 ? [...names][0] : null;
    const families = new Map<string, number>();
    let fluids = 0;
    for (const { label } of own) {
      const family = familyOfLabel(label.block);
      if (family !== null) fluids += 1;
      if (family !== null && (!names || names.has(family))) tally(families, family);
    }
    // Walls, texts and symbols are drawn in black and grey too: such ink draws tubes when named labels end between its edges.
    if (neutral && (fluids < 2 || own.filter(({ pair }) => pair.pair).length < 2)) continue;
    const main = leading(families) ?? (only ? { key: only, count: 0, total: 0 } : null);
    // The network a size of this pen takes when no label of its own names it: what the pen is said to draw, else its labels.
    const single = said.get(pen)?.size === 1 ? [...said.get(pen)!][0] : null;
    const usual = main && (single && familyOf(single) === main.key ? single : main.key);
    // A label may print a size alone, its network being the colour's: the pen's tubes wait for that name.
    const unnamed = own.length - fluids;
    if (!main && unnamed < 2) continue;
    const bySize = new Map<number, Vote[]>();
    for (const vote of own) bySize.set(vote.outer, [...(bySize.get(vote.outer) ?? []), vote]);
    const sizes: Size[] = [];
    const isNew = (outer: number) => sizes.every((size) => Math.abs(size.outer - outer) > widthTolerance(outer, rounding));
    for (const [outer, list] of bySize) {
      const counts = new Map<string, number>();
      for (const { label } of list) tally(counts, sizeKey(label.block));
      const first = leading(counts)!;
      if (neutral && first.count < 2) continue;
      const [fluid, dn, notation, material] = JSON.parse(first.key) as [string | null, number, SizeNotation | null, MaterialCode | null];
      const family = fluid === null ? null : familyOf(fluid);
      // A single label beside its pen's usual network is a leader ending on a crossing tube.
      const stray = main !== null && family !== main.key && (family === null || (first.count < 2 && (names ? !names.has(family) : main.count >= 3)));
      sizes.push({ outer, ...named(stray ? usual : fluid), dn, notation, material, votes: list.length });
    }
    for (const size of printed.values()) {
      const family = size.fluid === null ? null : familyOf(size.fluid), count = family === null ? unnamed : families.get(family) ?? 0;
      const prints = family === null ? unnamed >= 2 : count >= 2 || family === only || (count >= 1 && names?.has(family) === true);
      // The size is the page's, the network the pen's own: soil pipes of the sizes the page prints on waste pipes.
      if (prints && isNew(size.outer)) sizes.push(family === null || (single && family === familyOf(single)) ? { ...size, ...named(usual) } : size);
    }
    if (drawn && !neutral && (only || (main && main.count >= 3 && main.count >= 0.7 * main.total))) {
      const materials = new Map<MaterialCode | null, number>();
      for (const { label } of own) if (familyOfLabel(label.block) === main!.key) tally(materials, label.block.label.material);
      const others = drawn(pen).filter(({ width }) => isNew(width));
      for (const size of sizesDrawn(others, rounding, main!.key)) if (isNew(size.outer)) {
        sizes.push({ ...size, ...named(usual), material: leading(materials)?.key ?? null, votes: -1 });
      }
    }
    if (sizes.length) result.set(pen, sizes);
  }
  return result;
}

type Candidate = { pen: number; pair: RailPair; size: Size; error: number; length: number };

/** A row of short equal strokes: a grating, a stair, a hatch. */
function isGrating(rail: Rail, around: readonly Rail[]) {
  if (rail.length >= 25) return false;
  let alike = 0;
  for (const other of around) {
    if (other === rail || Math.abs(other.length - rail.length) >= 0.12 * rail.length) continue;
    const pair = pairOf(rail, other);
    if (pair && Math.abs(pair.gap) > GAP_MIN_PT && pair.to - pair.from > 0.8 * rail.length) alike += 1;
  }
  return alike >= 4;
}

/** The pairs of a pen's rails spaced by one of its sizes. */
function pairRails(pen: number, sizes: readonly Size[], index: RailIndex, axes: RailIndex | null, denominator: number, rounding: number): Candidate[] {
  const mm = MM_PER_POINT * denominator;
  const reach = Math.max(...sizes.map(({ outer }) => outer + widthTolerance(outer, rounding))) / mm;
  const { rails } = index;
  const found: Candidate[] = [];
  const met = new Int32Array(rails.length).fill(-1);
  const gratings = new Map<number, boolean>();
  const around = (id: number) => index.near({ x: (rails[id].x0 + rails[id].x1) / 2, y: (rails[id].y0 + rails[id].y1) / 2 }, reach + rails[id].length / 2).map((other) => rails[other]);
  const grating = (id: number) => {
    let known = gratings.get(id);
    if (known === undefined) gratings.set(id, known = rails[id].length < 25 && isGrating(rails[id], around(id)));
    return known;
  };
  const step = index.cell;
  rails.forEach((rail, id) => {
    const steps = Math.max(1, Math.ceil(rail.length / step));
    for (let k = 0; k < steps; k += 1) {
      const t = ((k + 0.5) / steps) * rail.length;
      for (const other of index.near({ x: rail.x0 + rail.ux * t, y: rail.y0 + rail.uy * t }, Math.max(reach, rail.length / steps / 2))) {
        // Each pair once, from its longer rail.
        if (met[other] === id || other === id) continue;
        met[other] = id;
        const second = rails[other];
        if (second.length > rail.length || (second.length === rail.length && other < id)) continue;
        const pair = pairOf(rail, second);
        if (!pair || pair.to - pair.from < OVERLAP_MIN_PT) continue;
        const width = Math.abs(pair.gap) * mm;
        for (const size of sizes) {
          const error = Math.abs(width - size.outer);
          if (error > (size.votes < 0 ? Math.max(0.35, rounding > 1 ? rounding : 0) : widthTolerance(size.outer, rounding))) continue;
          if (grating(id) || grating(other)) break;
          if (axes && !hasAxis(pair, axes)) break;
          const middle = axisPoint(pair, (pair.from + pair.to) / 2);
          if (isHalfTube(pair, index.near(middle, 1.6 * Math.abs(pair.gap)).map((near) => rails[near]))) break;
          found.push({ pen, pair, size, error: error / size.outer, length: pair.to - pair.from });
        }
      }
    }
  });
  return found;
}

/** The widths of the tubes a pen draws around their axes, whatever their size. */
function widthsAround(index: RailIndex, axes: RailIndex, mm: number): DrawnWidth[] {
  const { rails } = index, widths: DrawnWidth[] = [];
  rails.forEach((rail, id) => {
    if (rail.length < WIDTH_STROKE_PT) return;
    const middle = { x: (rail.x0 + rail.x1) / 2, y: (rail.y0 + rail.y1) / 2 };
    let best: { gap: number; pair: RailPair; other: number } | null = null;
    for (const other of index.near(middle, GAP_MAX_PT)) {
      if (other === id || rails[other].length < WIDTH_STROKE_PT) continue;
      const pair = pairOf(rail, rails[other]);
      if (!pair || pair.to - pair.from < 0.6 * Math.min(rail.length, rails[other].length)) continue;
      const gap = Math.abs(pair.gap);
      if (gap >= GAP_MIN_PT && gap <= GAP_MAX_PT && (!best || gap < best.gap) && hasAxis(pair, axes)) best = { gap, pair, other };
    }
    // Each tube once, from the first of its two edges.
    if (best && best.other > id) widths.push({ width: best.gap * mm, length: (best.pair.to - best.pair.from) * mm });
  });
  return widths;
}

const KNOWN_TUBES_MIN = 5;
/** A page that prints no size shows its habit by many tubes, not by a few triple lines. */
const AXIS_TUBES_MIN = 20;
/** Edges around an axis make up this much of the pens that draw tubes; the rest is fittings, hatches and hidden edges. */
const AXIS_SHARE_MIN = 0.25;

/** On a page without labels: whether the pens a legend or a member names draw tubes around their axes. */
function drawsAxes(pens: ReadonlyArray<{ edges: readonly Rail[]; tubes: readonly DrawnWidth[] }>, mm: number) {
  let edges = 0, around = 0;
  for (const pen of pens) {
    for (const { length } of pen.edges) if (length >= WIDTH_STROKE_PT) edges += length;
    for (const { length } of pen.tubes) around += (2 * length) / mm;
  }
  return pens.reduce((sum, { tubes }) => sum + tubes.length, 0) >= AXIS_TUBES_MIN && around >= AXIS_SHARE_MIN * edges;
}

const INSULATION_MM = { min: 14, max: 85 } as const;

/** The jacket around a tube is as parallel as the tube itself: a narrower tube on the same axis inside it. */
function withoutJackets(candidates: readonly Candidate[]) {
  const axisOf = ({ pair }: Candidate): Rail => {
    const from = axisPoint(pair, pair.from), to = axisPoint(pair, pair.to);
    return { x0: from.x, y0: from.y, x1: to.x, y1: to.y, ux: pair.a.ux, uy: pair.a.uy, length: pair.to - pair.from };
  };
  const index = new RailIndex(candidates.map(axisOf));
  return candidates.filter(({ size, pen }, id) => {
    const axis = index.rails[id];
    let inside = 0;
    for (const share of [0.2, 0.5, 0.8]) {
      const at = { x: axis.x0 + (axis.x1 - axis.x0) * share, y: axis.y0 + (axis.y1 - axis.y0) * share };
      if (index.near(at, 1).some((other) => {
        const inner = candidates[other], rail = index.rails[other], thicker = size.outer - inner.size.outer;
        return (inner.pen === pen || (size.fluid !== null && inner.size.fluid !== null && familyOf(inner.size.fluid) === familyOf(size.fluid))) && thicker >= INSULATION_MM.min && thicker <= INSULATION_MM.max
          && Math.abs(rail.ux * axis.uy - rail.uy * axis.ux) < AXIS_ANGLE
          && Math.abs((at.x - rail.x0) * rail.uy - (at.y - rail.y0) * rail.ux) < 0.12 && distanceToSegment(at, rail) <= AXIS_REACH_PT;
      })) inside += 1;
    }
    return inside < 2;
  });
}

type Interval = readonly [number, number];
function freeParts(taken: readonly Interval[] | undefined, from: number, to: number): Interval[] {
  let parts: Interval[] = [[from, to]];
  for (const [start, end] of taken ?? []) {
    parts = parts.flatMap(([a, b]): Interval[] => (end <= a || start >= b ? [[a, b]]
      : [...(start > a ? [[a, start] as const] : []), ...(end < b ? [[end, b] as const] : [])]));
  }
  return parts;
}

/** The two strokes of the insulation around a tube, dashed one by one: as far from its axis on both sides. */
function jacketRails(tube: Tube, rails: ReadonlyMap<number, RailIndex>, mm: number): Rail[] {
  const { x0, y0, x1, y1 } = tube.segment, length = lengthOf(tube), ux = (x1 - x0) / length, uy = (y1 - y0) / length;
  const least = (tube.outer + INSULATION_MM.min) / 2 / mm - 0.1, most = (tube.outer + INSULATION_MM.max) / 2 / mm;
  const found: Rail[] = [];
  const steps = Math.max(1, Math.ceil(length / 20));
  for (const index of rails.values()) {
    const sides = new Map<Rail, number>();
    for (let step = 0; step < steps; step += 1) {
      const t = ((step + 0.5) / steps) * length;
      for (const id of index.near({ x: x0 + ux * t, y: y0 + uy * t }, Math.max(most, length / steps / 2))) {
        const rail = index.rails[id];
        if (sides.has(rail) || Math.abs(rail.ux * uy - rail.uy * ux) > AXIS_ANGLE) continue;
        const dx = (rail.x0 + rail.x1) / 2 - x0, dy = (rail.y0 + rail.y1) / 2 - y0;
        const offset = dy * ux - dx * uy, along = dx * ux + dy * uy;
        if (Math.abs(offset) < least || Math.abs(offset) > most || along < -rail.length / 2 || along > length + rail.length / 2) continue;
        sides.set(rail, offset);
      }
    }
    const offsets = [...sides.values()];
    for (const [rail, offset] of sides) if (offsets.some((other) => Math.abs(other + offset) < 0.15)) found.push(rail);
  }
  return found;
}

/** Each stroke is the edge of one tube only: the best proven pairs take theirs first. */
function assignRails(candidates: Candidate[], pens: readonly Pen[], rails: ReadonlyMap<number, RailIndex>, mm: number): Tube[] {
  const rank = ({ size, length, error }: Candidate) => [size.votes > 1 ? 0 : 1, length >= 6 ? 0 : 1, error > 0.012 ? 1 : 0, -length];
  const ranked = candidates.map((candidate) => ({ candidate, rank: rank(candidate) }))
    .sort((left, right) => { for (let k = 0; k < 4; k += 1) if (left.rank[k] !== right.rank[k]) return left.rank[k] - right.rank[k]; return 0; });
  const taken = new Map<Rail, Interval[]>();
  const take = (rail: Rail, part: Interval) => { const list = taken.get(rail); if (list) list.push(part); else taken.set(rail, [part]); };
  const tubes: Tube[] = [];
  let jackets: Set<Rail> | null = null;
  for (const { candidate: { pair, pen, size } } of ranked) {
    const { a, b } = pair;
    if (size.votes <= 1) {
      // The insulation of two neighbours faces each other like the edges of a tube hardly any label names.
      jackets ??= new Set(tubes.flatMap((tube) => jacketRails(tube, rails, mm)));
      if (size.votes === 1 ? jackets.has(a) && jackets.has(b) : jackets.has(a) || jackets.has(b)) continue;
    }
    const onB = (t: number) => (a.x0 + a.ux * t - b.x0) * b.ux + (a.y0 + a.uy * t - b.y0) * b.uy;
    const { votes: _votes, ...identity } = size;
    void _votes;
    for (const [from, to] of freeParts(taken.get(a), pair.from, pair.to)) {
      const s0 = onB(from), s1 = onB(to), low = Math.min(s0, s1), high = Math.max(s0, s1);
      for (const [p, q] of freeParts(taken.get(b), low, high)) {
        if (q - p < 1) continue;
        const [start, end] = s1 > s0 ? [from + (p - low), from + (q - low)] : [to - (q - low), to - (p - low)];
        take(a, [start, end]);
        take(b, [p, q]);
        const head = axisPoint(pair, start), tail = axisPoint(pair, end);
        tubes.push({ ...identity, pen, color: pens[pen].color, segment: { x0: head.x, y0: head.y, x1: tail.x, y1: tail.y } });
      }
    }
  }
  return tubes;
}

const lengthOf = ({ segment: { x0, y0, x1, y1 } }: Pick<Tube, "segment">) => Math.hypot(x1 - x0, y1 - y0);
const endsOf = ({ segment: { x0, y0, x1, y1 } }: Tube): [Point, Point] => [{ x: x0, y: y0 }, { x: x1, y: y1 }];
const sameTube = (left: Tube, right: Tube) => left.fluid === right.fluid && left.outer === right.outer;

/** A piece shorter than its own width stands only beside a tube it continues. */
function withoutCrumbs(tubes: readonly Tube[], mm: number) {
  const index = new SegmentIndex(tubes.map(({ segment }) => segment), 1);
  const long = tubes.map((tube) => lengthOf(tube) >= (0.8 * tube.outer) / mm);
  return tubes.filter((tube, id) => {
    if (long[id]) return true;
    const reach = (1.6 * tube.outer) / mm + 3;
    return endsOf(tube).some((end) => index.near(end, reach).some((other) => other !== id && long[other] && sameTube(tube, tubes[other])
      && endsOf(tubes[other]).some((tip) => distance(tip, end) <= reach)));
  });
}

/**
 * Where a tube passes under a wall, a beam or another symbol, its edges stop and start again on the same line. Ink of
 * its own pen between them is a fitting, whose length is not the tube's.
 */
const BRIDGE_PT = { min: 0.5, max: 60 } as const;

function bridgeTubes(tubes: readonly Tube[], inkOf: (tube: Tube) => SegmentGrid, mm: number): Tube[] {
  const index = new SegmentIndex(tubes.map(({ segment }) => segment), 1);
  type End = { at: Point; ux: number; uy: number };
  /** An end of a tube and the way out of it. */
  const endOf = (id: number, side: 0 | 1): End => {
    const ends = endsOf(tubes[id]), at = ends[side], from = ends[1 - side], length = distance(at, from);
    return { at, ux: (at.x - from.x) / length, uy: (at.y - from.y) / length };
  };
  const nextOf = (id: number, side: 0 | 1) => {
    const end = endOf(id, side);
    let best: { id: number; side: 0 | 1; gap: number } | null = null;
    for (const other of index.near(end.at, BRIDGE_PT.max)) {
      if (other === id || !sameTube(tubes[id], tubes[other])) continue;
      for (const far of [0, 1] as const) {
        const facing = endOf(other, far);
        const dx = facing.at.x - end.at.x, dy = facing.at.y - end.at.y, gap = dx * end.ux + dy * end.uy;
        if (gap <= BRIDGE_PT.min || gap > BRIDGE_PT.max || facing.ux * end.ux + facing.uy * end.uy > -0.9998 || Math.abs(dy * end.ux - dx * end.uy) >= 0.6) continue;
        if (!best || gap < best.gap) best = { id: other, side: far, gap };
      }
    }
    return best;
  };
  const bridges: Tube[] = [];
  tubes.forEach((tube, id) => {
    for (const side of [0, 1] as const) {
      const next = nextOf(id, side);
      if (!next || next.id < id) continue;
      const back = nextOf(next.id, next.side);
      if (back?.id !== id) continue;
      const { at: from, ux, uy } = endOf(id, side), to = endOf(next.id, next.side).at;
      const ink = inkOf(tube), middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      const drawn = ink.near(middle, next.gap / 2 + 1).some((other) => {
        const { x0, y0, x1, y1 } = ink.at(other);
        const x = (x0 + x1) / 2 - from.x, y = (y0 + y1) / 2 - from.y, along = x * ux + y * uy;
        return along > 0.1 * next.gap && along < 0.9 * next.gap && Math.abs(y * ux - x * uy) <= tube.outer / 2 / mm + 0.5;
      });
      if (drawn) continue;
      bridges.push({ ...tube, bridge: true, segment: { x0: from.x, y0: from.y, x1: to.x, y1: to.y } });
    }
  });
  return bridges;
}

export function readTubes(input: {
  model: PageModel;
  labels: readonly LabelBlock[];
  denominator: number;
  /** The class of each group of the model, as the legend, the layers and the members give it. */
  classes?: readonly GroupClass[];
  /** Legend and diagrams: samples, not pipe. */
  excluded?: readonly Box[];
}): TubeReading | null {
  const { denominator } = input;
  const { strokes, labels } = readPipeDrawing(input.model, input.labels);
  const names = readPrintedNames(strokes, input.labels);
  const said = saidNetworks(input.model, input.classes ?? [], strokes.penOfStyle);
  printedNetworks(names, strokes.pens).forEach((network, pen) => said.set(pen, new Set([network])));
  if (!labels.length && !said.size) return null;
  const { systems } = chooseSizeSystems(labels, denominator, strokes.grid);
  const votes = castVotes(labels.flatMap((label): Vote[][] => {
    const match = matchingPairs(label, systems.of(label), denominator, strokes.grid);
    // One vote per pen: a label's leaders may cross several strokes of its tube.
    return match ? [[...new Map(match.pairs.map((pair) => [pair.pen, pair])).values()].map((pair) => ({ pen: pair.pen, outer: match.outer, label, pair }))] : [];
  }), said);
  const votedPens = new Set([...votes.map(({ pen }) => pen), ...said.keys()]);
  if (!votedPens.size) return null;
  const mm = MM_PER_POINT * denominator, rounding = roundingOf(denominator, strokes.grid);
  const axes = railsOf(strokes, votedPens, true), rails = railsOf(strokes, votedPens);
  // Does this office draw the axis of its tubes? Then a pair without one is no tube.
  const known = votes.filter(({ pen, pair }) => pair.pair && !strokes.pens[pen].neutral);
  const withAxis = known.filter(({ pen, pair }) => hasAxis(pair.pair as RailPair, axes.get(pen)!)).length;
  const drawn = (pen: number) => widthsAround(rails.get(pen)!, axes.get(pen)!, mm);
  const axisDrawn = withAxis >= 0.6 * known.length && (known.length >= KNOWN_TUBES_MIN
    || drawsAxes([...said.keys()].filter((pen) => !strokes.pens[pen].neutral).map((pen) => ({ edges: rails.get(pen)!.rails, tubes: drawn(pen) })), mm));
  const sizes = readPenSizes(strokes.pens, labels, votes, systems, said, axisDrawn ? drawn : null, rounding);
  let candidates = [...sizes].flatMap(([pen, own]) => pairRails(pen, own, rails.get(pen)!, axisDrawn ? axes.get(pen)! : null, denominator, rounding));
  if (input.excluded?.length) {
    candidates = candidates.filter(({ pair }) => {
      const middle = axisPoint(pair, (pair.from + pair.to) / 2);
      return !input.excluded!.some((box) => boxContains(box, middle));
    });
  }
  const tubes = withoutCrumbs(assignRails(withoutJackets(candidates), strokes.pens, rails, mm), mm);
  return { tubes: [...tubes, ...bridgeTubes(tubes, ({ pen }) => axes.get(pen)!, mm)],
    landings: votes.map(({ label, pen, outer, pair }) => ({ label, pen, outer, tip: pair.tip })), pens: [...sizes].map(([pen, own]) => ({ pen: strokes.pens[pen], sizes: own })), labels, axisDrawn, strokes };
}
