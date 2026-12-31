import { NETWORK_CODES, type MaterialCode, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { boxContains, distance, distanceToSegment, MM_PER_POINT, SegmentIndex, type SegmentGrid, type Box, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import { isMarked, isMeasuredNetwork, isModelSource, isNetworkClass, type GroupClass } from "@/lib/takeoff/vectors/classify";
import { inkOf } from "@/lib/takeoff/vectors/label-pens";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { PageModel, PageStrokes } from "@/lib/takeoff/vectors/page-model";
import { axisPoint, pairOf, RailIndex, railsOf, strokesAlong, strokesBetween, type Interval, type Pen, type Rail, type RailPair, type Strokes } from "@/lib/takeoff/vectors/tubes/rails";
import { sizesDrawn, type DrawnWidth } from "@/lib/takeoff/vectors/tubes/drawn-sizes";
import { chooseSizeSystems, fluidOf, GAP_MAX_PT, GAP_MIN_PT, isHalfTube, matchingPairs, OVERLAP_MIN_PT, readPipeDrawing, readPrintedNames, roundingOf, widthTolerance, type LabelledPair, type PrintedName, type SizedLabel } from "@/lib/takeoff/vectors/tubes/tube-labels";
import type { Ring } from "@/lib/takeoff/vectors/tubes/rings";
import { isBare, pensOfStrays, type Match } from "@/lib/takeoff/vectors/tubes/stray-pens";
import type { SizeNotation } from "@/lib/takeoff/vectors/vocabulary";

/** What a label prints of a tube. */
export type TubeIdentity = {
  /** The network, or the code the plan prints for a fluid outside the nomenclature; null while nothing names the pen. */
  fluid: string | null;
  network: NetworkCode | null;
  dn: number;
  notation: SizeNotation | null;
  material: MaterialCode | null;
};

/** What a pen draws at one outer diameter: what most of its labels print there, and what the others do. */
type Size = TubeIdentity & {
  outer: number;
  /** Labels ending in such a tube; 0 for a size the page prints elsewhere for this network, −1 for one only the drawing shows. */
  votes: number;
  /** Two networks in one colour, two materials of one size: each tube is then what its own labels print (tube-runs.ts). */
  others: readonly TubeIdentity[];
};

export type Tube = Size & {
  segment: Segment;
  pen: number;
  color: string;
  /** Bridged under a wall or a symbol: nothing is drawn there. « held »: it may as well be the ground between two pipes. */
  bridge?: true | "held";
};

/** A label and where its leader ends in a tube of its size. */
export type TubeLanding = { label: SizedLabel; pen: number; outer: number; tip: Point };
/** Two edges as wide apart as the label beside them prints, in another ink than its own. */
export type StrayPipe = { label: LabelBlock; network: NetworkCode; outer: number; segment: Segment };
export type TubeReading = {
  tubes: Tube[];
  landings: TubeLanding[];
  /** The pens read on the word of labels of another ink alone, and what labels point at in such an ink, read in the end or not. */
  strayPens: ReadonlySet<number>;
  strays: StrayPipe[];
  pens: Array<{ pen: Pen; sizes: Size[] }>;
  /** The networks the labels of a pen share it between. */
  shared: ReadonlyMap<number, readonly NetworkCode[]>;
  labels: SizedLabel[];
  axisDrawn: boolean;
  strokes: Strokes;
  /** The risers and drops of the page, seen from their ends. */
  rings: readonly Ring[];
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
export const familyOf = (fluid: string) => FAMILY[fluid] ?? fluid;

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

export const named = (fluid: string | null) => ({ fluid, network: NETWORK_CODES.find((code) => code === fluid) ?? null });
function identityOf(key: string): TubeIdentity {
  const [fluid, dn, notation, material] = JSON.parse(key) as [string | null, number, SizeNotation | null, MaterialCode | null];
  return { ...named(fluid), dn, notation, material };
}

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

/**
 * The pens said to draw no network on every stroke, by the name of their layer, the dossier or a member: a wall as thick
 * as a printed size is no pipe, wherever a label ends. What a model guessed does not weigh against a printed size. Nor
 * does a pen draw a pipe to lay where the legend or its layer says that nobody lays it (`isMarked`).
 */
function deniedPens(model: PageModel, classes: readonly GroupClass[], penOfStyle: readonly number[]): ReadonlySet<number> {
  const denied = new Set(penOfStyle);
  penOfStyle.forEach((pen, style) => {
    const entry = classes[model.groupOf[style]];
    if (entry && isMarked(entry)) return;
    if (!entry?.class || isNetworkClass(entry.class) || isModelSource(entry.source)) denied.delete(pen);
  });
  return denied;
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

/** What the labels point at in another ink than theirs, whatever comes of it (tube-runs.ts `straysBeside`). `isRead`: the pens that proved to draw pipes. */
function strayPipes(matches: readonly Match[], isRead: (pen: number) => boolean): Array<StrayPipe & { pair: RailPair }> {
  // A label that prints a size alone carries what those of its ink name most.
  const named = new Map<string | null, Map<NetworkCode, number>>();
  for (const { label: { block } } of matches) if (block.label.network) named.set(inkOf(block), tally(named.get(inkOf(block)) ?? new Map(), block.label.network));
  return matches.flatMap(({ label: { block }, outer, pairs, strays }) => {
    const network = fluidOf(block) === null ? leading(named.get(inkOf(block)) ?? new Map<NetworkCode, number>())?.key ?? null : block.label.network;
    // Where the label found its pipe, two edges with other strokes between them are the ground's.
    const found = pairs.length > 0 || strays.some(({ pen }) => isRead(pen));
    return network === null ? [] : strays.filter((stray) => !found || isBare(stray)).map((stray) => {
      const pair = stray.pair as RailPair, from = axisPoint(pair, pair.from), to = axisPoint(pair, pair.to);
      return { label: block, network, outer, pair, segment: { x0: from.x, y0: from.y, x1: to.x, y1: to.y } };
    });
  });
}

const SAID_LABELS_MIN = 3;

/**
 * The networks that share a pen: those its labels print, among the ones the legend or a member gives its colour; and all
 * of these while hardly any label tells which are drawn on this sheet.
 */
function sharingNetworks(own: readonly Vote[], said: ReadonlySet<NetworkCode> | undefined, neutral: boolean): NetworkCode[] {
  if (said?.size === 1) return [];
  const counts = new Map<NetworkCode, number>();
  for (const { label } of own) if (label.block.label.network) tally(counts, label.block.label.network);
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  // One label naming another network than all the others may end on a crossing pipe.
  const printed = [...counts].filter(([network, count]) => (said ? said.has(network) : count >= 2 || (!neutral && total <= SAID_LABELS_MIN))).map(([network]) => network);
  const networks = said && total < SAID_LABELS_MIN ? [...new Set([...printed, ...said])] : printed;
  return networks.length > 1 ? NETWORK_CODES.filter((code) => networks.includes(code)) : [];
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
    if (outer) printed.set(sizeKey(block), { outer, ...named(fluid), dn: block.label.dn as number, notation, material, votes: 0, others: [] });
  }
  // A colour the legend or a member gives to one network draws its tubes, labelled or not, where axes prove them.
  if (drawn) said.forEach((networks, pen) => { if (!byPen.has(pen) && !pens[pen].neutral && new Set([...networks].map(familyOf)).size === 1) byPen.set(pen, []); });
  const result = new Map<number, Size[]>(), shared = new Map<number, NetworkCode[]>();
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
    const sizes: Size[] = [], sharing = sharingNetworks(own, said.get(pen), neutral);
    if (sharing.length) shared.set(pen, sharing);
    const isNew = (outer: number) => sizes.every((size) => Math.abs(size.outer - outer) > widthTolerance(outer, rounding));
    for (const [outer, list] of bySize) {
      const counts = new Map<string, number>();
      for (const { label } of list) tally(counts, sizeKey(label.block));
      const first = leading(counts)!;
      if (neutral && first.count < 2) continue;
      const { fluid, ...size } = identityOf(first.key);
      const family = fluid === null ? null : familyOf(fluid);
      // A single label beside its pen's usual network is a leader ending on a crossing tube, unless its network shares the pen.
      const stray = main !== null && family !== main.key && !sharing.some((network) => familyOf(network) === family) && (family === null || (first.count < 2 && (names ? !names.has(family) : main.count >= 3)));
      const most = { ...size, ...named(stray ? usual : fluid) };
      // What a pipe of this size may be all the same, where its own label says so.
      const others = [...counts].flatMap(([key, count]): TubeIdentity[] => {
        const other = identityOf(key), { network } = other;
        const drawn = network !== null && (count >= 2 || sharing.includes(network) || said.get(pen)?.has(network) === true);
        return key !== first.key && other.fluid !== null && (other.fluid === most.fluid || drawn) ? [other] : [];
      });
      sizes.push({ outer, ...most, votes: list.length, others });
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
        sizes.push({ ...size, ...named(usual), material: leading(materials)?.key ?? null, votes: -1, others: [] });
      }
    }
    if (sizes.length) result.set(pen, sizes);
  }
  return { sizes: result, shared };
}

type Candidate = { pen: number; pair: RailPair; size: Size; error: number; length: number };

/** Within the width of a small tube on both sides, more strokes than two of them would have. */
const HATCH_MM = 20, HATCH_STROKES = 7;

/** The rails of a pen without those of its hatches. */
function withoutHatches(index: RailIndex, mm: number): RailIndex {
  const reach = HATCH_MM / mm;
  return new RailIndex(index.rails.filter((rail) => {
    const around = index.near({ x: (rail.x0 + rail.x1) / 2, y: (rail.y0 + rail.y1) / 2 }, reach);
    return around.length < HATCH_STROKES || strokesAlong(rail, [0, rail.length], [-reach, reach], around.map((id) => index.rails[id])).length < HATCH_STROKES;
  }));
}

/** A row of short equal strokes, each closer to the next than the widest tube of its pen: a grating, a stair. */
function isGrating(rail: Rail, around: readonly Rail[], reach: number) {
  if (rail.length >= 25) return false;
  let alike = 0;
  for (const other of around) {
    if (other === rail || Math.abs(other.length - rail.length) >= 0.12 * rail.length) continue;
    const pair = pairOf(rail, other);
    if (pair && Math.abs(pair.gap) > GAP_MIN_PT && Math.abs(pair.gap) <= reach && pair.to - pair.from > 0.8 * rail.length) alike += 1;
  }
  return alike >= 4;
}

/** As many strokes at one step make a hatch, whatever the step: a row of pipes has other gaps than its own widths. */
const LADDER_STROKES = 8;

/**
 * Between its edges a tube has its axis at most: with three strokes along it, a pair is a hatch or a jacket. With fewer,
 * it is one of a hatch when the strokes go on at the same step past its edges.
 */
function isHatched(pair: RailPair, around: readonly Rail[], index: RailIndex, aside: number) {
  const { a, gap, from, to } = pair, between = strokesBetween(pair, around).length;
  if (between >= 3) return true;
  const step = gap / (between + 1), middle = (from + to) / 2;
  const goesOn = (by: number) => strokesAlong(a, [from, to], [by - aside, by + aside],
    index.near({ x: a.x0 + a.ux * middle - a.uy * by, y: a.y0 + a.uy * middle + a.ux * by }, aside).map((id) => index.rails[id])).length > 0;
  let strokes = 1;
  for (const way of [1, -1]) for (let k = 1; strokes < LADDER_STROKES && goesOn(way * k * step); k += 1) strokes += 1;
  return strokes >= LADDER_STROKES;
}

/**
 * An edge and the axis of something wider, not a tube beside another one as far from it as it is wide: the pen draws
 * tubes twice as wide, or a tube of its own runs around that axis, inside its insulation.
 */
function isHalf(pair: RailPair, width: number, around: readonly Rail[], sizes: readonly Size[], axes: RailIndex | null, rounding: number) {
  if (!isHalfTube(pair, around)) return false;
  const isSize = (wide: number) => sizes.some(({ outer }) => Math.abs(wide - outer) <= widthTolerance(outer, rounding));
  if (isSize(2 * width)) return true;
  if (!axes) return false;
  const { a, gap, from, to } = pair, mm = width / Math.abs(gap);
  const at = (across: number) => strokesAlong(a, [from, to], [across - AXIS_OFFSET_PT, across + AXIS_OFFSET_PT], around);
  return [1.5 * gap, -0.5 * gap].some((far) => at(far).some((edge) => at(0.5 * gap).some((other) => isSize(Math.abs(edge - other) * mm))));
}

/** The pairs of a pen's rails spaced by one of its sizes. */
function pairRails(pen: number, sizes: readonly Size[], index: RailIndex, axes: RailIndex | null, denominator: number, rounding: number): Candidate[] {
  const mm = MM_PER_POINT * denominator;
  const reach = Math.max(...sizes.map(({ outer }) => outer + widthTolerance(outer, rounding))) / mm;
  const { rails } = index;
  const found: Candidate[] = [];
  const met = new Int32Array(rails.length).fill(-1);
  const gratings = new Map<number, boolean>();
  const beside = (id: number) => index.near({ x: (rails[id].x0 + rails[id].x1) / 2, y: (rails[id].y0 + rails[id].y1) / 2 }, reach + rails[id].length / 2).map((other) => rails[other]);
  const grating = (id: number) => {
    let known = gratings.get(id);
    if (known === undefined) gratings.set(id, known = rails[id].length < 25 && isGrating(rails[id], beside(id), reach));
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
          const around = index.near(middle, 1.6 * Math.abs(pair.gap)).map((near) => rails[near]);
          if (isHatched(pair, around, index, Math.max(0.1, rounding / mm)) || isHalf(pair, width, around, sizes, axes, rounding)) break;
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

/** How well a pair is proven, the lower the better: labels of its size, a length of its own, the exact width. */
const doubts = ({ size, length, error }: Candidate) => (size.votes > 1 ? 0 : 4) + (length >= 6 ? 0 : 2) + (error > 0.012 ? 1 : 0);

/** The two edges of a pair each make up this much of another tube's, on its other side. */
const BETWEEN_SHARE = 0.6;

/**
 * The pairs that are the space between two pipes side by side: each of their edges is also the edge of a tube on the
 * other side, at least as well proven. A label ending there says it is a tube, and so does a page of insulated pipes for a tube between two
 * strokes as far on both sides.
 */
function spacesBetween(candidates: readonly Candidate[], labelled: ReadonlyArray<RailPair | null>, insulated: boolean): Set<Candidate> {
  const byRail = new Map<Rail, Candidate[]>();
  for (const candidate of candidates) for (const rail of [candidate.pair.a, candidate.pair.b]) {
    const list = byRail.get(rail);
    if (list) list.push(candidate);
    else byRail.set(rail, [candidate]);
  }
  const tips = new Set(labelled.flatMap((pair) => (pair ? [`${pair.a.x0},${pair.a.y0},${pair.b.x0},${pair.b.y0}`, `${pair.b.x0},${pair.b.y0},${pair.a.x0},${pair.a.y0}`] : [])));
  /** How much of a pair faces tubes on the far side of one of its edges, and how wide they are. */
  const beyond = (own: Candidate, rail: Rail) => {
    const { pair } = own, { a, gap, from, to } = pair, inner = rail === a ? 0 : gap, outward = rail === a ? -Math.sign(gap) : Math.sign(gap);
    let width = 0;
    let free: Interval[] = [[from, to]];
    for (const other of byRail.get(rail)!) {
      const far = other.pair.a === rail ? other.pair.b : other.pair.a;
      const mx = (far.x0 + far.x1) / 2 - a.x0, my = (far.y0 + far.y1) / 2 - a.y0;
      if (other.pair === pair || doubts(other) > doubts(own) || (my * a.ux - mx * a.uy - inner) * outward <= 0) continue;
      const t0 = (far.x0 - a.x0) * a.ux + (far.y0 - a.y0) * a.uy, t1 = (far.x1 - a.x0) * a.ux + (far.y1 - a.y0) * a.uy;
      const taken: Interval = [Math.min(t0, t1), Math.max(t0, t1)];
      free = free.flatMap(([start, end]) => freeParts([taken], start, end));
      width = other.size.outer;
    }
    return { share: 1 - free.reduce((sum, [start, end]) => sum + end - start, 0) / (to - from), width };
  };
  return new Set(candidates.filter((candidate) => {
    const { a, b } = candidate.pair;
    if (byRail.get(a)!.length < 2 || byRail.get(b)!.length < 2 || tips.has(`${a.x0},${a.y0},${b.x0},${b.y0}`)) return false;
    const left = beyond(candidate, a), right = beyond(candidate, b);
    return left.share >= BETWEEN_SHARE && right.share >= BETWEEN_SHARE && !(insulated && left.width === right.width && 2 * left.width <= INSULATION_MM.max);
  }));
}

/** Each stroke is the edge of one tube only: the best proven pairs take theirs first. */
function assignRails(candidates: Candidate[], pens: readonly Pen[], rails: ReadonlyMap<number, RailIndex>, spaces: ReadonlySet<Candidate>, mm: number): Tube[] {
  const rank = (candidate: Candidate) => [spaces.has(candidate) ? 1 : 0, doubts(candidate), -candidate.length];
  const ranked = candidates.map((candidate) => ({ candidate, rank: rank(candidate) }))
    .sort((left, right) => { for (let k = 0; k < 3; k += 1) if (left.rank[k] !== right.rank[k]) return left.rank[k] - right.rank[k]; return 0; });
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
    for (const [from, to] of freeParts(taken.get(a), pair.from, pair.to)) {
      const s0 = onB(from), s1 = onB(to), low = Math.min(s0, s1), high = Math.max(s0, s1);
      for (const [p, q] of freeParts(taken.get(b), low, high)) {
        if (q - p < 1) continue;
        const [start, end] = s1 > s0 ? [from + (p - low), from + (q - low)] : [to - (q - low), to - (p - low)];
        take(a, [start, end]);
        take(b, [p, q]);
        const head = axisPoint(pair, start), tail = axisPoint(pair, end);
        tubes.push({ ...size, pen, color: pens[pen].color, segment: { x0: head.x, y0: head.y, x1: tail.x, y1: tail.y } });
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

/** An elbow, a tee, a reducer or a valve reaches this far from the crossing of the axes it joins, in millimetres. */
export const fittingReach = (outer: number) => 2 * outer + 60;

/**
 * Where a tube passes under a wall, a beam or another symbol, its edges stop and start again on the same line. Ink of
 * its own pen between them is a fitting, whose length is not the tube's.
 */
const BRIDGE_PT = { min: 0.5, max: 60 } as const;
type Passage = { tube: Tube; from: Point; to: Point; held?: true };

/** What hides a pipe may be drawn this much narrower than the gap it leaves in it. */
const HIDDEN_MARGIN_PT = 12;
/** A manhole is the widest thing a pipe passes under, in millimetres. */
const HIDDEN_MM = 2000;

/**
 * The passages something else is drawn over, as wide as they are: with nothing there, or a thin line across, two pipes
 * face each other and nothing says they are one. Longer than a manhole, one may be the ground between two works: a text
 * written along the pipe fills it, and it is held for review otherwise, a name drawn in strokes looking like any ground.
 */
function hiddenPassages(passages: readonly Passage[], { strokes, texts }: { strokes: Strokes; texts: PageModel["extraction"]["texts"] }, mm: number): Passage[] {
  const cell = 24, cells = new Map<number, number[]>();
  /** From where to where along each passage something is drawn over it, and the parts of it texts fill. */
  const covered = passages.map(({ from, to }) => ({ start: Infinity, end: -Infinity, written: [] as Interval[], length: distance(from, to) }));
  const key = (x: number, y: number) => Math.floor(y / cell) * 2097152 + Math.floor(x / cell);
  passages.forEach(({ from, to }, id) => {
    for (let x = Math.min(from.x, to.x) - cell; x < Math.max(from.x, to.x) + 2 * cell; x += cell) {
      for (let y = Math.min(from.y, to.y) - cell; y < Math.max(from.y, to.y) + 2 * cell; y += cell) {
        const list = cells.get(key(x, y));
        if (list) list.push(id);
        else cells.set(key(x, y), [id]);
      }
    }
  });
  const cover = ({ x0, y0, x1, y1 }: Segment, half: number, pen: number) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (cell / 2)));
    const near = new Set<number>();
    for (let step = 0; step <= steps; step += 1) for (const id of cells.get(key(x0 + ((x1 - x0) * step) / steps, y0 + ((y1 - y0) * step) / steps)) ?? []) near.add(id);
    for (const id of near) {
      const { tube, from, to } = passages[id], over = covered[id];
      if (tube.pen === pen) continue;
      const ux = (to.x - from.x) / over.length, uy = (to.y - from.y) / over.length, reach = tube.outer / 2 / mm + half;
      const along = [(x0 - from.x) * ux + (y0 - from.y) * uy, (x1 - from.x) * ux + (y1 - from.y) * uy];
      const aside = [(y0 - from.y) * ux - (x0 - from.x) * uy, (y1 - from.y) * ux - (x1 - from.x) * uy];
      // The part of the stroke within the width of the pipe.
      const slope = aside[1] - aside[0];
      const [enter, leave] = Math.abs(slope) < 1e-6 ? (Math.abs(aside[0]) <= reach ? [0, 1] : [1, 0])
        : [(-reach - aside[0]) / slope, (reach - aside[0]) / slope].sort((left, right) => left - right).map((t) => Math.min(1, Math.max(0, t)));
      if (enter > leave || (enter === leave && Math.min(...aside.map(Math.abs)) > reach)) continue;
      const ends = [enter, leave].map((t) => along[0] + (along[1] - along[0]) * t);
      const start = Math.max(0, Math.min(...ends) - half), end = Math.min(over.length, Math.max(...ends) + half);
      if (start > end) continue;
      over.start = Math.min(over.start, start);
      over.end = Math.max(over.end, end);
      if (half > 0) over.written.push([Math.min(...ends), Math.max(...ends)]);
    }
  };
  for (let id = 0; id < strokes.penOf.length; id += 1) cover(strokes.at(id), 0, strokes.penOf[id]);
  for (const { x, y, width, height, angle } of texts) cover({ x0: x, y0: y, x1: x + width * Math.cos(angle), y1: y + width * Math.sin(angle) }, height, -1);
  return passages.flatMap((passage, id) => {
    const { start, end, written, length } = covered[id];
    if (length > end - start + HIDDEN_MARGIN_PT) return [];
    const bare = length * mm <= HIDDEN_MM ? 0 : freeParts(written, 0, length).reduce((sum, [from, to]) => sum + to - from, 0);
    return [bare <= HIDDEN_MARGIN_PT ? passage : { ...passage, held: true as const }];
  });
}

function bridgeTubes(tubes: readonly Tube[], inkOf: (tube: Tube) => SegmentGrid, rings: readonly Ring[], page: Parameters<typeof hiddenPassages>[1], mm: number): Tube[] {
  const index = new SegmentIndex(tubes.map(({ segment }) => segment), 1);
  const circles = new SegmentIndex(rings.map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y })), 1);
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
  /** A tube turning into another at its end, up or down through its circle there, goes no further on its line. */
  const turns = (id: number, side: 0 | 1) => {
    const { at, ux, uy } = endOf(id, side), { pen, outer } = tubes[id], reach = fittingReach(outer) / mm;
    if (circles.near(at, outer / mm + 1).some((ring) => rings[ring].pen === pen && Math.abs(rings[ring].diameter * mm - outer) < 0.3 * outer
      && distance(rings[ring], at) <= rings[ring].diameter / 2 + 1)) return true;
    return index.near(at, 2 * reach).some((other) => other !== id && tubes[other].pen === pen && ([0, 1] as const).some((far) => {
      const next = endOf(other, far), limit = fittingReach(tubes[other].outer) / mm;
      const dx = next.at.x - at.x, dy = next.at.y - at.y, cross = ux * next.uy - uy * next.ux;
      if (Math.abs(cross) < 0.3) return false;
      const by = (dx * next.uy - dy * next.ux) / cross, nextBy = (dx * uy - dy * ux) / cross;
      return by > -1 && nextBy > -1 && by <= reach && nextBy <= limit;
    }));
  };
  const passages: Passage[] = [];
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
      if (drawn || (next.gap > (2 * fittingReach(tube.outer)) / mm && (turns(id, side) || turns(next.id, next.side)))) continue;
      passages.push({ tube, from, to });
    }
  });
  return (passages.length ? hiddenPassages(passages, page, mm) : []).map(({ tube, from, to, held }) => ({ ...tube, bridge: held ? "held" : true, segment: { x0: from.x, y0: from.y, x1: to.x, y1: to.y } }));
}

export function readTubes(input: {
  model: PageModel;
  allStrokes: PageStrokes;
  labels: readonly LabelBlock[];
  denominator: number;
  /** The class of each group of the model, as the legend, the layers and the members give it. */
  classes?: readonly GroupClass[];
  /** Legend and diagrams: samples, not pipe. */
  excluded?: readonly Box[];
}): TubeReading | null {
  const { denominator } = input;
  const { strokes, rings, labels } = readPipeDrawing(input.model, input.labels, input.allStrokes);
  const names = readPrintedNames(strokes, input.labels);
  const said = saidNetworks(input.model, input.classes ?? [], strokes.penOfStyle);
  const denied = deniedPens(input.model, input.classes ?? [], strokes.penOfStyle);
  printedNetworks(names, strokes.pens).forEach((network, pen) => { if (!denied.has(pen)) said.set(pen, new Set([network])); });
  if (!labels.length && !said.size) return null;
  const { systems } = chooseSizeSystems(labels, denominator, strokes.grid);
  const mm = MM_PER_POINT * denominator, rounding = roundingOf(denominator, strokes.grid);
  const matches = labels.flatMap((label): Match[] => {
    const match = matchingPairs(label, systems.of(label), denominator, strokes.grid), isAllowed = ({ pen }: LabelledPair) => !denied.has(pen);
    return match ? [{ label, outer: match.outer, pairs: match.pairs.filter(isAllowed), strays: match.strays.filter(isAllowed) }] : [];
  });
  // A member's answer opens such a pen too, not the name of its layer, where kerbs are drawn as well; never the ink of other labels.
  const answered = strokes.penOfStyle.filter((pen, style) => pen >= 0 && ["user", "document"].includes(input.classes?.[input.model.groupOf[style]]?.source ?? ""));
  const inks = new Set(labels.flatMap(({ block, strays }) => (strays ? [inkOf(block)] : [])));
  const strayPens = new Set([...answered, ...pensOfStrays(matches, strokes.pens)]
    .filter((pen) => !inks.has(strokes.pens[pen].color)));
  // One vote per pen: a label's leaders may cross several strokes of its tube.
  const votes = castVotes(matches.map(({ label, outer, pairs, strays }): Vote[] =>
    [...new Map([...pairs, ...strays.filter(({ pen }) => strayPens.has(pen))].map((pair) => [pair.pen, pair])).values()].map((pair) => ({ pen: pair.pen, outer, label, pair }))), said);
  const votedPens = new Set([...votes.map(({ pen }) => pen), ...said.keys()]);
  if (!votedPens.size) return null;
  const axes = railsOf(strokes, votedPens, true), rails = new Map([...railsOf(strokes, votedPens)].map(([pen, index]) => [pen, withoutHatches(index, mm)]));
  // Does this office draw the axis of its tubes? Then a pair without one is no tube.
  const known = votes.filter(({ pen, pair }) => pair.pair && !strokes.pens[pen].neutral);
  const withAxis = known.filter(({ pen, pair }) => hasAxis(pair.pair as RailPair, axes.get(pen)!)).length;
  const drawn = (pen: number) => widthsAround(rails.get(pen)!, axes.get(pen)!, mm);
  const axisDrawn = withAxis >= 0.6 * known.length && (known.length >= KNOWN_TUBES_MIN
    || drawsAxes([...said.keys()].filter((pen) => !strokes.pens[pen].neutral).map((pen) => ({ edges: rails.get(pen)!.rails, tubes: drawn(pen) })), mm));
  const { sizes, shared } = readPenSizes(strokes.pens, labels, votes, systems, said, axisDrawn ? drawn : null, rounding);
  let candidates = [...sizes].flatMap(([pen, own]) => pairRails(pen, own, rails.get(pen)!, axisDrawn ? axes.get(pen)! : null, denominator, rounding));
  const isExcluded = (pair: RailPair) => input.excluded?.some((box) => boxContains(box, axisPoint(pair, (pair.from + pair.to) / 2))) ?? false;
  if (input.excluded?.length) candidates = candidates.filter(({ pair }) => !isExcluded(pair));
  candidates = withoutJackets(candidates);
  const spaces = spacesBetween(candidates, votes.map(({ pair }) => pair.pair), labels.some(({ block }) => block.label.insulated));
  const tubes = withoutCrumbs(assignRails(candidates, strokes.pens, rails, spaces, mm), mm), byOwn = new Set(matches.flatMap(({ pairs }) => pairs.map(({ pen }) => pen)));
  return { tubes: [...tubes, ...bridgeTubes(tubes, ({ pen }) => axes.get(pen)!, rings, { strokes, texts: input.model.extraction.texts }, mm)],
    landings: votes.map(({ label, pen, outer, pair }) => ({ label, pen, outer, tip: pair.tip })),
    strayPens: new Set([...strayPens].filter((pen) => !said.has(pen) && !byOwn.has(pen))),
    strays: strayPipes(matches, (pen) => strayPens.has(pen)).filter(({ pair }) => !isExcluded(pair)), pens: [...sizes].map(([pen, own]) => ({ pen: strokes.pens[pen], sizes: own })), shared, labels, axisDrawn, strokes, rings };
}
