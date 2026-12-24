import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { MM_PER_POINT, orientation, orientationGap, segmentLength, SegmentIndex, textCentre, type Point } from "@/lib/takeoff/vectors/geometry";
import { ANGLE_SPAN, RUN_GAP_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { Run } from "@/lib/takeoff/vectors/measure";
import type { PageModel, PageStrokes } from "@/lib/takeoff/vectors/page-model";
import { runSegment } from "@/lib/takeoff/vectors/pipe-strokes";
import type { PrintedSize } from "@/lib/takeoff/vectors/run-bundling";
import { endsApart, heldTogether, type Facing } from "@/lib/takeoff/vectors/side-by-side";
import { isTubeSize, sizeSystems } from "@/lib/takeoff/vectors/tubes/outer-diameters";

// A pipe drawn at its width by its two edges, further apart than the strokes a band takes (run-bundling.ts), is one pipe:
// its length is its axis's. Two parallel strokes of one pen are not enough, two pipes side by side are drawn so. One of
// these says that the two are the edges of one pipe:
// - a line drawn along the exact middle of the two, in another pen than theirs: its axis. That pen must draw axes: in the
//   layer of the edges, or, once named (a member's answer), as a pipe of their network. The measure reads that last one
//   already: it is the pipe, its edges add nothing. A pen nobody has named, out of their layer, that draws little else than
//   such middles, draws axes as well as the third pipe of a bundle: with their width printed on the three, they are one
//   pipe; without it both edges stay, the second one to be checked;
// - the sizes the page prints beside such pairs: two pairs of a pen at least as wide as the size printed on them, more
//   than the pairs that are not. Every pair of that pen as wide as one of those sizes is then a pipe;
// - a third stroke of their pen along their middle, strokes of it closing the three at each end, and their width printed on
//   them, or on others of that pen and that width: three pipes of any pitch between two manifolds are drawn so, on a page
//   that prints that size elsewhere.
//   Two edges closed at both ends alone are a loop of pipe, or a frame.

/** Two edges are parallel to the plotting precision. */
const ANGLE = Math.PI / 180;
/** The pipes a plan draws at their width, in millimetres. */
const WIDTH_MM = { least: 18, most: 450 } as const;
/** The scale of a layout sheet, for the widths of a page of several scales, or of none: only the drawing then tells the edges of a pipe. */
const USUAL_DENOMINATOR = 50;
/** Nearer than this, on paper, the strokes are already one band; how far from its place a line may be plotted. */
const GAP_MIN_PT = 0.9, PLACE_PT = 0.3, SKEW = 0.15;
/** What the two edges share of their length, and how much longer than wide a pipe is. */
const SHARED = 0.76, SLENDER = 2.2, CLOSED_SLENDER = 4;
/** How much of the pair a drawn axis runs along: dash-dot lines leave a third of it blank, and a wall may hide some. */
const AXIS_INK = 0.4;
/** A pen that draws pipes by their edges draws at least this share of its strokes so. */
const AXES_SHARE = 0.5;
/** And a pen that draws their axes draws little else: at least this share of its strokes lies between two edges. A grid line crosses the sheet. */
const BETWEEN_SHARE = 0.5;
/** A line in pieces, on paper: three at least, no longer than the dash of an axis on average. A partition is solid between its doors. */
const DASHES = 3, DASH_PT = 40;
/** Where this share of the pairs of a pen as wide as a printed size end on one drawing, the others are pipes too. */
const HELD_SHARE = 0.75;
/** A printed size beside a pair: how far from its axis, in its own height, beyond half the pair's width. */
const LABEL_REACH = 1.6;

/** `dn`, `notation`: as printed; `outers`: the widths it may stand for. */
type Size = PrintedSize & { at: Point; angle: number; height: number; outers: readonly number[]; network: NetworkCode | null };
/** Two runs facing each other: `edges[0]`, and those that face it on one side. `span`: along the first one; `slack`: how much the gap may vary, where an edge is itself two strokes. */
type Pair = { edges: [number, ...number[]]; gap: number; slack: number; middle: number; span: [number, number]; ink: string; cost: number; facing: Facing };

const point = (run: Run, t: number, offset: number): Point => ({ x: t * run.u.x + offset * run.n.x, y: t * run.u.y + offset * run.n.y });
const alongOf = (run: Run, { x, y }: Point) => x * run.u.x + y * run.u.y;
const acrossOf = (run: Run, { x, y }: Point) => x * run.n.x + y * run.n.y;
const networkOf = (run: Run) => run.network ?? `?${[...run.candidates].sort().join("+")}`;

/**
 * A run on the line its own strokes draw. A run takes the direction of its angle class (run-bundling.ts), up to a degree
 * off its strokes: along a long pipe, its ends lie further away than the pipe is wide.
 */
function onItsStrokes(run: Run): Run {
  let dx = 0, dy = 0, across = 0, ink = 0;
  const strokes = run.printed.map(({ segment }) => segment).filter((segment) => orientationGap(orientation(segment), orientation(runSegment(run))) <= ANGLE_SPAN);
  for (const { x0, y0, x1, y1 } of strokes) {
    const way = (x1 - x0) * run.u.x + (y1 - y0) * run.u.y < 0 ? -1 : 1;
    dx += way * (x1 - x0);
    dy += way * (y1 - y0);
  }
  const length = Math.hypot(dx, dy);
  if (length < 1e-6) return run;
  const u = { x: dx / length, y: dy / length }, n = { x: -u.y, y: u.x };
  for (const { x0, y0, x1, y1 } of strokes) {
    const weight = Math.hypot(x1 - x0, y1 - y0);
    ink += weight;
    across += (weight * ((x0 + x1) * n.x + (y0 + y1) * n.y)) / 2;
  }
  const line = runSegment(run);
  return { ...run, u, n: run.n.x * n.x + run.n.y * n.y < 0 ? { x: -n.x, y: -n.y } : n, offset: (run.n.x * n.x + run.n.y * n.y < 0 ? -1 : 1) * across / ink,
    a: line.x0 * u.x + line.y0 * u.y, b: line.x1 * u.x + line.y1 * u.y };
}

/** The length of the union of the intervals. */
export function covered(intervals: ReadonlyArray<[number, number]>) {
  let total = 0, end = -Infinity;
  for (const [lo, hi] of [...intervals].sort((a, b) => a[0] - b[0])) {
    total += Math.max(0, hi - Math.max(lo, end));
    end = Math.max(end, hi);
  }
  return total;
}

/** The pipe sizes the page prints: its labels', and the diameters printed alone (« Ø200 »). */
function printedSizes(model: PageModel, labels: readonly LabelBlock[]): Size[] {
  const sizes: Size[] = labels.flatMap((block) => {
    const { label } = block;
    if (!isTubeSize(label)) return [];
    const outers = sizeSystems(label.material).flatMap((system) => system.outerDiameter(label.dn) ?? []);
    return [{ at: block.centre, angle: block.angle, height: block.height, dn: label.dn, notation: label.notation, outers, network: label.network }];
  });
  for (const text of model.extraction.texts) {
    const dn = Number(/^\s*[ØøΦφ⌀∅]\s*(\d{2,3})(?![\d.,x×/])/.exec(text.str)?.[1]);
    const at = textCentre(text);
    if (dn && !sizes.some((size) => Math.hypot(size.at.x - at.x, size.at.y - at.y) < text.height)) sizes.push({ at, angle: text.angle, height: text.height, dn, notation: "Ø", outers: [dn], network: null });
  }
  return sizes;
}

/** Runs of one network and one ink facing each other, best first. */
function facingPairs(runs: readonly Run[], index: SegmentIndex, inks: readonly string[], scale: number): Pair[] {
  const least = Math.max(GAP_MIN_PT, WIDTH_MM.least / scale), most = WIDTH_MM.most / scale;
  return runs.flatMap((run, id) => {
    const length = run.b - run.a, axis = index.segments[id];
    if (length < Math.max(5, SLENDER * least)) return [];
    const facing: Array<{ id: number; across: number; span: [number, number] }> = [];
    for (const other of index.along(axis, most)) {
      if (other === id || inks[other] !== inks[id] || networkOf(runs[other]) !== networkOf(run)) continue;
      const segment = index.segments[other];
      if (orientationGap(orientation(axis), orientation(segment)) > ANGLE) continue;
      const ends = [{ x: segment.x0, y: segment.y0 }, { x: segment.x1, y: segment.y1 }];
      const across = ends.map((end) => acrossOf(run, end) - run.offset), along = ends.map((end) => alongOf(run, end));
      const mean = (across[0] + across[1]) / 2, gap = Math.abs(mean);
      if (gap < least || gap > most || Math.abs(across[0] - across[1]) > Math.max(PLACE_PT, SKEW * gap)) continue;
      const span: [number, number] = [Math.min(...along), Math.max(...along)];
      const shared = Math.min(run.b, span[1]) - Math.max(run.a, span[0]);
      if (shared < Math.max(Math.min(5, gap), SHARED * (span[1] - span[0]))) continue;
      facing.push({ id: other, across: mean, span });
    }
    return facing.flatMap((first) => {
      const others = facing.filter(({ across }) => Math.abs(across - first.across) <= PLACE_PT);
      if (others.some(({ id: other, span }) => span[1] - span[0] > first.span[1] - first.span[0] || (span[1] - span[0] === first.span[1] - first.span[0] && other < first.id))) return [];
      const gap = Math.abs(first.across), inside = others.map(({ span }): [number, number] => [Math.max(run.a, span[0]), Math.min(run.b, span[1])]);
      const shared = covered(inside);
      if (shared < Math.max(5, SLENDER * gap, SHARED * length)) return [];
      const low = Math.min(...others.map(({ span }) => span[0])), high = Math.max(...others.map(({ span }) => span[1]));
      // Two edges end apart where the pipe turns: its axis ends between them. Further apart, one is cut by a fitting.
      const end = (own: number, facing: number, outer: number) => (Math.abs(own - facing) <= 1.2 * gap ? (own + facing) / 2 : outer);
      const lines: Facing = { u: run.u, n: run.n, offsets: [run.offset, run.offset + first.across], ends: [[run.a, run.b], [low, high]], network: run.network };
      return [{ edges: [id, ...others.map((other) => other.id)] as [number, ...number[]], gap, slack: (run.width + Math.max(...others.map((other) => runs[other.id].width))) / 2, middle: run.offset + first.across / 2, ink: inks[id],
        span: [end(run.a, low, Math.min(run.a, low)), end(run.b, high, Math.max(run.b, high))] as [number, number],
        facing: lines, cost: gap + 2 * (Math.abs(run.a - low) + Math.abs(run.b - high)) + (length - shared) }];
    });
  }).sort((a, b) => a.cost - b.cost);
}

/**
 * The runs of the pipes drawn by their two edges, each on its axis. `families`: the network each group of the page draws,
 * null for none: a middle line of another network is that network's pipe. `apart`: two runs whose own labels print two
 * different pipes. `labelsOf`: the labels of a run, those at the end of a leader too.
 */
export function joinPipeEdges(read: readonly Run[], page: { model: PageModel; allStrokes: PageStrokes; labels: readonly LabelBlock[]; denominator: number | null; width: number;
  networks: ReadonlyArray<NetworkCode | null>; apart: (one: number, other: number) => boolean; labelsOf: (id: number) => readonly LabelBlock[] }): Run[] {
  const { model, denominator, width } = page;
  if (read.length < 2) return [...read];
  const runs = read.map(onItsStrokes);
  const scale = MM_PER_POINT * (denominator ?? USUAL_DENOMINATOR), { groups } = model.extraction;
  const inkOfStyle = (style: number) => `${groups[style].color}|${groups[style].layer}`;
  const inks = runs.map(({ styles }) => [...new Set(styles.map(inkOfStyle))].sort().join(";"));
  const segments = runs.map(runSegment), index = new SegmentIndex(segments, width);
  const pairs = facingPairs(runs, index, inks, scale);
  if (!pairs.length) return [...read];
  const strokes = page.allStrokes();

  const pensByInk = new Map<string, Set<number>>();
  /** The styles that draw in the ink of a pair. */
  const pensOf = (ink: string) => {
    const known = pensByInk.get(ink) ?? new Set(groups.flatMap((_, style) => (ink.split(";").includes(inkOfStyle(style)) ? [style] : [])));
    pensByInk.set(ink, known);
    return known;
  };

  /** What the middle of a pair holds: the runs of its network there, and whether another pen draws its axis. */
  const middleOf = ({ edges: [first], gap, middle, span, ink }: Pair) => {
    const run = runs[first], theta = orientation(segments[first]), place = Math.max(PLACE_PT, 0.08 * gap), length = span[1] - span[0];
    // Read along the axis: a disc as wide as a long pipe holds the whole sheet, once for each pipe.
    const [from, to] = span.map((t) => point(run, t, middle)), axis = { x0: from.x, y0: from.y, x1: to.x, y1: to.y }, edgePens = pensOf(ink);
    const onAxis = (segment: { x0: number; y0: number; x1: number; y1: number }): [number, number] | null => {
      const ends = [{ x: segment.x0, y: segment.y0 }, { x: segment.x1, y: segment.y1 }];
      if (ends.some((end) => Math.abs(acrossOf(run, end) - middle) > place)) return null;
      const [lo, hi] = ends.map((end) => alongOf(run, end)).sort((a, b) => a - b);
      return hi > span[0] && lo < span[1] ? [Math.max(lo, span[0]), Math.min(hi, span[1])] : null;
    };
    const own = index.along(axis, place).filter((id) => networkOf(runs[id]) === networkOf(run) && orientationGap(orientation(segments[id]), theta) <= 2 * ANGLE && onAxis(segments[id]));
    const byStyle = new Map<number, Array<[number, number]>>();
    for (const id of strokes.along(axis, place)) {
      const segment = strokes.at(id), style = model.segmentStyle[id], drawn = page.networks[model.segmentGroup[id]];
      if (model.segmentNearWhite[id] || edgePens.has(style) || (drawn !== null && drawn !== run.network)) continue;
      const inside = onAxis(segment);
      if (!inside) continue;
      const list = byStyle.get(style) ?? [];
      list.push(inside);
      byStyle.set(style, list);
    }
    return { own, read: covered(own.flatMap((id) => { const inside = onAxis(segments[id]); return inside ? [inside] : []; })) >= AXIS_INK * length,
      pens: [...byStyle].flatMap(([style, list]) => { const drawn = covered(list); return drawn >= AXIS_INK * length ? [{ style, drawn, dashed: groups[style].dash !== null || (list.length >= DASHES && drawn / list.length <= DASH_PT) }] : []; }) };
  };
  const middles = new Map(pairs.map((pair) => [pair, middleOf(pair)]));
  // A wall may run along the middle of two pipes: another pen draws axes in the layer of the edges, or between most of what
  // their pen draws.
  const inkOf = new Map<string, number>(), between = new Map<string, Set<number>>(), onAxes = new Map<number, Map<number, number>>();
  runs.forEach((run, id) => inkOf.set(inks[id], (inkOf.get(inks[id]) ?? 0) + run.b - run.a));
  for (const [{ edges, ink }, { pens }] of middles) for (const { style, drawn } of pens) {
    const key = `${style}|${ink}`, ids = between.get(key) ?? new Set(), lengths = onAxes.get(style) ?? new Map<number, number>();
    edges.forEach((id) => ids.add(id));
    between.set(key, ids);
    // Each pair is read from both its edges: its axis counts once.
    onAxes.set(style, lengths.set(Math.min(...edges), Math.max(drawn, lengths.get(Math.min(...edges)) ?? 0)));
  }
  const holds = heldTogether(model, strokes), known = new Map<Pair, boolean>();
  const held = (pair: Pair) => { const said = known.get(pair) ?? holds(pair.facing); known.set(pair, said); return said; };
  let inkOfPen: Float64Array | undefined;
  /** Whether a pen draws axes of pipes, and little else. */
  const drawsLittleElse = (style: number) => {
    if (!inkOfPen) {
      const ink = new Float64Array(groups.length);
      model.segmentStyle.forEach((own, id) => { ink[own] += segmentLength(strokes.at(id)); });
      inkOfPen = ink;
    }
    return [...onAxes.get(style)?.values() ?? []].reduce((sum, length) => sum + length, 0) >= BETWEEN_SHARE * inkOfPen[style];
  };
  const inLayerOf = (style: number, { edges: [first] }: Pair) => groups[style].layer !== null && runs[first].styles.every((edge) => groups[edge].layer === groups[style].layer);
  const drawsAxes = ({ style, dashed }: { style: number; dashed: boolean }, pair: Pair) => {
    const { ink } = pair, sameLayer = inLayerOf(style, pair);
    // A solid line is as well the axis of the partition between two pipes, or a third pipe whose network nobody has named
    // yet, between a supply and its return; a dash-dot one the grid of the structure.
    if (endsApart(pair.facing) || !(dashed || held(pair)) || !(sameLayer || drawsLittleElse(style))) return false;
    return sameLayer
      || [...between.get(`${style}|${ink}`) ?? []].reduce((sum, id) => sum + runs[id].b - runs[id].a, 0) >= AXES_SHARE * (inkOf.get(ink) ?? 0);
  };
  const named = new Set(page.networks.flatMap((network, group) => (network === null ? [] : [`${group}|${network}`])));
  /** Whether strokes of the pair's own ink close it at both ends. */
  const closed = ({ edges: [first], gap, middle, span, ink }: Pair) => {
    const run = runs[first];
    if (span[1] - span[0] < CLOSED_SLENDER * gap) return false;
    return span.every((end) => strokes.near(point(run, end, middle), gap).some((id) => {
      const segment = strokes.at(id);
      if (model.segmentNearWhite[id] || !pensOf(ink).has(model.segmentStyle[id])) return false;
      const across = [acrossOf(run, { x: segment.x0, y: segment.y0 }), acrossOf(run, { x: segment.x1, y: segment.y1 })].sort((a, b) => a - b);
      const along = [alongOf(run, { x: segment.x0, y: segment.y0 }), alongOf(run, { x: segment.x1, y: segment.y1 })];
      return Math.abs(across[0] - (middle - gap / 2)) <= PLACE_PT && Math.abs(across[1] - (middle + gap / 2)) <= PLACE_PT && along.every((t) => Math.abs(t - end) <= PLACE_PT);
    }));
  };
  // The sizes printed beside the pairs: each goes to the nearest pair it runs along.
  const tolerance = (outer: number) => Math.max(0.18 * scale, 0.03 * outer);
  const proven = new Map<string, { sizes: Map<number, PrintedSize>; right: number; wrong: number }>();
  const sizesPrinted = denominator ? printedSizes(model, page.labels) : [];
  for (const size of sizesPrinted) {
    let best: { pair: Pair; cost: number } | null = null;
    for (const pair of pairs) {
      const run = runs[pair.edges[0]];
      if (size.network !== null && run.network !== null && size.network !== run.network) continue;
      if (orientationGap(orientation(segments[pair.edges[0]]), ((size.angle % Math.PI) + Math.PI) % Math.PI) > 3 * ANGLE) continue;
      const t = alongOf(run, size.at), across = Math.abs(acrossOf(run, size.at) - pair.middle);
      if (t < pair.span[0] || t > pair.span[1] || across > pair.gap / 2 + LABEL_REACH * size.height) continue;
      if (!best || across + pair.cost / 1000 < best.cost) best = { pair, cost: across + pair.cost / 1000 };
    }
    if (!best) continue;
    const known = proven.get(best.pair.ink) ?? { sizes: new Map<number, PrintedSize>(), right: 0, wrong: 0 }, drawn = best.pair.gap * scale;
    const outer = size.outers.find((value) => Math.abs(value - drawn) <= tolerance(value) + best.pair.slack * scale);
    if (outer === undefined) known.wrong += 1;
    else {
      known.right += 1;
      known.sizes.set(outer, { dn: size.dn, notation: size.notation });
    }
    proven.set(best.pair.ink, known);
  }
  /** The size a pair draws, among those the page proves for its pen: the nearest to its width. */
  const sizeOf = ({ ink, gap, slack }: Pair): PrintedSize | null => {
    const known = proven.get(ink), away = (outer: number) => Math.max(0, Math.abs(outer - gap * scale) - slack * scale);
    if (!known || known.right < 2 || known.right <= known.wrong) return null;
    const [best] = [...known.sizes].filter(([outer]) => away(outer) <= tolerance(outer)).sort(([one], [other]) => away(one) - away(other));
    return best?.[1] ?? null;
  };

  /** Whether the width of a pair is printed on it: beside it, or at the end of a leader that lands on one of its lines. */
  const printedOn = (pair: Pair, { own }: ReturnType<typeof middleOf>) => {
    const { edges: [first], span, middle, gap, slack } = pair, blocks = [...pair.edges, ...own].flatMap((id) => page.labelsOf(id).map(({ centre }) => centre));
    return sizesPrinted.some(({ at: place, height, network, outers }) => (network === null || network === runs[first].network) && outers.some((outer) => Math.abs(outer - gap * scale) <= tolerance(outer) + slack * scale)
      && (blocks.includes(place) || (alongOf(runs[first], place) >= span[0] && alongOf(runs[first], place) <= span[1] && Math.abs(acrossOf(runs[first], place) - middle) <= gap / 2 + LABEL_REACH * height)));
  };

  // Three lines closed at both ends, their width printed on them: the others of that pen and that width are pipes too.
  const threes = pairs.filter((pair) => middles.get(pair)!.read && closed(pair)), proof = threes.filter((pair) => printedOn(pair, middles.get(pair)!));
  const inThree = new Set(threes.filter(({ ink, gap }) => proof.some((other) => other.ink === ink && Math.abs(other.gap - gap) <= PLACE_PT)));

  // The width of a pipe is as well the gap of two (side-by-side.ts): the pairs as wide as a printed size are one pipe where
  // their ends say so, or those of nearly every such pair of their pen.
  const sized = new Map(pairs.flatMap((pair) => { const size = sizeOf(pair); return size === null ? [] : [[pair, size] as const]; }));
  const bySize = (pair: Pair) => sized.has(pair) && !endsApart(pair.facing) && (held(pair) || heldInk(pair.ink));
  const heldInk = (ink: string) => {
    const drawn = [...sized.keys()].filter((pair) => pair.ink === ink), together = drawn.filter(held).length;
    return together > 0 && together >= HELD_SHARE * drawn.length;
  };
  /** Whether pairs of that pen go apart and none is held together: its lines are pipes. */
  const drawnSingle = (ink: string) => {
    const drawn = [...sized.keys()].filter((pair) => pair.ink === ink);
    return drawn.some(({ facing }) => endsApart(facing)) && !drawn.some(held);
  };

  /** Where the size of an axis may change: at the joints of its edges, and of the line between them unless it is dashed. */
  const jointsOf = (axis: Run, { edges }: Pair, own: readonly number[]) => {
    const on = (run: Run, places: readonly number[]) => places.map((t) => alongOf(axis, point(run, t, run.offset)));
    return [...edges.map((id) => read[id]).flatMap((run) => on(run, [run.a, ...run.breaks, run.b])), ...own.map((id) => read[id]).flatMap((run) => (run.dashGaps ? [] : on(run, run.breaks)))];
  };

  const taken = new Set<number>(), unproven: Pair[] = [], axes: Array<{ axis: Run; made: number[] }> = [], axisOf = new Map<number, Run>();
  for (const pair of pairs) {
    if (pair.edges.some((id, at) => taken.has(id) || (at > 0 && page.apart(pair.edges[0], id)))) continue;
    const middle = middles.get(pair) as ReturnType<typeof middleOf>, size = sized.get(pair) ?? null;
    // Nor where the line between them prints another pipe than one of them: it is no axis, they are three pipes.
    if (middle.own.some((id) => pair.edges.some((edge) => page.apart(edge, id)))) continue;
    const read = middle.read && middle.pens.some(({ style }) => named.has(`${model.groupOf[style]}|${runs[pair.edges[0]].network}`));
    if (!(read || bySize(pair) || middle.pens.some((pen) => inLayerOf(pen.style, pair) && drawsAxes(pen, pair)) || inThree.has(pair))) {
      if (!middle.pens.some((pen) => drawsAxes(pen, pair))) continue;
      if (!printedOn(pair, middle)) { unproven.push(pair); continue; }
    }
    // The measure may read the axis already, from one fitting to the next or all along: the pairs along it are one pipe.
    const joined = middle.own.map((id) => axisOf.get(id)).find((axis) => axis !== undefined);
    const own = middle.own.filter((id) => !taken.has(id)), all = [...pair.edges, ...own].map((id) => runs[id]), printed = all.flatMap((entry) => entry.printed);
    const run = joined ?? runs[pair.edges[0]];
    const ends = [...pair.span.map((t) => point(runs[pair.edges[0]], t, pair.middle)), ...own.flatMap((id) => [{ x: segments[id].x0, y: segments[id].y0 }, { x: segments[id].x1, y: segments[id].y1 }])].map((end) => alongOf(run, end));
    [...pair.edges, ...own].forEach((id) => taken.add(id));
    const axis: Run = joined ?? { a: Infinity, b: -Infinity, offset: pair.middle, width: pair.gap, u: run.u, n: run.n, network: run.network, candidates: [], breaks: [], styles: [], printed: [], labelRails: [], drawnSize: size };
    axis.a = Math.min(axis.a, ...ends);
    axis.b = Math.max(axis.b, ...ends);
    axis.candidates = [...new Set([...axis.candidates, ...all.flatMap((entry) => entry.candidates)])];
    axis.styles = [...new Set([...axis.styles, ...all.flatMap((entry) => entry.styles)])];
    axis.breaks = [...axis.breaks, ...jointsOf(axis, pair, own)].sort((one, other) => one - other);
    axis.printed.push(...printed);
    axis.labelRails?.push(...printed);
    own.forEach((id) => axisOf.set(id, axis));
    if (joined) axes.find((one) => one.axis === joined)?.made.push(...pair.edges, ...own);
    else axes.push({ axis, made: [...pair.edges, ...own] });
  }
  /** The side of a pair the sizes printed along it stand on, 0 or 1. */
  const labelledSide = ({ edges: [first], span, middle, gap, facing: { offsets } }: Pair) => {
    const beside = sizesPrinted.flatMap(({ at: place, height }) => {
      const t = alongOf(runs[first], place), across = acrossOf(runs[first], place);
      return t >= span[0] && t <= span[1] && Math.abs(across - middle) <= gap / 2 + LABEL_REACH * height ? [across - middle] : [];
    }).sort((one, two) => Math.abs(one) - Math.abs(two));
    return beside.length && beside[0] * (offsets[1] - middle) > 0 ? 1 : 0;
  };
  // As wide as a printed size, or with a line nobody has named along their middle, and nothing says whether it is one pipe or
  // two: both lines stay, the one no size is printed on to be checked.
  const second = new Set<number>(), seen = new Set(taken);
  for (const pair of [...sized.keys(), ...unproven]) {
    const { edges: [first, ...others], ink, facing } = pair;
    if (pair.edges.some((id) => seen.has(id)) || endsApart(facing) || others.some((id) => page.apart(first, id)) || drawnSingle(ink)) continue;
    pair.edges.forEach((id) => seen.add(id));
    (labelledSide(pair) ? [first] : others).forEach((id) => second.add(id));
  }
  const lines = second.size ? read.map((run, id) => (second.has(id) ? { ...run, second: true as const } : run)) : read;
  if (!axes.length) return [...lines];
  // What lies between the two edges, joints and closings, is the pipe's, but a line that prints another pipe than theirs.
  const inside = (id: number) => axes.some(({ axis, made }) => networkOf(runs[id]) === networkOf(axis) && !made.some((one) => page.apart(one, id)) && [{ x: segments[id].x0, y: segments[id].y0 }, { x: segments[id].x1, y: segments[id].y1 }]
    .every((end) => Math.abs(acrossOf(axis, end) - axis.offset) <= axis.width / 2 + PLACE_PT && alongOf(axis, end) >= axis.a - axis.width / 2 - PLACE_PT && alongOf(axis, end) <= axis.b + axis.width / 2 + PLACE_PT));
  return [...lines.filter((_, id) => !taken.has(id) && !inside(id)), ...axes.map(({ axis }) => ({ ...axis, breaks: axis.breaks.filter((at) => at > axis.a && at < axis.b) }))];
}

/** Two strokes this close are one line on paper: how far beyond the wider of two bands the other may reach. */
export const ON_LINE_PT = 0.5;

/**
 * The runs of a page, each length of a network drawn once: where a run lies along a longer one of its network (in another
 * layer or another pen, or a piece of the same line drawn again), the narrower of the two within the band of the wider,
 * that part of it is the longer one's. What goes on beyond it stays. `apart`: two runs whose own labels print two different pipes, one above the other.
 */
export function dropCoveredRuns(runs: readonly Run[], width: number, apart: (one: number, other: number) => boolean): Run[] {
  if (runs.length < 2) return [...runs];
  const segments = runs.map(runSegment), index = new SegmentIndex(segments, width);
  return runs.flatMap((run, id) => {
    const length = run.b - run.a, theta = orientation(segments[id]), inside: Array<[number, number]> = [];
    const middle = point(run, (run.a + run.b) / 2, run.offset);
    for (const other of index.near(middle, length / 2)) {
      const host = runs[other], longer = host.b - host.a - length;
      if (other === id || longer < 0 || (longer === 0 && other > id) || networkOf(host) !== networkOf(run)) continue;
      if (orientationGap(orientation(segments[other]), theta) > ANGLE) continue;
      const ends = [segments[id].x0, segments[id].x1].map((x, end) => ({ x, y: end ? segments[id].y1 : segments[id].y0 }));
      const [from, to] = ends.map((end) => alongOf(host, end)), [near, far] = ends.map((end) => acrossOf(host, end) - host.offset);
      const lo = Math.max(host.a, Math.min(from, to)), hi = Math.min(host.b, Math.max(from, to));
      if (hi <= lo) continue;
      const share = (t: number) => (t - from) / (to - from), away = (t: number) => Math.abs(near + share(t) * (far - near));
      if (Math.max(away(lo), away(hi)) > Math.abs(host.width - run.width) / 2 + ON_LINE_PT || apart(id, other)) continue;
      inside.push([share(lo), share(hi)].sort((a, b) => a - b).map((part) => run.a + part * length) as [number, number]);
    }
    if (!inside.length) return [run];
    const pieces: Run[] = [];
    let cursor = run.a;
    for (const [lo, hi] of [...inside.sort((a, b) => a[0] - b[0]), [run.b, run.b]]) {
      if (lo - cursor > RUN_GAP_PT) pieces.push({ ...run, a: cursor, b: lo, breaks: run.breaks.filter((value) => value > cursor && value < lo) });
      cursor = Math.max(cursor, hi);
    }
    return pieces;
  });
}
