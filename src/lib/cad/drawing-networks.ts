// The networks of a drawing: metres by network and size, read from what is
// drawn. A services plan draws a pipe or a duct by its two edges, at its true
// width: the space between them is its outer diameter (or the width of a
// duct), and one length is drawn twice, or three times with its axis. Adding
// up a layer says neither. Here each run is one length, the one its two edges
// share; on a plan that draws a run by one line, that line.
//
// Fittings are drawn as blocks and take their place between two runs, and a
// riser is a circle: neither is in these metres.

import { DIAMETER_TABLE } from "@/lib/takeoff/diameters";
import { isAirNetwork, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { classOfLayerName, OTHER_CLASSES, type VectorClass } from "@/lib/takeoff/vectors/vocabulary";
import { stripAccents } from "@/lib/text/fold";
import { withoutXrefPrefix } from "./block-families";
import { cadOpenGates, type CadDrawing } from "./model";
import { byName } from "./name-order";
import type { CadMeasureOptions } from "./quantities";

export type CadRunKind = "tube" | "duct";

export type CadRun = {
  kind: CadRunKind;
  /** The network as the layers name it: « Liaisons Frigorifiques », « PL-EFS ». */
  network: string;
  flexible: boolean;
  /** Outer diameter of a tube or drawn width of a duct in mm, null when the drawing does not show it. */
  size: number | null;
  /** Metres, fittings and risers left out. */
  length: number;
};

export type CadNetworks = {
  runs: CadRun[];
  /** Too many lines to compare on these layers: nothing was measured. */
  tooMany: boolean;
};

const MAX_SEGMENTS = 120_000;
/** Same line, same edge: half a millimetre. */
const SAME = 0.0005;
const SHORTEST = 0.02;
const THINNEST = 0.005;
const WIDEST = { tube: 0.7, duct: 2.5 } as const;
/** What a line inside a bundle says of the sizes, beside an outer one. */
const INNER = 0.1;
/** The strokes that mark a riser are about as long as its pipe is wide. */
const LONGEST_MARK = 0.5;
/** An axis sits in the middle of its edges: how far from it at most. */
const CENTRED = 0.0006;

const RUN_WORD = /(canalisations?|tuyauteries?|tuyaux?|tubes?|conduites?|gaines?|conduits?|pipes?|ducts?)([\s_-]*flexibles?|[\s_-]*flex)?/i;
const DUCT_WORD = /^(gaine|conduit(?!e)|duct)/i;
/** Layers that speak of a network without drawing its runs. */
const NOT_A_RUN = /raccord|fitting|isolation|isolant|calorifuge|insul|lining|texte|\btext|etiquette|\btag|\biden\b|anno|cotation|\bcotes?\b|legende|symbole|\bsymb\b|accessoire|equipement|materiel|terminaux|terminal|appareil|equip|\bacc\b|reservation|technique|support|hachure|\bhatch|remplissage|\bfill\b|axe riser|colonne|nota\b/;

const fold = (name: string) => stripAccents(name).toLowerCase().replace(/[_]+/g, " ");

export type RunLayer = { kind: CadRunKind; network: string; flexible: boolean; size: number | null };

/** What a layer says of the runs it draws, or null when it draws none. */
export function runLayerOf(layerName: string): RunLayer | null {
  const name = withoutXrefPrefix(layerName);
  if (NOT_A_RUN.test(fold(name))) return null;
  const said = name.match(/(?:\bDN\s?|[ØøΦ]\s?)(\d{2,4})(?!\d)/i);
  const size = said ? Number(said[1]) : null;
  const word = name.match(RUN_WORD);
  if (word) {
    const network = tidy(name.slice(word.index! + word[0].length)) || tidy(name.slice(0, word.index));
    return { kind: DUCT_WORD.test(word[1]) ? "duct" : "tube", network: network || word[1], flexible: Boolean(word[2]), size };
  }
  const named = classOfLayerName(name);
  if (named === null || (OTHER_CLASSES as readonly VectorClass[]).includes(named)) return null;
  return { kind: isAirNetwork(named as NetworkCode) ? "duct" : "tube", network: named, flexible: false, size };
}

const tidy = (part: string) => part.replace(/^[\s_\-.]+|[\s_\-.]+$/g, "").replace(/_+/g, " ").replace(/\s{2,}/g, " ");

type Segment = {
  layer: number;
  /** Direction in [0, π), and the distance of the line from the centre of the drawing. */
  ux: number; uy: number; offset: number;
  /** Along that direction. */
  from: number; to: number;
  /** Stretches no run has taken yet. */
  free: [number, number][];
};

type Group = RunLayer & { layers: Set<number>; segments: Segment[]; curved: number };

export function cadNetworks(drawing: CadDrawing, options: CadMeasureOptions = {}): CadNetworks {
  const metres = options.metresPerUnit === undefined ? drawing.units.metresPerUnit : options.metresPerUnit;
  const none: CadNetworks = { runs: [], tooMany: false };
  if (metres === null || !(metres > 0) || drawing.extents === null) return none;
  const { layers, blocks, paths, points, extents } = drawing;
  const shown = (layer: number) => (options.shown ? options.shown[layer] === true : layers[layer].visible);
  const open = cadOpenGates(drawing, shown);

  const groups = new Map<string, Group>();
  const groupOf = layers.map((layer, index) => {
    const run = shown(index) ? runLayerOf(layer.name) : null;
    if (!run) return null;
    const key = [run.kind, run.flexible, run.size, fold(run.network)].join("|");
    let group = groups.get(key);
    if (!group) groups.set(key, group = { ...run, layers: new Set(), segments: [], curved: 0 });
    group.layers.add(index);
    return group;
  });
  if (groups.size === 0) return none;

  const x0 = (extents.x0 + extents.x1) / 2, y0 = (extents.y0 + extents.y1) / 2;
  let count = 0;
  for (let index = 0; index < paths.count; index += 1) {
    const group = groupOf[paths.layer[index]], kind = paths.kind[index], block = paths.block[index];
    // Line, polyline, arc and spline; a block draws a component, but for an attached drawing.
    if (!group || !(kind <= 2 || kind === 5) || (block >= 0 && !blocks[block].xref) || (paths.gate[index] >= 0 && open[paths.gate[index]] !== 1)) continue;
    const first = paths.start[index], size = paths.size[index], closed = (paths.flags[index] & 1) !== 0;
    // An arc is part of a run drawn by one line. Of two edges it is an elbow, and a flexible duct goes piece by piece.
    if ((kind === 2 || kind === 5) && !group.flexible) { group.curved += paths.length[index] * metres; continue; }
    for (let step = 0; step < (closed ? size : size - 1); step += 1) {
      const a = first + step, b = first + (step + 1) % size;
      const ax = (points[2 * a] - x0) * metres, ay = (points[2 * a + 1] - y0) * metres;
      const bx = (points[2 * b] - x0) * metres, by = (points[2 * b + 1] - y0) * metres;
      const length = Math.hypot(bx - ax, by - ay);
      if (!(length >= (group.flexible ? 0.002 : SHORTEST))) continue;
      const turn = by < ay || (by === ay && bx < ax) ? -1 : 1;
      const ux = turn * (bx - ax) / length, uy = turn * (by - ay) / length;
      const s = ax * ux + ay * uy, e = bx * ux + by * uy;
      const from = Math.min(s, e), to = Math.max(s, e);
      group.segments.push({ layer: paths.layer[index], ux, uy, offset: ay * ux - ax * uy, from, to, free: [[from, to]] });
      count += 1;
      if (count > MAX_SEGMENTS) return { runs: [], tooMany: true };
    }
  }

  const read = [...groups.values()].map((group) => ({ kind: group.kind, marks: group.segments.every(({ from, to }) => to - from < LONGEST_MARK), ...runsOf(group) }));
  // Where runs have edges and an axis, a layer of short strokes only marks risers. A long line is a run, however it is drawn.
  const drawnByAxis = new Set(read.filter(({ axes }) => axes).map(({ kind }) => kind));
  const runs = read.flatMap(({ kind, single, marks, runs }) => (single && marks && drawnByAxis.has(kind) ? [] : runs));
  const merged = new Map<string, CadRun>();
  for (const run of runs) {
    const key = [run.kind, fold(run.network), run.flexible, run.size].join("|"), known = merged.get(key);
    if (known) known.length += run.length; else merged.set(key, run);
  }
  return {
    runs: [...merged.values()].sort((a, b) => byName(a.network, b.network) || a.kind.localeCompare(b.kind) || Number(a.flexible) - Number(b.flexible) || (a.size ?? Infinity) - (b.size ?? Infinity)),
    tooMany: false,
  };
}

/** Whether two lines this far apart may be the edges of the size a layer announces: a DN 15 is 21 mm across, a DN 100 114. */
const isWidth = (gap: number, size: number | null) => size === null || (1000 * gap > 0.8 * size && 1000 * gap < 1.25 * size + 8);

/** Parallel segments side by side. */
type Pair = { a: Segment; b: Segment; gap: number };

function runsOf(group: Group): { runs: CadRun[]; axes: boolean; single: boolean } {
  const segments = withoutRepeats(group.segments);
  const total = lengthOf(segments);
  if (total === 0 && group.curved === 0) return { runs: [], axes: false, single: true };
  const pairs = sideBySide(segments, WIDEST[group.kind]);
  const bySize = new Map<number | null, number>();
  const add = (size: number | null, length: number) => bySize.set(size, (bySize.get(size) ?? 0) + length);

  // The edges, two by two. A bundle has as many spaces between its tubes as tubes: the sizes are told by the lines with
  // a neighbour on one side only, the outer ones, and the most frequent goes first.
  const axes = axisLinesOf(segments, pairs, group.size);
  const rest = pairs.filter(({ a, b, gap }) => a.layer === b.layer && !axes.has(a) && !axes.has(b) && isWidth(gap, group.size));
  const beside = new Map<Segment, { nearest: number; sides: Set<boolean>; along: [number, number][] }>();
  for (const { a, b, gap } of rest) for (const [one, other] of [[a, b], [b, a]]) {
    const known = beside.get(one) ?? { nearest: Infinity, sides: new Set(), along: [] };
    known.nearest = Math.min(known.nearest, gap);
    known.sides.add(offsetFrom(one, other) > 0);
    known.along.push(common(one, other));
    beside.set(one, known);
  }
  const slot = (gap: number) => Math.round(gap * 2000);
  const frequency = new Map<number, number>();
  for (const [{ from, to }, { nearest, sides }] of beside) frequency.set(slot(nearest), (frequency.get(slot(nearest)) ?? 0) + (to - from) * (sides.size === 1 ? 1 : INNER));
  const often = (gap: number) => frequency.get(slot(gap)) ?? 0;
  rest.sort((p, q) => often(q.gap) - often(p.gap) || p.gap - q.gap);
  const sure = new Map<number, number>();
  let paired = 0, widest = 0;
  for (const { a, b, gap } of rest) {
    const length = take([a, b], group.flexible ? 0 : gap / 2);
    if (length === 0) continue;
    const size = sizeOf(gap, group.kind);
    add(size, length);
    if (group.size !== null || isMade(size, group.kind)) sure.set(size, (sure.get(size) ?? 0) + length);
    paired += length;
    widest = Math.max(widest, gap);
  }

  // Hardly anything goes by two: a run is one line here, of the length it is drawn, but for edges that cannot be two runs.
  if (axes.size === 0 && 2 * paired <= total / 2) {
    const lines = total + group.curved - 2 * [...sure.values()].reduce((sum, length) => sum + length, 0);
    return { runs: [...[...sure].map(([size, length]) => ({ ...own(group), size, length })), { ...own(group), size: group.size, length: lines }], axes: false, single: true };
  }

  // A few centimetres at a width no maker has: two edges of different runs.
  const measured = [...bySize.values()].reduce((sum, length) => sum + length, 0);
  let unsure = bySize.get(null) ?? 0;
  bySize.delete(null);
  for (const [size, length] of bySize) if (length < Math.max(0.5, measured * 0.01) && !KNOWN[group.kind].includes(size!)) { unsure += length; bySize.delete(size); }
  // Under five centimetres in all, two marks that happen to run side by side.
  if (measured > 1) for (const [size, length] of bySize) if (length < 0.05) bySize.delete(size);
  if (unsure > 0.05) bySize.set(null, unsure);
  // Where nothing goes along a line, it is no edge: a run drawn by one line among the others, or on from two edges. The
  // stroke that closes a run at its end is alone too, and as long as the run is wide.
  const shortest = Math.max(LONGEST_MARK, 1.05 * widest);
  let alone = 0;
  for (const line of segments) if (!axes.has(line)) {
    let bare: [number, number][] = [[line.from, line.to]];
    for (const [from, to] of beside.get(line)?.along ?? []) bare = without(bare, from, to);
    for (const [from, to] of bare) if (to - from > shortest) alone += to - from;
  }
  if (alone > 0) add(group.size, alone);
  return { runs: [...bySize].map(([size, length]) => ({ ...own(group), size, length })), axes: axes.size > 0, single: false };
}

/**
 * The lines that are no edge: an axis, in the middle of its two edges, those as far apart as the size their layer
 * announces. A layer of its own that draws axes also draws
 * the marks of its risers, so that nothing of it is an edge.
 */
function axisLinesOf(segments: readonly Segment[], pairs: readonly Pair[], size: number | null): Set<Segment> {
  const near = new Map<Segment, { gap: number; other: Segment }[]>();
  for (const { a, b } of pairs) {
    push(near, a, { gap: offsetFrom(a, b), other: b });
    push(near, b, { gap: offsetFrom(b, a), other: a });
  }
  const centred = new Map<Segment, [Segment, Segment][]>();
  for (const [line, others] of near) for (const left of others) {
    // On its own layer, nothing is closer to an axis than its edges.
    if (left.gap <= 0 || (left.other.layer === line.layer && others.some(({ gap, other }) => other.layer === line.layer && Math.abs(gap) < left.gap - CENTRED))) continue;
    for (const right of others) {
      if (right.gap < 0 && right.other.layer === left.other.layer && Math.abs(left.gap + right.gap) <= CENTRED && isWidth(left.gap - right.gap, size)) push(centred, line, [left.other, right.other]);
    }
  }
  const axes = new Set<Segment>();
  for (const layer of new Set(segments.map((segment) => segment.layer))) {
    const drawn = segments.filter((segment) => segment.layer === layer);
    const between = drawn.filter((segment) => centred.get(segment)?.some(([left]) => left.layer !== layer));
    if (lengthOf(between) > lengthOf(drawn) / 10) { for (const segment of drawn) axes.add(segment); continue; }
    // With its edges on one layer, an axis is one line in three of those with a neighbour. Tubes at even spaces are now and then in the middle of
    // each other: those are edges.
    const inside = drawn.filter((segment) => centred.get(segment)?.some(([left, right]) => left.layer === layer && !centred.has(left) && !centred.has(right)));
    const beside = drawn.filter((segment) => near.get(segment)?.some(({ other }) => other.layer === layer));
    if (lengthOf(inside) > lengthOf(beside) / 4) for (const segment of inside) axes.add(segment);
  }
  return axes;
}

const own = ({ kind, network, flexible }: Group) => ({ kind, network, flexible });
const lengthOf = (segments: readonly Segment[]) => segments.reduce((sum, { from, to }) => sum + to - from, 0);

/** Distance of `b` from the line of `a`, taken at the middle of `b`. */
function offsetFrom(a: Segment, b: Segment) {
  const middle = (b.from + b.to) / 2;
  const x = b.ux * middle - b.uy * b.offset, y = b.uy * middle + b.ux * b.offset;
  return y * a.ux - x * a.uy - a.offset;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value); else map.set(key, [value]);
}

const TURN = 0.002;
/** Lines that go the same way, sorted across: « 0° » and « 180° » are one way. */
function byDirection(segments: readonly Segment[]) {
  const ways = new Map<number, Segment[]>();
  for (const segment of segments) push(ways, Math.round(Math.atan2(segment.uy, segment.ux) / TURN), segment);
  for (const list of ways.values()) list.sort((a, b) => a.offset - b.offset);
  return ways;
}

const LAST_WAY = Math.round(Math.PI / TURN);

function sideBySide(segments: readonly Segment[], widest: number): Pair[] {
  const ways = byDirection(segments), pairs: Pair[] = [];
  const compare = (a: Segment, b: Segment) => {
    if (Math.abs(a.ux * b.uy - a.uy * b.ux) > TURN) return;
    const gap = Math.abs(offsetFrom(a, b));
    if (gap < THINNEST / 2 || gap > widest || common(a, b)[1] <= common(a, b)[0]) return;
    pairs.push({ a, b, gap });
  };
  for (const [way, list] of ways) {
    // Two lines a fraction of a degree apart meet their offsets at the centre of the plan only.
    const reach = widest + TURN * list.reduce((most, { from, to }) => Math.max(most, Math.abs(from), Math.abs(to)), 0);
    list.forEach((a, index) => {
      for (let at = index + 1; at < list.length && list[at].offset - a.offset <= reach; at += 1) compare(a, list[at]);
    });
    // The next way, whose lines may be parallel to these for the drawing; past the last one, the first, seen backwards.
    const next = ways.get(way === LAST_WAY ? 0 : way + 1);
    if (!next || next === list) continue;
    const back = way === LAST_WAY ? -1 : 1;
    for (const a of list) for (const b of next) if (Math.abs(back * b.offset - a.offset) <= reach) compare(a, b);
  }
  return pairs;
}

/** The stretch of `a` beside `b`, along `a`. */
function common(a: Segment, b: Segment): [number, number] {
  const [from, to] = along(a, b, b.from, b.to);
  return [Math.max(a.from, from), Math.min(a.to, to)];
}

/** A stretch of `b` seen along `a`. */
function along(a: Segment, b: Segment, from: number, to: number): [number, number] {
  const turn = a.ux * b.ux + a.uy * b.uy, shift = (a.ux * -b.uy + a.uy * b.ux) * b.offset;
  const p = from * turn + shift, q = to * turn + shift;
  return p < q ? [p, q] : [q, p];
}

/** These stretches less the one between `from` and `to`. */
const without = (stretches: readonly [number, number][], from: number, to: number) =>
  stretches.flatMap(([a, b]) => ([[a, Math.min(b, from)], [Math.max(a, to), b]] as [number, number][]).filter(([c, d]) => d - c > SAME));

/** Gives the stretch these lines share and none has given yet to one run, and returns its length. */
function take(lines: readonly Segment[], shortest = 0): number {
  const [first, ...others] = lines;
  let shared = first.free;
  for (const other of others) {
    const seen = other.free.map(([from, to]) => along(first, other, from, to));
    shared = shared.flatMap(([from, to]) => seen.flatMap(([p, q]): [number, number][] => (Math.min(to, q) - Math.max(from, p) > SAME ? [[Math.max(from, p), Math.min(to, q)]] : [])));
  }
  shared = shared.filter(([from, to]) => to - from >= shortest);
  if (shared.length === 0) return 0;
  for (const line of lines) for (const [from, to] of shared) {
    const [p, q] = line === first ? [from, to] : along(line, first, from, to);
    line.free = without(line.free, p, q);
  }
  return shared.reduce((sum, [from, to]) => sum + to - from, 0);
}

/** A line drawn twice, or in pieces that touch or overlap, is one line. */
function withoutRepeats(segments: readonly Segment[]): Segment[] {
  const kept: Segment[] = [];
  for (const list of byDirection(segments).values()) {
    const lines: Segment[][] = [];
    const byLayer = Map.groupBy(list, ({ layer }) => layer);
    for (const layer of byLayer.values()) {
      let line: Segment[] = [];
      for (const segment of layer) {
        if (line.length > 0 && segment.offset - line[0].offset > SAME) { lines.push(line); line = []; }
        line.push(segment);
      }
      lines.push(line);
    }
    for (const line of lines) {
      line.sort((a, b) => a.from - b.from);
      let current: Segment | null = null;
      for (const segment of line) {
        if (current && segment.from <= current.to + SAME && Math.abs(offsetFrom(current, segment)) <= SAME) {
          current.to = Math.max(current.to, segment.to);
        } else {
          current = { ...segment };
          kept.push(current);
        }
        current.free = [[current.from, current.to]];
      }
    }
  }
  return kept;
}

/** Outer diameters of tubes, and widths ducts are made in. */
const KNOWN: Record<CadRunKind, readonly number[]> = {
  tube: [...new Set(DIAMETER_TABLE.map(({ od_mm }) => od_mm))],
  duct: [80, 100, 125, 150, 160, 200, 250, 300, 315, 350, 355, 400, 450, 500, 550, 560, 600, 630, 650, 700, 710, 750, 800, 900, 1000, 1100, 1120, 1200, 1250],
};

/** A width that tells two edges: that of a made duct, or of a tube no one spaces two pipes by, 26.9 or 114.3 mm and not 200. */
const isMade = (size: number, kind: CadRunKind) => KNOWN[kind].includes(size) && (kind === "duct" || size % 5 !== 0);

/** Millimetres of a space between two edges: the made size it is within 0.3 mm of, else whole. */
function sizeOf(gap: number, kind: CadRunKind): number {
  const mm = gap * 1000;
  const close = KNOWN[kind].filter((size) => Math.abs(size - mm) <= 0.3).sort((a, b) => Math.abs(a - mm) - Math.abs(b - mm))[0];
  return close ?? Math.round(mm);
}
