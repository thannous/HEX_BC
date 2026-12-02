import { segmentLength, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";

export type RouteAxis = { id: number; segment: Segment };
export type RouteStep = { id: number | null; segment: Segment };
export const ends = (s: Segment): [Point, Point] => [{ x: s.x0, y: s.y0 }, { x: s.x1, y: s.y1 }];
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export const edge = (a: Point, b: Point): Segment => ({ x0: a.x, y0: a.y, x1: b.x, y1: b.y });

function at(s: Segment, t: number): Point {
  return { x: s.x0 + (s.x1 - s.x0) * t, y: s.y0 + (s.y1 - s.y0) * t };
}
function project(s: Segment, p: Point) {
  const x = s.x1 - s.x0, y = s.y1 - s.y0;
  return Math.min(1, Math.max(0, ((p.x - s.x0) * x + (p.y - s.y0) * y) / (x * x + y * y)));
}

// The run graph is local to a single specification at a proven mixed-bore fitting.
// Split at printed ends and their projections, so superposed axes offer alternatives,
// and a face in the middle of a bundled stroke stops the measurement there.
export function routeBetweenFaces(axes: RouteAxis[], from: Point, to: Point, gap: number) {
  const points: Point[] = [];
  const owners: (number | null)[] = [];
  const adj: { next: number; id: number | null; cost: number }[][] = [];
  const add = (point: Point, owner: number | null) => {
    points.push(point); owners.push(owner); adj.push([]);
    return points.length - 1;
  };
  const connect = (a: number, b: number, id: number | null) => {
    // At overlaps the printed route is preferable to a diagonal hop across two rails.
    const cost = distance(points[a], points[b]) * (id === null ? 1.5 : 1);
    adj[a].push({ next: b, cost, id }); adj[b].push({ next: a, cost, id });
  };
  const terminals = [add(from, null), add(to, null)];
  const projections = terminals.map(() => [] as { node: number; offset: number }[]);
  const tips = [from, to, ...axes.flatMap(axis => ends(axis.segment))];
  for (const { id, segment } of axes) {
    const cuts = new Set([0, 1]);
    for (const tip of tips) {
      const t = project(segment, tip);
      if (distance(tip, at(segment, t)) <= gap) cuts.add(t);
    }
    if (points.length + cuts.size > 600) return null;
    const sorted = [...cuts].sort((a, b) => a - b);
    const nodes = sorted.map(t => add(at(segment, t), id));
    for (const [index, terminal] of terminals.entries()) {
      const t = project(segment, points[terminal]);
      const cut = sorted.indexOf(t);
      if (cut < 0) continue;
      const offset = distance(points[terminal], points[nodes[cut]]);
      if (offset <= gap) projections[index].push({ node: nodes[cut], offset });
    }
    for (let i = 1; i < nodes.length; i++) connect(nodes[i - 1], nodes[i], id);
  }
  const [start, end] = terminals;
  // A transverse offset locates the physical face. An unrelated cut near the marker cannot move it along the pipe.
  for (const [index, choices] of projections.entries()) {
    const closest = Math.min(...choices.map(choice => choice.offset));
    for (const { node, offset } of choices) {
      if (offset <= closest + 1e-7) connect(terminals[index], node, null);
    }
  }
  for (let i = terminals.length; i < points.length; i++) for (let j = terminals.length; j < i; j++) {
    if (owners[i] !== owners[j] && distance(points[i], points[j]) <= gap) connect(i, j, null);
  }
  const costs = points.map(() => Infinity);
  const previous: ({ node: number; id: number | null } | undefined)[] = [];
  const pending = new Set([start]);
  costs[start] = 0;
  while (pending.size) {
    let best = -1;
    for (const node of pending) if (best < 0 || costs[node] < costs[best]) best = node;
    if (best === end) break;
    pending.delete(best);
    for (const { next, cost, id } of adj[best]) {
      const total = costs[best] + cost;
      if (total >= costs[next]) continue;
      costs[next] = total; previous[next] = { node: best, id }; pending.add(next);
    }
  }
  if (!previous[end]) return null;
  const steps: RouteStep[] = [];
  for (let current = end; current !== start;) {
    const { node, id } = previous[current]!;
    // Locating a point on the axis is a transverse offset, never extra pipe.
    if (node !== start && current !== end && distance(points[node], points[current]) > 1e-7) {
      steps.push({ id, segment: edge(points[node], points[current]) });
    }
    current = node;
  }
  return steps.length ? { steps: steps.reverse(), length: steps.reduce((n, s) => n + segmentLength(s.segment), 0) } : null;
}
