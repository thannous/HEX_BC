import type { PipeProposal } from "./pipe-proposal";
import type { PlanTracePoint as Point } from "./contracts";
import { PLAN_TRACE_LIMITS } from "./contracts";
import type { PlanPageSize } from "./geometry";
import { samePipePoints } from "./trace-pick";

export type PipeTap = { point: Point; tolerance: number };
type Position = { at: number; point: Point };

function projections(
  points: Point[],
  tap: PipeTap,
  size: PlanPageSize,
): Position[] {
  let nearest: Position | null = null;
  let distance = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    const x = (b.x - a.x) * size.width,
      y = (b.y - a.y) * size.height;
    const px = (tap.point.x - a.x) * size.width,
      py = (tap.point.y - a.y) * size.height;
    const square = x * x + y * y;
    if (!square) continue;
    const t = Math.max(0, Math.min(1, (px * x + py * y) / square));
    const gap = Math.hypot(px - t * x, py - t * y);
    if (gap <= tap.tolerance * size.width && gap < distance) {
      nearest = {
        at: i - 1 + t,
        point: { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) },
      };
      distance = gap;
    }
  }
  return nearest ? [nearest] : [];
}

function section(points: Point[], a: Position, b: Position): Point[] {
  if (a.at > b.at) return section(points, b, a).reverse();
  return [
    a.point,
    ...points.slice(Math.floor(a.at) + 1, Math.ceil(b.at)),
    b.point,
  ];
}

const vertex = (p: Point) =>
  `${Math.round(p.x * 1e8)},${Math.round(p.y * 1e8)}`;

type Arc = { next: string; route: PipeProposal; points: Point[] };

/** Split each verified axis at the two taps. Only endpoints with the same physical and trade
 * identity connect different axes. A closed polyline then naturally offers its two arcs. */
export function pipesBetween(
  routes: PipeProposal[],
  a: PipeTap,
  b: PipeTap,
  size: PlanPageSize,
): PipeProposal[] {
  const starts = new Set<string>();
  const ends = new Set<string>();
  const graph = new Map<string, Arc[]>();
  function link(node: string, arc: Arc) {
    const adjacent = graph.get(node) ?? [];
    adjacent.push(arc);
    graph.set(node, adjacent);
  }
  routes.forEach((route, id) => {
    const points = route.points;
    if (points.length < 2) return;
    const last = points.length - 1;
    const start = { at: 0, point: points[0] };
    const finish = { at: last, point: points[last] };
    function node(hit: Position) {
      const position = vertex(hit.point);
      if (
        position === vertex(start.point) ||
        position === vertex(finish.point)
      ) {
        return JSON.stringify(["end", route.continuity ?? id, position]);
      }
      return JSON.stringify(["axis", id, hit.at]);
    }
    const from = projections(points, a, size),
      to = projections(points, b, size);
    from.forEach((hit) => starts.add(node(hit)));
    to.forEach((hit) => ends.add(node(hit)));
    const cuts = [start, ...from, ...to, finish].sort((l, r) => l.at - r.at);
    for (let i = 1; i < cuts.length; i++) {
      const left = cuts[i - 1],
        right = cuts[i];
      const u = node(left),
        v = node(right);
      if (u === v) continue;
      const part = section(points, left, right);
      link(u, { next: v, route, points: part });
      link(v, { next: u, route, points: [...part].reverse() });
    }
  });
  if (!starts.size || !ends.size) return [];
  const result: PipeProposal[] = [];
  let visits = 0;
  let exceeded = false;
  function walk(node: string, visited: Set<string>, path: Arc[]) {
    if (++visits > 2500 || path.length > 64 || result.length > 16)
      exceeded = true;
    if (exceeded) return;
    if (ends.has(node)) {
      if (!path.length) return;
      const points = path.flatMap((arc, i) =>
        i ? arc.points.slice(1) : arc.points,
      );
      const route = path[0].route;
      if (
        points.length > PLAN_TRACE_LIMITS.points ||
        result.some(
          (r) =>
            r.continuity === route.continuity &&
            samePipePoints(r.points, points),
        )
      )
        return;
      const sources = [...new Set(path.map((arc) => arc.route))];
      const proof = [
        ...new Map(
          sources.flatMap((r) => r.proof).map((p) => [JSON.stringify(p), p]),
        ).values(),
      ];
      result.push({
        ...route,
        points,
        proof,
        constraintLabels: [
          ...new Set(sources.flatMap((r) => r.constraintLabels)),
        ],
      });
      return;
    }
    for (const arc of graph.get(node) ?? []) {
      if (visited.has(arc.next)) continue;
      visited.add(arc.next);
      path.push(arc);
      walk(arc.next, visited, path);
      path.pop();
      visited.delete(arc.next);
    }
  }
  for (const start of starts) walk(start, new Set([start]), []);
  return exceeded || result.length > 16 ? [] : result;
}

/** Re-open the verifiable source for an entire saved run or just its selected A–B portion. */
export function savedPipeRoutes(
  routes: PipeProposal[],
  saved: Point[],
  size: PlanPageSize,
) {
  const full = routes.filter((r) => samePipePoints(r.points, saved));
  if (full.length || saved.length < 2) return full;
  return pipesBetween(
    routes,
    { point: saved[0], tolerance: 1e-6 },
    { point: saved[saved.length - 1], tolerance: 1e-6 },
    size,
  ).filter((r) => samePipePoints(r.points, saved));
}
