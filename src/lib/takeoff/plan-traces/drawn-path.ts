import { DRAWN_RUN_RULES, walkIncomplete, type DrawnRun, type DrawnStrokeHit } from "@/lib/takeoff/plan-traces/drawn-run";
import { joinPolylines, placeOnPolyline, slicePolyline } from "@/lib/takeoff/plan-traces/drawn-polyline";
import {
  DRAWN_SELECTION_REFUSALS, DRAWN_SELECTION_RULES, fitPolyline, runKey, type SelectionContext,
} from "@/lib/takeoff/plan-traces/drawn-selection-rules";
import type { DrawnSnap, DrawnSnapOnRun } from "@/lib/takeoff/plan-traces/drawn-snap";
import type { DrawnStrokeStyle } from "@/lib/takeoff/plan-traces/drawn-strokes";
import type { PlanPagePoint } from "@/lib/takeoff/plan-traces/geometry";

/**
 * Two clicks on the drawing, and the way along the drawn network between them: what the estimator measures when a pipe
 * runs on past a tee or round several turns, where one click takes only the stretch between two junctions.
 *
 * - Each point is snapped (drawn-snap.ts) on strokes of one style: the first style under the first point that is also
 *   under the last one and under every point of passage. A network is the strokes of one pen on one layer, as a run is.
 * - The network is the runs of drawn-run.ts, joined at their junctions: a run is walked whole (its dashes bridged, its
 *   turns followed), and at a junction the walk may take any run that ends there. A junction is a place, welded within
 *   the reach of the style (the vertex snap plus half the stroke's width: a branch drawn to the edge of its main's
 *   stroke meets it). A point snapped on a run's end or junction is that junction; one snapped on a turn or on the
 *   stroke cuts its run in two. Crossings without a shared vertex are no junction, as for a run.
 * - The way is the shortest by drawn length (A*, the straight distance as its bound), found from junction to junction,
 *   the runs at each read when the search first reaches it and kept for the next search on that style. A point of
 *   passage cuts the way in legs, each the shortest. Past `path.expansions` junctions left, the search stops and says the
 *   way is too long to look for, rather than hand back a way that may not be the shortest.
 * - Without a point of passage, the other ways that join the two points by other runs (Yen's k shortest simple paths)
 *   follow in order of length, up to `path.alternatives`, each at most `path.alternativeRatio` times the shortest: two
 *   ways round a loop, two branches of a ring main. A way through a junction twice is not offered.
 * - The way is one polyline from the first point to the last, the gap across a tee laid as drawn (a fraction of a
 *   point), its collinear vertices dropped and simplified past PLAN_TRACE_LIMITS.points as a run is; its length is the
 *   polyline's. A way that no simplification brings under the limit within PLAN_STROKE_LENGTH_BUDGET of its printed
 *   length (the runs' own fitting counted) is refused (`too_detailed`), never shortened; such another way is not listed.
 */

export type DrawnPath = {
  points: PlanPagePoint[];
  length: number;
  styleIndex: number;
  style: DrawnStrokeStyle;
  /** Runs walked whole or in part. */
  runs: number;
  joins?: DrawnRun["joins"];
  simplified: DrawnRun["simplified"];
};

export type DrawnPathRefusal = "no_start" | "no_end" | "no_via" | "too_many_via" | "not_connected" | "same_point" | "too_far" | "too_detailed";

export type DrawnPathResult =
  | {
    status: "found";
    path: DrawnPath;
    /** Other ways between the same points, shortest first (none when points of passage were given). */
    alternatives: DrawnPath[];
    /** Where each point was snapped: the first, the points of passage in order, the last. */
    snaps: DrawnSnap[];
  }
  | { status: "refused"; reason: DrawnPathRefusal; refusal: string };

export type DrawnPathOptions = {
  /** Points the way passes by, in order. */
  via?: readonly PlanPagePoint[];
  /** Overrides DRAWN_SELECTION_RULES.path.expansions (the tests use a small one). */
  maxJunctions?: number;
};

type NodeId = number;
const SOURCE = -1, TARGET = -2;

/** A run between two junctions of a style's network; its first point at `from`. */
type RunEdge = { key: string; run: DrawnRun; from: NodeId; to: NodeId };

/**
 * One step of a way: from a node to the next, its drawn length, and its polyline in that order; `lost`, what its run's
 * own fitting took from the printed length (in proportion, on part of a run).
 */
type Step = { key: string; from: NodeId; to: NodeId; length: number; lost: number; joins?: DrawnRun["joins"]; points: () => PlanPagePoint[] };

/** One end of a search: a junction, or a point on a run that cuts it in two. */
type Endpoint = { node: NodeId; point: PlanPagePoint } | { run: DrawnRun; key: string; at: number; point: PlanPagePoint };

class SearchBudget {
  spent = 0;
  constructor(readonly limit: number) {}
}

class TooFar extends Error {}

/** The network of one style, read lazily: its junctions as they are reached, the runs at each. */
class StyleNetwork {
  readonly nodes: Array<{ x: number; y: number; edges: RunEdge[] | null; dead: boolean }> = [];
  private readonly cells = new Map<string, NodeId[]>();
  private readonly edges = new Map<string, RunEdge>();
  private readonly tees = new Map<number, number[]>();
  readonly weld: number;

  constructor(private readonly context: SelectionContext, readonly style: number) {
    // A tee's two ends (the branch's end, its foot on the main) lie at most the reach apart.
    this.weld = context.core.reachOf(style) + 1e-3;
  }

  get size() {
    return this.edges.size;
  }

  nodeAt(point: PlanPagePoint): NodeId {
    const cell = this.weld * 2;
    const cx = Math.floor(point.x / cell), cy = Math.floor(point.y / cell);
    let best: NodeId | null = null, bestDistance = Infinity;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (const node of this.cells.get(`${cx + dx},${cy + dy}`) ?? []) {
          const distance = Math.hypot(this.nodes[node].x - point.x, this.nodes[node].y - point.y);
          if (distance <= this.weld && distance < bestDistance) [best, bestDistance] = [node, distance];
        }
      }
    }
    if (best !== null) return best;
    const id = this.nodes.push({ x: point.x, y: point.y, edges: null, dead: false }) - 1;
    const key = `${cx},${cy}`;
    this.cells.set(key, [...(this.cells.get(key) ?? []), id]);
    return id;
  }

  /** A cut is a terminal on this run alone. It never enters the spatial weld grid. */
  endsOf(run: DrawnRun) {
    const node = (point: PlanPagePoint, bit: number) => ((run.cutEnds ?? 0) & bit)
      ? this.nodes.push({ ...point, edges: [], dead: false }) - 1
      : this.nodeAt(point);
    return [node(run.points[0], 1), node(run.points[run.points.length - 1], 2)];
  }

  /** The run edge of a run (one per geometry), registering its two ends as junctions. */
  edgeOf(run: DrawnRun): RunEdge {
    const key = runKey(run);
    let edge = this.edges.get(key);
    if (!edge) {
      const [from, to] = this.endsOf(run);
      edge = { key, run, from, to };
      this.edges.set(key, edge);
      if (run.ends.start === "bound") this.nodes[edge.from].dead = true;
      if (run.ends.end === "bound") this.nodes[edge.to].dead = true;
    }
    return edge;
  }

  private teesOn(segment: number) {
    let tees = this.tees.get(segment);
    if (!tees) {
      tees = this.context.core.teesOn(segment);
      this.tees.set(segment, tees);
    }
    return tees;
  }

  /** A point inside the stretch of a segment from parameter t towards its end `to`, before the next tee. */
  private along(segment: number, t: number, to: 0 | 1): DrawnStrokeHit {
    const xy = this.context.strokes.segments;
    const length = Math.hypot(xy[4 * segment + 2] - xy[4 * segment], xy[4 * segment + 3] - xy[4 * segment + 1]);
    const margin = length > 0 ? DRAWN_RUN_RULES.vertexSnapPt / length : 0;
    const tees = this.teesOn(segment);
    const next = to === 1 ? tees.find((tee) => tee > t + margin) ?? 1 : [...tees].reverse().find((tee) => tee < t - margin) ?? 0;
    const middle = (t + next) / 2;
    const x = xy[4 * segment] + middle * (xy[4 * segment + 2] - xy[4 * segment]);
    const y = xy[4 * segment + 1] + middle * (xy[4 * segment + 3] - xy[4 * segment + 1]);
    return { segment, t: middle, x, y, distance: 0 };
  }

  /** The runs that end at a junction, read once. */
  edgesAt(node: NodeId, budget: SearchBudget): RunEdge[] {
    const known = this.nodes[node];
    if (known.edges) return known.edges;
    if (++budget.spent > budget.limit) throw new TooFar();
    const { core, strokes } = this.context;
    const xy = strokes.segments;
    const found: number[] = [];
    core.forEachNear(known.x, known.y, this.weld, (segment) => {
      if (strokes.styleOf[segment] === this.style) found.push(segment);
    });
    const starts: DrawnStrokeHit[] = [];
    for (const segment of found) {
      let atEnd = false;
      for (const end of [0, 1] as const) {
        if (Math.hypot(xy[4 * segment + 2 * end] - known.x, xy[4 * segment + 2 * end + 1] - known.y) > this.weld) continue;
        atEnd = true;
        starts.push(this.along(segment, end, (1 - end) as 0 | 1));
      }
      if (atEnd) continue;
      const foot = core.project(segment, known.x, known.y);
      if (foot.distance <= this.weld && foot.t > 0 && foot.t < 1) starts.push(this.along(segment, foot.t, 1), this.along(segment, foot.t, 0));
    }
    const edges = new Map<string, RunEdge>();
    for (const start of starts) {
      const edge = this.edgeOf(core.runFrom(start));
      // A run passing by (a crossing), a ring back to the same junction: no step of a way.
      if (edge.run.closed || walkIncomplete(edge.run.ends) || edge.from === edge.to || (edge.from !== node && edge.to !== node)) continue;
      edges.set(edge.key, edge);
    }
    known.edges = [...edges.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
    return known.edges;
  }
}

/** A binary heap of [priority, value]. */
class Heap {
  private readonly items: Array<[number, number]> = [];
  get size() {
    return this.items.length;
  }
  push(priority: number, value: number) {
    const items = this.items;
    items.push([priority, value]);
    for (let k = items.length - 1; k > 0;) {
      const parent = (k - 1) >> 1;
      if (items[parent][0] <= items[k][0]) break;
      [items[parent], items[k]] = [items[k], items[parent]];
      k = parent;
    }
  }
  pop(): [number, number] {
    const items = this.items;
    const top = items[0];
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      for (let k = 0; ;) {
        const left = 2 * k + 1, right = left + 1;
        let least = k;
        if (left < items.length && items[left][0] < items[least][0]) least = left;
        if (right < items.length && items[right][0] < items[least][0]) least = right;
        if (least === k) break;
        [items[least], items[k]] = [items[k], items[least]];
        k = least;
      }
    }
    return top;
  }
}

type Way = { steps: Step[]; length: number };

/** The searches between two endpoints of one network. */
class Leg {
  private readonly sourceSteps: Step[] = [];
  private readonly targetSteps = new Map<NodeId, Step[]>();
  private readonly excluded = new Set<string>();
  // Yen revisits the same junctions from many spurs. Steps and straight-line bounds
  // depend on this leg's endpoints, never on a spur's exclusions.
  private readonly steps = new Map<NodeId, Step[]>();
  private readonly bounds = new Map<NodeId, number>();
  readonly source: NodeId;
  readonly target: NodeId;

  constructor(private readonly network: StyleNetwork, private readonly from: Endpoint, private readonly to: Endpoint) {
    this.source = "node" in from ? from.node : SOURCE;
    this.target = "node" in to ? to.node : TARGET;
    const fromRun = "run" in from ? from : null, toRun = "run" in to ? to : null;
    if (fromRun) this.excluded.add(fromRun.key);
    if (toRun) this.excluded.add(toRun.key);
    const sameRun = fromRun && toRun && fromRun.key === toRun.key ? Math.sign(toRun.at - fromRun.at) : 0;
    if (fromRun) {
      const { run, at } = fromRun;
      const ends = network.endsOf(run);
      // On one run with the last point, the first leaves away from it: the other way would pass it.
      if (sameRun <= 0) this.sourceSteps.push(step(`from:${fromRun.key}:end`, SOURCE, ends[1], run, at, run.length));
      if (sameRun >= 0) this.sourceSteps.push(step(`from:${fromRun.key}:start`, SOURCE, ends[0], run, at, 0));
      if (sameRun !== 0) this.sourceSteps.push(step(`from:${fromRun.key}:direct`, SOURCE, TARGET, run, at, toRun!.at));
    }
    if (toRun) {
      const { run, at } = toRun;
      const ends = network.endsOf(run);
      const add = (node: NodeId, from: number, key: string) => this.targetSteps.set(node, [...(this.targetSteps.get(node) ?? []), step(key, node, TARGET, run, from, at)]);
      if (sameRun <= 0) add(ends[0], 0, `to:${toRun.key}:start`);
      if (sameRun >= 0) add(ends[1], run.length, `to:${toRun.key}:end`);
    }
  }

  private position(node: NodeId): PlanPagePoint {
    if (node === SOURCE) return this.from.point;
    if (node === TARGET) return this.to.point;
    return this.network.nodes[node];
  }

  private stepsFrom(node: NodeId, budget: SearchBudget): Step[] {
    if (node === SOURCE) return this.sourceSteps;
    if (node === TARGET) return [];
    const steps: Step[] = [];
    const known = this.network.nodes[node];
    if (!known.dead) {
      const cached = this.steps.get(node);
      if (cached) return cached;
      for (const edge of this.network.edgesAt(node, budget)) {
        if (this.excluded.has(edge.key)) continue;
        const forward = edge.from === node;
        steps.push({
          key: edge.key, from: node, to: forward ? edge.to : edge.from, length: edge.run.length, lost: lostOn(edge.run, edge.run.length),
          joins: edge.run.joins, points: () => (forward ? edge.run.points : [...edge.run.points].reverse()),
        });
      }
    }
    steps.push(...(this.targetSteps.get(node) ?? []));
    if (!known.dead) this.steps.set(node, steps);
    return steps;
  }

  /** The shortest way from a node to the target, avoiding the steps and nodes given, no longer than `within` (A*). */
  shortest(start: NodeId, budget: SearchBudget, avoidSteps: ReadonlySet<string> = new Set(), avoidNodes: ReadonlySet<NodeId> = new Set(),
    within = Infinity): Way | null {
    const goal = this.position(this.target);
    // The straight distance, less the welds a junction's place may stand off its runs' ends: never above what is left.
    const slack = 2 * this.network.weld;
    const estimate = (node: NodeId) => {
      const cached = this.bounds.get(node);
      if (cached !== undefined) return cached;
      const at = this.position(node);
      const bound = Math.max(0, Math.hypot(at.x - goal.x, at.y - goal.y) - slack);
      this.bounds.set(node, bound);
      return bound;
    };
    const best = new Map<NodeId, number>([[start, 0]]);
    const came = new Map<NodeId, Step>();
    const done = new Set<NodeId>();
    const open = new Heap();
    open.push(estimate(start), start);
    while (open.size > 0) {
      const [, node] = open.pop();
      if (done.has(node)) continue;
      done.add(node);
      if (node === this.target) {
        const steps: Step[] = [];
        for (let at = node; at !== start; at = came.get(at)!.from) steps.unshift(came.get(at)!);
        return { steps, length: best.get(node)! };
      }
      for (const next of this.stepsFrom(node, budget)) {
        if (avoidSteps.has(next.key) || avoidNodes.has(next.to) || done.has(next.to)) continue;
        const length = best.get(node)! + next.length;
        if (length < (best.get(next.to) ?? Infinity) - 1e-9) {
          best.set(next.to, length);
          came.set(next.to, next);
          const bound = length + estimate(next.to);
          // A way that cannot end within the length asked is not looked at further.
          if (bound <= within + 1e-9) open.push(bound, next.to);
        }
      }
    }
    return null;
  }

  /** The shortest way, then the next ones by Yen's method, as long as the budget lasts. */
  ways(count: number, ratio: number, budget: SearchBudget): Way[] {
    const first = this.shortest(this.source, budget);
    if (!first) return [];
    const found: Way[] = [first];
    const pending: Way[] = [];
    const known = new Set([wayKey(first)]);
    try {
      while (found.length < count) {
        const previous = found[found.length - 1];
        for (let k = 0; k < previous.steps.length; k += 1) {
          const root = previous.steps.slice(0, k);
          const spur = k === 0 ? this.source : root[k - 1].to;
          const rootKey = wayKey({ steps: root, length: 0 });
          const avoidSteps = new Set<string>();
          for (const way of found) if (way.steps.length > k && wayKey({ steps: way.steps.slice(0, k), length: 0 }) === rootKey) avoidSteps.add(way.steps[k].key);
          const avoidNodes = new Set<NodeId>(root.map((each) => each.from));
          const rootLength = root.reduce((sum, each) => sum + each.length, 0);
          // Only the ways that may be listed: at most the ratio times the shortest.
          const tail = this.shortest(spur, budget, avoidSteps, avoidNodes, first.length * ratio - rootLength);
          if (!tail) continue;
          const way = { steps: [...root, ...tail.steps], length: rootLength + tail.length };
          const key = wayKey(way);
          if (!known.has(key)) {
            known.add(key);
            pending.push(way);
          }
        }
        if (pending.length === 0) break;
        pending.sort((a, b) => a.length - b.length || (wayKey(a) < wayKey(b) ? -1 : 1));
        found.push(pending.shift()!);
      }
    } catch (error) {
      // Out of budget looking for the other ways: the shortest stands, the others found so far with it.
      if (!(error instanceof TooFar)) throw error;
    }
    return found;
  }
}

const wayKey = (way: Way) => way.steps.map((each) => each.key).join(">");

/** What a run's own fitting took from the printed length of a stretch of it this long. */
const lostOn = (run: DrawnRun, length: number) => (run.simplified && run.length > 0 ? -run.simplified.lengthChange * (length / run.length) : 0);

function step(key: string, from: NodeId, to: NodeId, run: DrawnRun, start: number, end: number): Step {
  const length = Math.abs(end - start);
  // A click can trim the run before the first gap, or after the last.
  const joins = run.joins?.filter(bridge => {
    const middle = bridge.via ?? { x: (bridge.from.x + bridge.to.x) / 2, y: (bridge.from.y + bridge.to.y) / 2 };
    const { at } = placeOnPolyline(run.points, middle);
    return at >= Math.min(start, end) && at <= Math.max(start, end);
  });
  return { key, from, to, length, lost: lostOn(run, length), joins, points: () => slicePolyline(run.points, start, end) };
}

export type PathSnapper = (point: PlanPagePoint, tolerance: number, styleIndex?: number) => DrawnSnapOnRun | null;

export function createPathFinder(context: SelectionContext, snapOnRun: PathSnapper) {
  const { core, strokes } = context;
  const rules = DRAWN_SELECTION_RULES.path;
  let networks = new Map<number, StyleNetwork>();
  const networkOf = (style: number) => {
    let network = networks.get(style);
    if (network && network.size > rules.cachedRuns) {
      networks = new Map();
      network = undefined;
    }
    if (!network) {
      network = new StyleNetwork(context, style);
      networks.set(style, network);
    }
    return network;
  };

  const refused = (reason: DrawnPathRefusal, refusal: string): DrawnPathResult => ({ status: "refused", reason, refusal });

  const stylesUnder = (point: PlanPagePoint, tolerance: number) => [...new Set(core.hits(point, tolerance).map((hit) => strokes.styleOf[hit.segment]))];

  const endpointOf = (network: StyleNetwork, placed: DrawnSnapOnRun): Endpoint => {
    const { snap, run, at } = placed;
    const clipped = (run.cutEnds ?? 0) & (at <= 1e-6 ? 1 : at >= run.length - 1e-6 ? 2 : 0);
    if (!clipped && (snap.kind === "end" || snap.kind === "junction")) return { node: network.nodeAt(snap.point), point: snap.point };
    return { run, key: runKey(run), at, point: snap.point };
  };

  const toPath = (way: Way, style: number): { path: DrawnPath; unfit: boolean } => {
    const lost = way.steps.reduce((sum, each) => sum + each.lost, 0);
    const fitted = fitPolyline(joinPolylines(way.steps.map((each) => each.points())), strokes, lost);
    const joins: NonNullable<DrawnRun["joins"]> = [];
    const corners = new Set<string>();
    for (const step of way.steps) for (const join of step.joins ?? []) {
      if (!join.via) { joins.push(join); continue; }
      // A waypoint at an elbow belongs to both steps. A path ending there
      // contains only one leg of that elbow.
      const key = `${join.via.x},${join.via.y}`;
      if (corners.has(key)) continue;
      corners.add(key);
      const here = placeOnPolyline(fitted.points, join.via);
      if (here.at <= 1e-6 || here.at >= fitted.length - 1e-6) {
        const first = placeOnPolyline(fitted.points, join.from).distance;
        const second = placeOnPolyline(fitted.points, join.to).distance;
        joins.push({ kind: join.kind, from: first < second ? join.from : join.via, to: first < second ? join.via : join.to });
      } else joins.push(join);
    }
    return { path: { points: fitted.points, ...(joins.length && { joins }), length: fitted.length, styleIndex: style, style: strokes.styles[style], runs: way.steps.length,
      simplified: fitted.simplified }, unfit: fitted.unfit };
  };

  return (from: PlanPagePoint, to: PlanPagePoint, tolerance: number, options: DrawnPathOptions = {}): DrawnPathResult => {
    const via = options.via ?? [];
    if (via.length > rules.via) return refused("too_many_via", DRAWN_SELECTION_REFUSALS.tooManyVia);
    const fromStyles = stylesUnder(from, tolerance);
    if (fromStyles.length === 0) return refused("no_start", DRAWN_SELECTION_REFUSALS.noStart);
    const toStyles = new Set(stylesUnder(to, tolerance));
    if (toStyles.size === 0) return refused("no_end", DRAWN_SELECTION_REFUSALS.noEnd);
    const viaStyles = via.map((point) => new Set(stylesUnder(point, tolerance)));
    if (viaStyles.some((styles) => styles.size === 0)) return refused("no_via", DRAWN_SELECTION_REFUSALS.noVia);
    const style = fromStyles.find((each) => toStyles.has(each) && viaStyles.every((styles) => styles.has(each)));
    if (style === undefined) return refused("not_connected", DRAWN_SELECTION_REFUSALS.notConnected);

    const placed = [from, ...via, to].map((point) => snapOnRun(point, tolerance, style)!);
    if (placed.some(({ run }) => walkIncomplete(run.ends))) return refused("too_far", DRAWN_SELECTION_REFUSALS.tooFar);
    const network = networkOf(style);
    const endpoints = placed.map((each) => endpointOf(network, each));
    const budget = new SearchBudget(options.maxJunctions ?? rules.expansions);
    const legs: Way[][] = [];
    try {
      for (let k = 1; k < endpoints.length; k += 1) {
        const [a, b] = [endpoints[k - 1], endpoints[k]];
        const samePlace = "node" in a && "node" in b ? a.node === b.node
          : "run" in a && "run" in b && a.key === b.key && Math.abs(a.at - b.at) <= network.weld;
        if (samePlace) return refused("same_point", DRAWN_SELECTION_REFUSALS.samePoint);
        const leg = new Leg(network, a, b);
        const ways = endpoints.length === 2 ? leg.ways(1 + rules.alternatives, rules.alternativeRatio, budget) : [leg.shortest(leg.source, budget)].filter((way): way is Way => way !== null);
        if (ways.length === 0) {
          const blocked = network.nodes.some((node) => node.dead);
          return blocked ? refused("too_far", DRAWN_SELECTION_REFUSALS.tooFar) : refused("not_connected", DRAWN_SELECTION_REFUSALS.notConnected);
        }
        legs.push(ways);
      }
    } catch (error) {
      if (error instanceof TooFar) return refused("too_far", DRAWN_SELECTION_REFUSALS.tooFar);
      throw error;
    }
    const whole: Way = { steps: legs.flatMap((ways) => ways[0].steps), length: legs.reduce((sum, ways) => sum + ways[0].length, 0) };
    const shortest = toPath(whole, style);
    if (shortest.unfit) return refused("too_detailed", DRAWN_SELECTION_REFUSALS.tooDetailed);
    const alternatives = legs.length === 1
      ? legs[0].slice(1).filter((way) => way.length <= legs[0][0].length * rules.alternativeRatio + 1e-6).map((way) => toPath(way, style))
        .flatMap((fitted) => (fitted.unfit ? [] : [fitted.path]))
      : [];
    return { status: "found", path: shortest.path, alternatives, snaps: placed.map((each) => each.snap) };
  };
}
