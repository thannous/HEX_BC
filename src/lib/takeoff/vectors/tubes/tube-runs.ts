import { distance, distanceToSegment, MM_PER_POINT, segmentLength, SegmentIndex, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { NetworkRun } from "@/lib/takeoff/vectors/measure";
import type { PipeBridge } from "@/lib/takeoff/vectors/pipe-gaps";
import { familyOf, fittingReach, readTubes, type Tube, type TubeIdentity, type TubeLanding, type TubeReading } from "@/lib/takeoff/vectors/tubes/read-tubes";
import type { Ring } from "@/lib/takeoff/vectors/tubes/rings";
import { PRINTED_LABELS_MIN, proveScale } from "@/lib/takeoff/vectors/tubes/scale-proof";
import { fluidOf, pointsAtPair } from "@/lib/takeoff/vectors/tubes/tube-labels";
import { isRectangularNotation, subNetworkOfLabel } from "@/lib/takeoff/vectors/vocabulary";

// The tubes of a page as the runs of its measure, in place of the runs read from the strokes of the same pipes.

const TOUCH_PT = 0.6;
const STRAIGHT_COS = 0.9998;
const ASIDE_PT = 0.3;
const SAME_END_PT = 0.05;

/**
 * Where a pipe is measured to when it meets a riser or leaves a main pipe: true, their axes, as at every elbow, fittings
 * included; false, what is drawn of it, the edge of the circle and the face of the main.
 */
const TO_THE_AXIS = true;
/** How far aside of a pipe's axis the centre of its riser may be, and how far from a pipe's size its circle. */
const RISER = { asidePt: 1, size: (outer: number) => 0.06 * outer + 1 } as const;

type Chain = { tube: Tube; segment: Segment; length: number; bridges: PipeBridge[] };

/** Pieces of one tube end to end on one line, and the passages between them, are one run. */
function chainTubes(tubes: readonly Tube[]): Chain[] {
  const index = new SegmentIndex(tubes.map(({ segment }) => segment), 1);
  const used = new Uint8Array(tubes.length);
  const same = (left: Tube, right: Tube) => left.pen === right.pen && left.outer === right.outer;
  /** The piece carrying on from an end of a tube, and that piece's own far end. */
  const next = (tube: Tube, at: Point, ux: number, uy: number) => {
    for (const id of index.near(at, TOUCH_PT)) {
      if (used[id] || !same(tube, tubes[id])) continue;
      const { x0, y0, x1, y1 } = tubes[id].segment;
      for (const [near, far] of [[{ x: x0, y: y0 }, { x: x1, y: y1 }], [{ x: x1, y: y1 }, { x: x0, y: y0 }]] as const) {
        const length = distance(near, far);
        const dx = near.x - at.x, dy = near.y - at.y;
        if (Math.hypot(dx, dy) <= TOUCH_PT && Math.abs(dy * ux - dx * uy) <= ASIDE_PT
          && ((far.x - near.x) * ux + (far.y - near.y) * uy) / length > STRAIGHT_COS) return { id, near, far };
      }
    }
    return null;
  };
  // The longest piece of a run carries its direction.
  const order = tubes.map((tube, id) => ({ id, length: segmentLength(tube.segment) })).filter(({ id }) => !tubes[id].bridge).sort((a, b) => b.length - a.length);
  return order.flatMap(({ id: start, length: own }) => {
    if (used[start]) return [];
    used[start] = 1;
    const tube = tubes[start], { x0, y0, x1, y1 } = tube.segment;
    const ends: [Point, Point] = [{ x: x0, y: y0 }, { x: x1, y: y1 }];
    const bridges: PipeBridge[] = [];
    for (const side of [0, 1] as const) {
      const sign = side ? 1 : -1, ux = (sign * (x1 - x0)) / own, uy = (sign * (y1 - y0)) / own;
      for (let found = next(tube, ends[side], ux, uy); found; found = next(tube, ends[side], ux, uy)) {
        used[found.id] = 1;
        if (tubes[found.id].bridge) bridges.push({ kind: "hidden", from: found.near, to: found.far });
        ends[side] = found.far;
      }
    }
    const segment = { x0: ends[0].x, y0: ends[0].y, x1: ends[1].x, y1: ends[1].y };
    return [{ tube, segment, length: segmentLength(segment), bridges }];
  });
}

/**
 * A pipe is measured on its axis, its fittings included: tubes end where a fitting starts, so each one goes on to the
 * crossing of its axis with the next one's at an elbow, to the middle of a reducer, and to the axis of the riser or of the
 * pipe it leaves (TO_THE_AXIS).
 */
function joinFittings(chains: readonly Chain[], rings: readonly Ring[], mm: number): Chain[] {
  type End = { chain: number; side: 0 | 1; at: Point; ux: number; uy: number; reach: number };
  const ends = chains.flatMap(({ tube, segment: { x0, y0, x1, y1 }, length }, chain): End[] => {
    const ux = (x1 - x0) / length, uy = (y1 - y0) / length, reach = fittingReach(tube.outer) / mm;
    return [{ chain, side: 0, at: { x: x0, y: y0 }, ux: -ux, uy: -uy, reach }, { chain, side: 1, at: { x: x1, y: y1 }, ux, uy, reach }];
  });
  const moved = new Map<End, Point>();
  const move = (end: End, by: number) => moved.set(end, { x: end.at.x + end.ux * by, y: end.at.y + end.uy * by });
  const near = new SegmentIndex(ends.map(({ at }) => ({ x0: at.x, y0: at.y, x1: at.x, y1: at.y })), 1);
  const widest = Math.max(0, ...ends.map(({ reach }) => reach));
  const meetings = ends.flatMap((end, id) => near.near(end.at, end.reach + widest).flatMap((other) => {
    const next = ends[other];
    if (other <= id || next.chain === end.chain || chains[next.chain].tube.pen !== chains[end.chain].tube.pen) return [];
    const dx = next.at.x - end.at.x, dy = next.at.y - end.at.y, cross = end.ux * next.uy - end.uy * next.ux;
    if (Math.abs(cross) < 0.03) {
      const gap = dx * end.ux + dy * end.uy;
      if (end.ux * next.ux + end.uy * next.uy > 0 || gap < 0 || gap > end.reach + next.reach || Math.abs(dy * end.ux - dx * end.uy) > ASIDE_PT) return [];
      return [{ end, next, by: gap / 2, nextBy: gap / 2 }];
    }
    // How far each axis goes to their crossing; an end past it is another pipe's.
    const by = (dx * next.uy - dy * next.ux) / cross, nextBy = (dx * end.uy - dy * end.ux) / cross;
    return by < -ASIDE_PT || nextBy < -ASIDE_PT || by > end.reach || nextBy > next.reach ? [] : [{ end, next, by, nextBy }];
  })).sort((left, right) => left.by + left.nextBy - right.by - right.nextBy);
  for (const { end, next, by, nextBy } of meetings) {
    if (moved.has(end) || moved.has(next)) continue;
    move(end, by);
    move(next, nextBy);
  }
  const segments = chains.map(({ segment: { x0, y0, x1, y1 } }, chain): Segment => {
    const from = moved.get(ends[2 * chain]), to = moved.get(ends[2 * chain + 1]);
    return { x0: from?.x ?? x0, y0: from?.y ?? y0, x1: to?.x ?? x1, y1: to?.y ?? y1 };
  });
  const mains = new SegmentIndex(segments, 1);
  /** How far an end may go before another piece of its own pipe, drawn on the same axis: that piece covers the rest of the way. */
  const free = (end: End, to: number) => {
    const { tube } = chains[end.chain];
    for (const id of mains.near(end.at, to)) {
      if (id === end.chain || chains[id].tube.pen !== tube.pen) continue;
      const { x0, y0, x1, y1 } = segments[id], dx = x1 - x0, dy = y1 - y0;
      // Two pipes side by side are a diameter apart at least.
      if (Math.abs(dy * end.ux - dx * end.uy) > 0.03 * segmentLength(segments[id])
        || Math.abs((y0 - end.at.y) * end.ux - (x0 - end.at.x) * end.uy) > Math.max(tube.outer, chains[id].tube.outer) / 2 / mm) continue;
      const [near, far] = [[x0, y0], [x1, y1]].map(([x, y]) => (x - end.at.x) * end.ux + (y - end.at.y) * end.uy).sort((left, right) => left - right);
      // Of two pieces ending together, one goes on.
      if (far > SAME_END_PT || (far >= -SAME_END_PT && id < end.chain)) to = Math.min(to, Math.max(0, near));
    }
    return to;
  };
  // A circle of the size of no pipe of its pen is a valve's body or a pump's, not a riser.
  const drawn = [...new Map(chains.map(({ tube: { pen, outer } }) => [`${pen} ${outer}`, { pen, outer }])).values()];
  const risers = !TO_THE_AXIS ? [] : rings.filter((ring) => drawn.some(({ pen, outer }) => pen === ring.pen && Math.abs(ring.diameter * mm - outer) <= RISER.size(outer)));
  const centres = new SegmentIndex(risers.map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y })), 1), widestRiser = Math.max(0, ...risers.map(({ diameter }) => diameter / 2));
  for (const end of ends) {
    if (moved.has(end)) continue;
    const { tube } = chains[end.chain];
    let to = Infinity;
    // A pipe going up or down at its end stops at the circle of its riser, of its own size or wider.
    for (const id of centres.near(end.at, end.reach + widestRiser)) {
      const { x, y, pen, diameter } = risers[id], dx = x - end.at.x, dy = y - end.at.y, by = dx * end.ux + dy * end.uy;
      if (pen !== tube.pen || diameter * mm < 0.9 * tube.outer || Math.abs(dy * end.ux - dx * end.uy) > RISER.asidePt) continue;
      if (by > 0 && by <= end.reach + diameter / 2) to = Math.min(to, by);
    }
    for (const id of mains.near(end.at, end.reach + widest)) {
      if (id === end.chain || chains[id].tube.pen !== tube.pen) continue;
      const { x0, y0, x1, y1 } = segments[id], length = segmentLength(segments[id]), ux = (x1 - x0) / length, uy = (y1 - y0) / length;
      const cross = end.ux * uy - end.uy * ux;
      if (Math.abs(cross) < 0.3) continue;
      const dx = x0 - end.at.x, dy = y0 - end.at.y, by = (dx * uy - dy * ux) / cross, along = (dx * end.uy - dy * end.ux) / cross;
      const toFace = by - chains[id].tube.outer / 2 / mm / Math.abs(cross), goal = TO_THE_AXIS ? by : toFace;
      if (along >= 0 && along <= length && goal > 0 && by <= end.reach + chains[id].tube.outer / 2 / mm) to = Math.min(to, goal);
    }
    if (to < Infinity) move(end, free(end, to));
  }
  return chains.map((chain, id) => {
    const { x0, y0, x1, y1 } = chain.segment, from = moved.get(ends[2 * id]), to = moved.get(ends[2 * id + 1]);
    const segment = { x0: from?.x ?? x0, y0: from?.y ?? y0, x1: to?.x ?? x1, y1: to?.y ?? y1 };
    return { ...chain, segment, length: segmentLength(segment) };
  });
}

const TIP_MARGIN_PT = 2;
/** A tip this close to the middle of two crossing tubes names both. */
const TIP_TIE_PT = 0.3;

/** The labels ending in each run: a tip between two crossing tubes of one size is the nearest one's. */
function landingsOf(chains: readonly Chain[], landings: readonly TubeLanding[], mm: number): TubeLanding[][] {
  const index = new SegmentIndex(chains.map(({ segment }) => segment), 1), own = chains.map(() => [] as TubeLanding[]);
  for (const landing of landings) {
    const reach = landing.outer / 2 / mm + TIP_MARGIN_PT;
    const near = index.near(landing.tip, reach).flatMap((id) => {
      const { tube, segment } = chains[id], away = distanceToSegment(landing.tip, segment);
      return tube.pen === landing.pen && tube.outer === landing.outer && away <= reach ? [{ id, away }] : [];
    });
    const least = Math.min(...near.map(({ away }) => away));
    for (const { id, away } of near) if (away <= least + TIP_TIE_PT) own[id].push(landing);
  }
  return own;
}

/** The runs of one pen that meet: at an elbow, at a reducer, at a riser, or a branch at the pipe it leaves. */
function connections(chains: readonly Chain[], mm: number): Array<Set<number>> {
  const index = new SegmentIndex(chains.map(({ segment }) => segment), 1), links = chains.map(() => new Set<number>());
  const widest = chains.reduce((most, { tube }) => Math.max(most, tube.outer), 0) / 2 / mm + 1;
  chains.forEach(({ tube, segment: { x0, y0, x1, y1 }, length }, id) => {
    for (const end of [{ x: x0, y: y0 }, { x: x1, y: y1 }]) for (const other of index.near(end, widest)) {
      const { tube: next, segment, length: far } = chains[other];
      if (other === id || next.pen !== tube.pen || distanceToSegment(end, segment) > next.outer / 2 / mm + 1) continue;
      const cross = Math.abs((x1 - x0) * (segment.y1 - segment.y0) - (y1 - y0) * (segment.x1 - segment.x0)) / (length * far);
      // Two pipes side by side do not meet.
      if (cross < 0.1 && Math.min(distance(end, { x: segment.x0, y: segment.y0 }), distance(end, { x: segment.x1, y: segment.y1 })) > 1) continue;
      links[id].add(other);
      links[other].add(id);
    }
  });
  return links;
}

/** For each run the nearest of some, along the pipes, itself first: the lengths of the runs between them count. -1: none. */
function nearestAlongPipes(some: readonly number[], chains: readonly Chain[], links: ReadonlyArray<ReadonlySet<number>>): Int32Array {
  const nearest = new Int32Array(chains.length).fill(-1);
  // A heap of the runs to reach, the closest first: how far, from which run, the run.
  const heap: Array<readonly [number, number, number]> = [];
  const before = (left: number, right: number) => heap[left][0] - heap[right][0] || heap[left][1] - heap[right][1];
  const swap = (left: number, right: number) => { [heap[left], heap[right]] = [heap[right], heap[left]]; };
  const reach = (length: number, from: number, id: number) => {
    if (nearest[id] >= 0) return;
    let at = heap.push([length, from, id]) - 1;
    for (let up = (at - 1) >> 1; at > 0 && before(at, up) < 0; up = (at - 1) >> 1) { swap(at, up); at = up; }
  };
  for (const id of some) nearest[id] = id;
  for (const id of some) for (const next of links[id]) reach(0, id, next);
  while (heap.length) {
    const [length, from, id] = heap[0], last = heap.pop()!;
    if (heap.length) heap[0] = last;
    for (let at = 0, down = 1; down < heap.length; at = down, down = 2 * at + 1) {
      if (down + 1 < heap.length && before(down + 1, down) < 0) down += 1;
      if (before(at, down) <= 0) break;
      swap(at, down);
    }
    if (nearest[id] >= 0) continue;
    nearest[id] = from;
    for (const next of links[id]) reach(length + chains[id].length, from, next);
  }
  return nearest;
}

/** The passages held for review, as far as the fittings of the two pipes facing each other leave them, each with the longest of the two. */
function heldPassages(chains: readonly Chain[], tubes: readonly Tube[]): Segment[][] {
  const held: Segment[][] = chains.map(() => []), index = new SegmentIndex(chains.map(({ segment }) => segment), 1);
  for (const { bridge, pen, outer, segment } of tubes) {
    if (bridge !== "held") continue;
    const { x0, y0, x1, y1 } = segment, length = segmentLength(segment), ux = (x1 - x0) / length, uy = (y1 - y0) / length;
    const [before, after] = [{ x: x0, y: y0 }, { x: x1, y: y1 }]
      .map((end) => index.near(end, TOUCH_PT).filter((id) => chains[id].tube.pen === pen && chains[id].tube.outer === outer && distanceToSegment(end, chains[id].segment) <= TOUCH_PT));
    const along = (id: number) => { const own = chains[id].segment; return [(own.x0 - x0) * ux + (own.y0 - y0) * uy, (own.x1 - x0) * ux + (own.y1 - y0) * uy]; };
    const from = Math.max(0, ...before.flatMap(along)), to = Math.min(length, ...after.flatMap(along)), beside = [...before, ...after];
    if (!beside.length || to - from <= TOUCH_PT) continue;
    held[beside.reduce((longest, id) => (chains[id].length > chains[longest].length ? id : longest))].push({ x0: x0 + ux * from, y0: y0 + uy * from, x1: x0 + ux * to, y1: y0 + uy * to });
  }
  return held;
}

/** What the labels ending in a run print of it, among what its pen draws at that size. */
function printedIdentities(tube: Tube, landings: readonly TubeLanding[]): TubeIdentity[] {
  return landings.flatMap(({ label: { block } }) => {
    const { dn, notation, material } = block.label, fluid = fluidOf(block);
    return [tube as TubeIdentity, ...tube.others].filter((one) => one.dn === dn && one.notation === notation && one.material === material && (fluid === null || one.fluid === fluid)).slice(0, 1);
  });
}

export type TubeRuns = {
  runs: NetworkRun[];
  /** What a label points at in an ink that writes none, for review where nothing else is read (`straysBeside`). */
  strays: NetworkRun[];
  labels: Set<LabelBlock>;
  /** The pen of each run. */
  pens: number[];
  penOfStyle: readonly number[];
  /** The inks each pen draws the edges of its tubes with. */
  edgeStyles: ReadonlyArray<readonly number[]>;
};

export function tubeRuns({ tubes, landings, strayPens, strays, shared, rings, strokes: { penOfStyle, edgeStyles } }: TubeReading, denominator: number): TubeRuns {
  const mm = MM_PER_POINT * denominator;
  const chains = joinFittings(chainTubes(tubes.filter(({ bridge }) => bridge !== "held")), rings, mm), held = heldPassages(chains, tubes), own = landingsOf(chains, landings, mm), links = connections(chains, mm);
  const labels = new Set(own.flat().map(({ label }) => label.block));
  const printed = chains.map(({ tube }, id) => printedIdentities(tube, own[id]));
  /** The one network the labels of a run name; null without any, or when they disagree. */
  const networkOn = (id: number) => { const names = new Set(printed[id].map(({ network }) => network)); return names.size === 1 ? [...names][0] : null; };
  const searched = new Map<string, Int32Array>();
  /** What a test finds on the nearest run along the pipes, itself included; the runs are searched once by test. */
  const alongPipes = <T,>(id: number, test: string, find: (other: number) => T | null): T | null => {
    let nearest = searched.get(test);
    if (!nearest) searched.set(test, nearest = nearestAlongPipes(chains.flatMap((_, other) => (find(other) === null ? [] : [other])), chains, links));
    return nearest[id] < 0 ? null : find(nearest[id]);
  };
  const read = chains.flatMap(({ tube, segment, length, bridges }, id): Array<{ run: NetworkRun; pen: number }> => {
    const { pen, outer } = tube, sharing = shared.get(pen) ?? [];
    // A pipe is its own labels' network, whatever its colour draws elsewhere. In a colour several networks share, else that
    // of the pipes it meets, else the only one printed at its size; none: a question.
    const network = !sharing.length ? networkOn(id) ?? tube.network : printed[id].length ? networkOn(id)
      : alongPipes(id, "network", networkOn) ?? (tube.votes >= 2 && tube.others.every((one) => one.network === tube.network) ? tube.network : null);
    const identities = [tube as TubeIdentity, ...tube.others].filter((one) => one.network === network);
    const same = printed[id].find((one) => one.network === network)
      ?? (identities.length > 1 ? alongPipes(id, `${outer} ${network}`, (other) => chains[other].tube.outer === outer ? printed[other].find((one) => one.network === network) ?? null : null) : null)
      ?? { ...(identities[0] ?? tube), ...(identities.some(({ material }) => material !== identities[0].material) && { material: null }) };
    // A fluid the estimate has no network for waits for the document or a member to give it one, as its labels do.
    if (network === null && !sharing.length) return [];
    const near = own[id][0] ?? alongPipes(id, `${outer}`, (other) => chains[other].tube.outer === outer ? own[other][0] ?? null : null);
    // No label prints this size on these pipes: they keep the sub-network of the labels they carry. Without any, in an ink
    // that draws the ground as well, they wait for review.
    const block = (near ?? alongPipes(id, "label", (other) => own[other][0] ?? null))?.label.block ?? null;
    const run: NetworkRun = { network, candidates: network === null ? [...sharing] : [], segment, length_pt: length, width_pt: outer / mm,
      dn: same.dn, notation: same.notation, material: same.material, insulated: near ? near.label.block.label.insulated : false,
      label: near ? near.label.block.text : subNetworkOfLabel(block?.text, network), attached: own[id].length ? "label" : "propagated",
      ...(bridges.length && { bridges }), ...(strayPens.has(pen) && block === null && { reviewExtent: true }) };
    return [run, ...held[id].map((over): NetworkRun => ({ ...run, bridges: undefined, reviewExtent: true, segment: over, length_pt: segmentLength(over) }))].map((one) => ({ run: one, pen }));
  });
  return { runs: read.map(({ run }) => run), labels, pens: read.map(({ pen }) => pen), penOfStyle, edgeStyles,
    strays: strays.map(({ label: { text, label }, network, outer, segment }) => ({ network, candidates: [], segment, length_pt: segmentLength(segment), width_pt: outer / mm,
      dn: label.dn, notation: label.notation, material: label.material, insulated: label.insulated, label: text, attached: "label", reviewExtent: true })) };
}

/**
 * The runs of a page that draws its pipes at their true width: its own labels prove it at this scale, or, on a page that
 * hardly labels a size, the axis it draws in each pipe. Null for another page.
 */
export function measureTubes(input: Parameters<typeof readTubes>[0]) {
  const reading = readTubes(input);
  if (!reading) return null;
  const silent = reading.axisDrawn && reading.labels.filter(pointsAtPair).length < PRINTED_LABELS_MIN;
  return silent || proveScale(reading.labels, input.denominator, reading.strokes) ? tubeRuns(reading, input.denominator) : null;
}

const COVER_STEP_PT = 3;
const COVER_ANGLE = 0.2;
/** Smaller, what a pen draws beside its tubes is a piece of fitting or of symbol. */
const BESIDE_MIN_MM = 500;
/** As far apart as those of a tube, within this share: the two edges of a short piece are the end of a branch at its manhole. */
const STUB_WIDTH = 0.05;
/** Half an insulation, and the fittings around a tube. */
const COVER_MARGIN_MM = 60;

/** Whether strokes of the networks of a run may be another drawing of a tube: its axis, its colour fill, its insulation. */
const sharesNetwork = (run: NetworkRun, tube: NetworkRun) => {
  const own = run.network ? [run.network] : run.candidates, other = tube.network ? [tube.network] : tube.candidates;
  return own.some((network) => other.some((code) => familyOf(code) === familyOf(network)));
};

/** Two strokes this near touch on paper by the width of their ink. */
const INK_TOUCH_PT = 1;

/** The size of each group of touching segments: its longest side. */
function extents(segments: readonly Segment[], together: (left: number, right: number) => boolean) {
  const index = new SegmentIndex(segments, 1), group = segments.map((_, id) => id);
  const root = (id: number): number => (group[id] === id ? id : (group[id] = root(group[id])));
  segments.forEach(({ x0, y0, x1, y1 }, id) => {
    for (const end of [{ x: x0, y: y0 }, { x: x1, y: y1 }]) for (const other of index.near(end, INK_TOUCH_PT)) {
      if (other !== id && together(id, other) && distanceToSegment(end, segments[other]) <= INK_TOUCH_PT) group[root(id)] = root(other);
    }
  });
  const boxes = new Map<number, [number, number, number, number]>();
  segments.forEach(({ x0, y0, x1, y1 }, id) => {
    const known = boxes.get(root(id)) ?? [Infinity, Infinity, -Infinity, -Infinity];
    boxes.set(root(id), [Math.min(known[0], x0, x1), Math.min(known[1], y0, y1), Math.max(known[2], x0, x1), Math.max(known[3], y0, y1)]);
  });
  return segments.map((_, id) => { const [x0, y0, x1, y1] = boxes.get(root(id))!; return Math.max(x1 - x0, y1 - y0); });
}

/** As far apart as the two edges of a pipe, in millimetres. */
const EDGES_MM = { min: 10, max: 330 } as const;

/** Whether each run without a size faces another of its pen along most of both, as the two edges of a pipe do. */
function facesTwin(runs: ReadonlyArray<{ run: NetworkRun; pen: number }>, mm: number): boolean[] {
  const index = new SegmentIndex(runs.map(({ run }) => run.segment), 1);
  return runs.map(({ run, pen }, id) => {
    const { x0, y0, x1, y1 } = run.segment, length = segmentLength(run.segment), ux = (x1 - x0) / length, uy = (y1 - y0) / length;
    if (run.dn !== null || length * mm < EDGES_MM.min) return false;
    return index.near({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, EDGES_MM.max / mm).some((other) => {
      const { run: { segment: far }, pen: ink } = runs[other], size = segmentLength(far);
      if (other === id || ink !== pen || Math.abs((far.x1 - far.x0) * uy - (far.y1 - far.y0) * ux) > 0.02 * size) return false;
      const along = [far.x0, far.x1].map((x, end) => (x - x0) * ux + ((end ? far.y1 : far.y0) - y0) * uy);
      const gap = Math.abs((far.y0 - y0) * ux - (far.x0 - x0) * uy) * mm;
      return gap >= EDGES_MM.min && gap <= EDGES_MM.max && Math.min(length, Math.max(...along)) - Math.max(0, Math.min(...along)) >= 0.8 * Math.max(length, size);
    });
  });
}

/** The stretches of a run where nothing stands, step by step along it, that are longer than a piece of fitting: for review. */
function bareStretches(run: NetworkRun, mm: number, isCovered: (at: Point) => boolean): NetworkRun[] {
  const { x0, y0, x1, y1 } = run.segment, steps = Math.max(1, Math.round(segmentLength(run.segment) / COVER_STEP_PT)), bare: Array<[number, number]> = [];
  const point = (step: number) => ({ x: x0 + ((x1 - x0) * step) / steps, y: y0 + ((y1 - y0) * step) / steps });
  for (let step = 0; step < steps; step += 1) {
    if (isCovered(point(step + 0.5))) continue;
    if (bare.at(-1)?.[1] === step) bare.at(-1)![1] = step + 1;
    else bare.push([step, step + 1]);
  }
  return bare.map(([from, to]) => [point(from), point(to)]).filter(([from, to]) => distance(from, to) * mm >= BESIDE_MIN_MM).map(([from, to]) => (
    { ...run, bridges: undefined, reviewExtent: true as const, segment: { x0: from.x, y0: from.y, x1: to.x, y1: to.y }, length_pt: distance(from, to) }));
}

/** What labels point at in an ink that writes none, where no run of the page lies already, nor another of them. */
export function straysBeside(strays: readonly NetworkRun[], runs: readonly NetworkRun[], denominator: number): NetworkRun[] {
  if (!strays.length) return [];
  const known = [...runs], all = [...runs, ...strays], index = new SegmentIndex(all.map(({ segment }) => segment), 1), widest = all.reduce((most, { width_pt }) => Math.max(most, width_pt), 0);
  return strays.flatMap((stray) => {
    const { x0, y0, x1, y1 } = stray.segment;
    const left = bareStretches(stray, MM_PER_POINT * denominator, (at) => index.near(at, widest).some((id) => {
      if (id >= known.length) return false;
      const { segment, width_pt } = known[id], cross = (x1 - x0) * (segment.y1 - segment.y0) - (y1 - y0) * (segment.x1 - segment.x0);
      return Math.abs(cross) <= COVER_ANGLE * stray.length_pt * segmentLength(segment) && distanceToSegment(at, segment) <= (width_pt + stray.width_pt) / 2;
    }));
    known.push(stray);
    return left;
  });
}

/**
 * The runs read from single strokes that no tube accounts for. Where a network's pipes are drawn at their true width, a
 * stroke of it alone is most often a fitting, an equipment or the edge of something else, even where a label ends on it:
 * kept for review, as are two edges facing each other without a size. A network without tubes is drawn in single lines,
 * and an air duct prints its section: measured as read, as is a pipe whose own two edges prove its size (`pipe`).
 */
export function runsBesideTubes(strokes: ReadonlyArray<{ run: NetworkRun; styles: readonly number[]; pipe?: boolean }>,
  { runs: tubes, pens, penOfStyle }: Pick<TubeRuns, "runs" | "pens" | "penOfStyle">, denominator: number): { runs: NetworkRun[]; dropped: number } {
  const mm = MM_PER_POINT * denominator;
  const index = new SegmentIndex(tubes.map(({ segment }) => segment), 1);
  const widest = tubes.reduce((most, { width_pt }) => Math.max(most, width_pt), 0) / 2 + COVER_MARGIN_MM / mm;
  const drawing = new Set(pens), families = new Set(tubes.flatMap(({ network }) => (network ? [familyOf(network)] : [])));
  /**
   * What the tubes leave of a run: all of it, or, along a tube, the stretches it does not account for that are longer than a
   * piece of fitting, for review: past its end, or beside it when the two edges of the run do not both lie on it.
   */
  const leftOf = (run: NetworkRun, own: ReadonlySet<number>): NetworkRun[] => {
    const { x0, y0, x1, y1 } = run.segment, length = segmentLength(run.segment);
    let along = 0, steps = 0;
    const bare = bareStretches(run, mm, (at) => {
      const beside = index.near(at, widest).filter((id) => {
        const { segment, width_pt } = tubes[id], other = segmentLength(segment);
        const cross = ((x1 - x0) * (segment.y1 - segment.y0) - (y1 - y0) * (segment.x1 - segment.x0)) / (length * other || 1);
        // A stroke whose own label prints another size than the tube beside it is that of another pipe.
        if (distanceToSegment(at, segment) > width_pt / 2 + (run.attached === "label" && run.dn !== null && run.dn !== tubes[id].dn ? 0.5 : COVER_MARGIN_MM / mm)) return false;
        return (Math.abs(cross) <= COVER_ANGLE || length <= 2 * width_pt + (2 * COVER_MARGIN_MM) / mm) && (own.has(pens[id]) || sharesNetwork(run, tubes[id]));
      });
      steps += 1;
      if (beside.length) along += 1;
      return beside.some((id) => distanceToSegment(at, tubes[id].segment) <= Math.abs(tubes[id].width_pt - run.width_pt) / 2 + COVER_MARGIN_MM / mm);
    });
    return along < 0.5 * steps ? [run] : bare;
  };
  const left = strokes.flatMap(({ run, styles, pipe }) => {
    const own = new Set(styles.map((style) => penOfStyle[style]));
    const wide = [...own].some((pen) => drawing.has(pen)) || (run.network !== null && families.has(familyOf(run.network)));
    return leftOf(run, own).map((one) => ({ run: one, pen: penOfStyle[styles[0]], wide, pipe }));
  });
  const twins = facesTwin(left, mm);
  const alone = left.filter(({ run, wide, pipe }, id) => !pipe && (wide || twins[id]) && !(run.dn !== null && isRectangularNotation(run.notation)));
  const sizes = extents(alone.map(({ run }) => run.segment), (one, other) => alone[one].pen === alone[other].pen);
  const extent = new Map(alone.map(({ run }, id) => [run, sizes[id]]));
  const drawn = new Map<number, Set<number>>();
  tubes.forEach(({ width_pt }, id) => drawn.set(pens[id], (drawn.get(pens[id]) ?? new Set()).add(width_pt)));
  const isStub = (run: NetworkRun, pen: number) => [...drawn.get(pen) ?? []].some((width) => Math.abs(run.width_pt - width) <= STUB_WIDTH * width);
  let dropped = 0;
  const runs = left.flatMap(({ run, pen }): NetworkRun[] => {
    const size = extent.get(run);
    if (size === undefined) return [run];
    if (size * mm < BESIDE_MIN_MM && !isStub(run, pen)) {
      dropped += 1;
      return [];
    }
    if (run.reviewExtent) return [run];
    if (run.attached === "label") return [{ ...run, reviewExtent: true as const }];
    return [{ ...run, reviewExtent: true as const, dn: null, notation: null, material: null, insulated: false, label: null, attached: null }];
  });
  return { runs, dropped };
}
