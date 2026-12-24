import type { MaterialCode, NetworkCode } from "@/lib/takeoff/trade-keys";
import { distanceToSegment, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import { networksJoin, PARENT_NETWORK } from "@/lib/takeoff/vectors/legend";
import type { NetworkRun } from "@/lib/takeoff/vectors/measure";
import { passesProfile, recordFirstBores, type BoreHints } from "@/lib/takeoff/vectors/pipe-profile";
import type { Run } from "@/lib/takeoff/vectors/run-bundling";
import { foldSubNetwork, subNetworkOfLabel, type SizeNotation } from "@/lib/takeoff/vectors/vocabulary";

// How a labelled size reaches the runs joined to its run (measure.ts, rules 21 and 22). A size follows its pipe: from
// its labels' stations on the labelled run (every label of the run printing the size it keeps) it goes to the joined
// runs nearest along the drawing. A run's distance is the drawn length from the nearest label to where the size enters
// it: from that label's station to the join it leaves the labelled run by, then across each run from the join it
// entered by to the join it leaves by, never a run's length beyond. An elbow
// does not change a pipe's diameter, so a bend never pushes a label's size away: where two labels compete for a run,
// the plan does not print where the reducer is, and the drawn length from each label is the only neutral measure.
// Where three pipe directions or more meet (a tee, a wye, a cross: a run passing through the join leaves it two ways,
// one ending there one way; a stub no longer than twice the join reach past the join whose end is free, a leg
// overshooting its corner or a fitting's or a curve's short piece, has no direction of its own, and directions within
// DIRECTION_MERGE_DEG are one), a size never turns off its pipe by more than TEE_TURN_MAX_DEG in a first pass: it goes
// straight on, so a branch is reached by its own label, or by the straight run beyond it, before the main's size. A
// second pass lets the sizes turn at tees: a branch no size reached straight takes the size of the pipe it leaves,
// « inherited » when the reading prints more than one diameter for its network, its parent and members (a supply with
// its return; EU with EV only where their parent is drawn; a conflict place counts as two), else « propagated »: with a
// single diameter, a branch has no other to take. What the first pass gave is never changed by the second.
// Everything the joins already obeyed holds at each step: never across networks (networksJoin, the carried network's
// too), never across a visible change of bore (passesProfile, and the bores a size met on a profiled axis: a size
// entering it records its first bore when it settles there, the nearest label first; sizes settling in two unlike bores
// of it at the same drawn length, from one join or from labels as near, name neither), each carried network its own
// way (a run its label holds for one network passes the others on), a conflict run and a run left for review at a
// diameter crossing pass sizes on without taking one. A run's size: of the first pass before the second, the nearest;
// of sizes as near, the one of its own network, then the labelled run whose first station on the sheet comes first
// (left to right, then top to bottom), never the stroke order. A seed without a station (a caller outside measure.ts)
// holds its whole run: its size leaves it by any join at no length.

/**
 * At a tee, a size goes on along its pipe when the next run turns by at most this (degrees), first pass. Measured on the
 * development plans (TI-788): the branches found and their DN do not move between 20° and 60°.
 */
export const TEE_TURN_MAX_DEG = 30;
/** Two directions leaving a join within this angle (degrees) are one pipe direction. */
const DIRECTION_MERGE_DEG = 10;
/** Two drawn lengths closer than this (points) are equal: the run's own network, then the first label, decide. */
const LENGTH_EPSILON = 1e-6;

export type MappedBand = { component: number; groups: readonly number[] };
export type CarriedSize = { network: NetworkCode | null; dn: number; notation: SizeNotation | null; material: MaterialCode | null; insulated: boolean;
  label: string; sizeKey: string; mappedBand?: MappedBand };
/**
 * A labelled run and the size its labels carry, from their stations on the run (their positions along the axis): every
 * label of the run that prints that size is an origin. Without stations, the size holds the whole run.
 */
export type SizeSeed = { id: number; carried: CarriedSize; stations?: readonly Point[] };

type Direction = { x: number; y: number };
type Junction = { point: Point; turn: number; directions: number };
/**
 * A size on a run: `along`, the drawn length from its nearest label to where it entered the run; `stations`, where it
 * stands on the run (its labels' stations on a labelled run, else the join it came in by; none: it holds the whole run);
 * `order`, the seed's rank by the geometry of its first station on the sheet (left to right, then top to bottom), never
 * by stroke order.
 */
type State = { id: number; carried: CarriedSize; along: number; order: number; pass: 1 | 2; stations?: readonly Point[] };

const foldedSubNetwork = (label: string | null | undefined, network: NetworkCode | null) => {
  const subNetwork = subNetworkOfLabel(label, network);
  return subNetwork === null ? null : foldSubNetwork(subNetwork);
};

const ends = (segment: Segment): [Point, Point] => [{ x: segment.x0, y: segment.y0 }, { x: segment.x1, y: segment.y1 }];
const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
function unit(from: Point, to: Point): Direction | null {
  const length = gap(from, to);
  return length > 1e-9 ? { x: (to.x - from.x) / length, y: (to.y - from.y) / length } : null;
}

/**
 * The directions a run leaves a join point in: one from an end it has there, two from its middle. A stub no longer than
 * twice the join reach past the point whose end is free (a leg overshooting its corner, a short piece's own length) has
 * no direction of its own: the run leaves the point one way, to its far end. A stub whose end another pipe continues (at
 * an elbow, a kink, a label cut, a reducer) is the pipe going on: it keeps its direction.
 */
function directionsAt(segment: Segment, point: Point, reach: number, continued: (end: Point) => boolean = () => false): Direction[] {
  const [p, q] = ends(segment);
  const toP = gap(point, p), toQ = gap(point, q);
  const near = toP <= toQ ? p : q;
  if (Math.min(toP, toQ) <= reach || (Math.min(toP, toQ) <= 2 * reach && !continued(near))) {
    const far = toP <= toQ ? q : p;
    const direction = unit(point, far);
    return direction ? [direction] : [];
  }
  return [unit(point, p), unit(point, q)].filter((direction): direction is Direction => direction !== null);
}

/** Degrees the pipe turns from one run onto the other at their join (0: straight on), the least of their directions. */
function turnBetween(arriving: readonly Direction[], leaving: readonly Direction[]) {
  let turn = Infinity;
  for (const a of arriving) for (const b of leaving) {
    const cosine = Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y));
    turn = Math.min(turn, 180 - (Math.acos(cosine) * 180) / Math.PI);
  }
  return Number.isFinite(turn) ? turn : 0;
}

/** Binary heap of states, nearest first, then the first labelled, then the first pushed. */
class StateHeap {
  private readonly items: Array<{ state: State; sequence: number }> = [];
  private sequence = 0;
  get size() { return this.items.length; }
  private before(left: number, right: number) {
    const a = this.items[left], b = this.items[right];
    if (Math.abs(a.state.along - b.state.along) > LENGTH_EPSILON) return a.state.along < b.state.along;
    return a.state.order !== b.state.order ? a.state.order < b.state.order : a.sequence < b.sequence;
  }
  private swap(left: number, right: number) {
    [this.items[left], this.items[right]] = [this.items[right], this.items[left]];
  }
  push(state: State) {
    this.items.push({ state, sequence: this.sequence++ });
    let index = this.items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!this.before(index, parent)) break;
      this.swap(index, parent);
      index = parent;
    }
  }
  peek(): State | undefined {
    return this.items[0]?.state;
  }
  pop(): State | undefined {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0 && last) {
      this.items[0] = last;
      let index = 0;
      for (;;) {
        const left = 2 * index + 1, right = left + 1;
        let best = index;
        if (left < this.items.length && this.before(left, best)) best = left;
        if (right < this.items.length && this.before(right, best)) best = right;
        if (best === index) break;
        this.swap(index, best);
        index = best;
      }
    }
    return top?.state;
  }
}

/**
 * Spreads the labelled sizes over the joined runs (see the header) and writes each reached run's size into `result`
 * (« propagated » or « inherited »). Returns the runs given a size through a mapped band, with that band.
 */
export function spreadSizes(input: {
  result: NetworkRun[];
  runs: readonly Run[];
  neighbours: readonly number[][];
  seeds: readonly SizeSeed[];
  /** Distance between two joined runs' axes (measure-tolerances.ts JOIN_PT). */
  join: number;
}): Map<number, MappedBand> {
  const { result, runs, neighbours, seeds, join } = input;
  const stateKey = (id: number, network: NetworkCode | null) => `${id}|${network ?? ""}`;
  const labelled = new Set(seeds.map(({ id, carried }) => stateKey(id, carried.network)));
  const permitsSize = (run: Run, sizeKey: string) => {
    const widths = run.labelledWidths?.get(sizeKey);
    return !widths || [...widths].some(width => passesProfile(width, run.profileWidth));
  };
  const reach = (...ids: number[]) => join + Math.max(...ids.map(id => result[id].width_pt)) / 2;

  const junctions = new Map<string, Junction>();
  const junctionOf = (from: number, to: number): Junction => {
    const key = `${from}>${to}`;
    const known = junctions.get(key);
    if (known) return known;
    const a = result[from].segment, b = result[to].segment, tolerance = reach(from, to);
    // The join point: two ends together, else an end of one on the other's middle; the nearest.
    let point: Point | null = null, best = Infinity;
    for (const p of ends(a)) for (const q of ends(b)) {
      const distance = gap(p, q);
      if (distance <= tolerance && distance < best) [best, point] = [distance, { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }];
    }
    if (!point) {
      for (const [end, other] of [...ends(a).map(p => [p, b] as const), ...ends(b).map(q => [q, a] as const)]) {
        const distance = distanceToSegment(end, other);
        if (distance <= tolerance && distance < best) [best, point] = [distance, end];
      }
    }
    if (!point) {
      // Two pieces of one pipe across a gap of its line (size-gaps.ts): they meet in the middle of it.
      const [p, q] = ends(a).flatMap((p) => ends(b).map((q) => [p, q] as const)).reduce((near, pair) => (gap(...pair) < gap(...near) ? pair : near));
      const unjoined = { point: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, turn: 0, directions: 2 };
      junctions.set(key, unjoined);
      return unjoined;
    }
    // The pipe directions at that point: the two runs', and those of the other runs of a network either may join that
    // reach beyond it (a fitting's or a curve's short pieces have no direction of their own); one from an end, two from
    // a middle, the directions within DIRECTION_MERGE_DEG of each other one (a pipe drawn twice, cut at a label).
    const around = new Set([from, to, ...neighbours[from], ...neighbours[to]]);
    // Another pipe of the network, longer than a short piece, continues a run past its end there.
    const continuedFrom = (id: number) => (end: Point) => neighbours[id].some((other) => other !== id
      && networksJoin(result[other].network, result[id].network) && result[other].length_pt > 2 * reach(other, id)
      && distanceToSegment(end, result[other].segment) <= reach(other, id));
    const leaving: Direction[] = [];
    for (const id of around) {
      const tolerance = reach(id, from, to);
      if (id !== from && id !== to && (result[id].length_pt <= 2 * tolerance
        || (!networksJoin(result[id].network, result[from].network) && !networksJoin(result[id].network, result[to].network)))) continue;
      if (distanceToSegment(point, result[id].segment) > tolerance) continue;
      for (const direction of directionsAt(result[id].segment, point, tolerance, continuedFrom(id))) {
        if (!leaving.some(other => turnBetween([{ x: -other.x, y: -other.y }], [direction]) <= DIRECTION_MERGE_DEG)) leaving.push(direction);
      }
    }
    const directions = leaving.length;
    const turn = turnBetween(directionsAt(a, point, tolerance, continuedFrom(from)), directionsAt(b, point, tolerance, continuedFrom(to)));
    const junction = { point, turn, directions };
    junctions.set(key, junction);
    return junction;
  };

  // The diameters printed, in this reading (the page, or one view at its own scale), on each network: a branch inherits
  // only where those its size could have come from are not all one. A conflict place prints two, so it counts as more
  // than one. A network's own count takes its parent's and its members' (legend.ts PARENT_NETWORK: a size passes between
  // them); a member takes another member's (supplyAndReturn below), or, for separate pipes, only when a run of their
  // parent is drawn here, through which their sizes meet.
  const sizesOf = new Map<NetworkCode | null, Set<string>>();
  const seen = (network: NetworkCode | null, size: string) => {
    const sizes = sizesOf.get(network) ?? new Set<string>();
    sizes.add(size);
    sizesOf.set(network, sizes);
  };
  for (const { carried } of seeds) seen(carried.network, JSON.stringify([carried.dn, carried.notation]));
  result.forEach((run, id) => {
    if (run.attached === "conflict") seen(run.network, `conflict ${id}`);
  });
  const drawn = new Set(result.map((run) => run.network));
  const membersOf = (parent: NetworkCode) => (Object.keys(PARENT_NETWORK) as NetworkCode[]).filter((member) => PARENT_NETWORK[member] === parent);
  // A supply and its return (codes « -S » and « -R ») carry one flow, often labelled on one of them only: their sizes
  // count together. Other members (EU and EV) are separate pipes, whose sizes meet only through a run of their parent.
  const supplyAndReturn = (parent: NetworkCode) => membersOf(parent).every((member) => /-[SR]$/.test(member));
  const severalSizes = (network: NetworkCode | null) => {
    const related: Array<NetworkCode | null> = [network];
    const parent = network === null ? undefined : PARENT_NETWORK[network];
    if (parent) related.push(parent, ...(drawn.has(parent) || supplyAndReturn(parent) ? membersOf(parent) : []));
    else if (network !== null) related.push(...membersOf(network));
    return new Set(related.flatMap((entry) => [...(sizesOf.get(entry) ?? [])])).size > 1;
  };

  const settled = new Map<string, State>();
  const flood = (pass: 1 | 2, starts: readonly State[]) => {
    const heap = new StateHeap();
    const best = new Map<string, { along: number; order: number }>();
    const expanded = new Set<string>();
    for (const state of starts) heap.push(state);
    while (heap.size > 0) {
      // One step: every state at the same drawn length from its label.
      const step = [heap.pop()!];
      while (heap.size > 0 && heap.peek()!.along <= step[0].along + LENGTH_EPSILON) step.push(heap.pop()!);
      // A size entering a profiled axis from an unprofiled join establishes its first bore there, when it settles: the
      // nearest label first. Sizes entering two unlike bores of it at the same step (from one join, or from labels as
      // near) name neither. A size the recorded bore refuses leaves the run open to another size of its network.
      const fresh = (state: State) => {
        const key = stateKey(state.id, state.carried.network);
        return !expanded.has(key) && !labelled.has(key) && !settled.has(key);
      };
      recordFirstBores(step.filter((state) => fresh(state) && runs[state.id].labelledWidths && typeof runs[state.id].profileWidth === "number")
        .map((state) => ({ hints: runs[state.id].labelledWidths as BoreHints, size: state.carried.sizeKey, width: runs[state.id].profileWidth as number })));
      for (const state of step) {
        const key = stateKey(state.id, state.carried.network);
        if (expanded.has(key)) continue;
        if (fresh(state) && !permitsSize(runs[state.id], state.carried.sizeKey)) continue;
        // Each run is entered once per network carried: a run settled before (a start of the second pass) only goes on.
        if (!labelled.has(key)) {
          const known = settled.get(key);
          if (known && known !== state) continue;
          if (!known) settled.set(key, state);
        }
        expanded.add(key);
        // A run that holds its own label without DN (measure.ts) passes on its sub-network, not the one of the label the
        // size came from: the size and the sub-network each follow their nearest label.
        const own = result[state.id].label;
        const carried = own && own !== state.carried.label
          && foldedSubNetwork(own, result[state.id].network) !== foldedSubNetwork(state.carried.label, state.carried.network)
          ? { ...state.carried, label: own } : state.carried;
        for (const next of neighbours[state.id]) {
          const nextKey = stateKey(next, carried.network);
          if (labelled.has(nextKey) || settled.has(nextKey)) continue;
          if (!networksJoin(result[state.id].network, result[next].network) || !networksJoin(carried.network, result[next].network)) continue;
          if (!passesProfile(runs[state.id].profileWidth, runs[next].profileWidth)) continue;
          // A tee may also touch both faces. An indirect path does not carry an explicitly sized bore into a
          // different section of that same axis.
          if (!permitsSize(runs[next], carried.sizeKey)) continue;
          const { turn, directions, point } = junctionOf(state.id, next);
          if (pass === 1 && directions >= 3 && turn > TEE_TURN_MAX_DEG) continue;
          // The drawn length from where the size stands on this run (the nearest of its labels' stations, or the join it
          // came in by) to the join it leaves by; it enters the next run there. A seed without a station holds its run.
          const along = state.along + (state.stations?.length ? Math.min(...state.stations.map((station) => gap(station, point))) : 0);
          // The nearest offer of each size: one a recorded bore refuses leaves the run open to the others.
          const bestKey = `${nextKey}|${carried.sizeKey}`;
          const known = best.get(bestKey);
          if (known && (known.along < along - LENGTH_EPSILON || (Math.abs(known.along - along) <= LENGTH_EPSILON && known.order <= state.order))) continue;
          best.set(bestKey, { along, order: state.order });
          heap.push({ id: next, carried, along, order: state.order, pass, stations: [point] });
        }
      }
    }
  };
  // Of sizes as near, the first by the geometry of their labels' stations: the same reading whatever the stroke order.
  const first = (points: readonly Point[]) => points.reduce((best, point) => (point.x < best.x || (point.x === best.x && point.y < best.y) ? point : best));
  const ranked = seeds.map((seed) => ({ seed, at: seed.stations?.length ? first(seed.stations) : ends(result[seed.id].segment)[0] }))
    .sort((left, right) => left.at.x - right.at.x || left.at.y - right.at.y || left.seed.carried.sizeKey.localeCompare(right.seed.carried.sizeKey))
    .map(({ seed }) => seed);
  const starts = () => ranked.map(({ id, carried, stations }, order): State => ({ id, carried, along: 0, order, pass: 1, stations }));
  flood(1, starts());
  flood(2, [...starts(), ...settled.values()]);

  // Each run's size: the first pass before the second, the nearest, its own network on a tie, then the first label.
  const choice = new Map<number, State>();
  for (const state of settled.values()) {
    const known = choice.get(state.id);
    const own = (candidate: State) => candidate.carried.network === result[candidate.id].network;
    const better = !known || state.pass < known.pass || (state.pass === known.pass && (state.along < known.along - LENGTH_EPSILON
      || (Math.abs(state.along - known.along) <= LENGTH_EPSILON && (own(state) !== own(known) ? own(state) : state.order < known.order))));
    if (better) choice.set(state.id, state);
  }
  const mappedBands = new Map<number, MappedBand>();
  for (const [id, { carried, pass }] of choice) {
    const run = result[id];
    if (run.attached !== null || run.reviewDiameterCrossing) continue;
    run.dn = carried.dn;
    run.notation = carried.notation;
    run.material = carried.material;
    run.insulated = carried.insulated;
    // A run that holds its own label (without DN: measure.ts) keeps it, and the sub-network it names.
    run.label ??= carried.label;
    run.attached = pass === 2 && severalSizes(run.network ?? carried.network) ? "inherited" : "propagated";
    if (carried.mappedBand) mappedBands.set(id, carried.mappedBand);
  }
  return mappedBands;
}
