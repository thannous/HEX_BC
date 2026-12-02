import { NETWORK_CODES, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { SegmentIndex, type Point, type Segment } from "./geometry";
import type { VectorItemGeometry } from "./persistence";

type Line = [number, number, number, number];
export type PipeTraceItem = {
  takeoff_item_id: string;
  pipe_trace_excluded?: boolean;
  geometry: Pick<VectorItemGeometry, "kind" | "network" | "material" | "dn" | "segments_m" | "scale_zone">;
};
export type PipeTraceSegment = {
  id: string;
  itemId: string;
  segmentIndex: number;
  segment_m: Line;
  network: NetworkCode;
  material: VectorItemGeometry["material"];
  dn: number | null;
};
export type PipeTraceJunction = { id: string; point: Point; options: PipeTraceSegment[] };
export type PipeTraceIndex = ReturnType<typeof createPipeTraceIndex>;
export type PipeTrace = {
  segments: PipeTraceSegment[];
  length_m: number;
  junctions: PipeTraceJunction[];
  appliedChoices: Record<string, string>;
};
/** First persisted reader version that separates an explicitly retained existing pipe from measured axes. */
export const PIPE_TRACE_SCOPE_READING_VERSION = 20;
export const PIPE_TRACE_STOP = "stop";
const networkCodes = new Set<string>(NETWORK_CODES);
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const vertex = (network: NetworkCode, p: Point) => `${network}:${p.x},${p.y}`;
const ends = ([x0, y0, x1, y1]: Line): [Point, Point] => [{ x: x0, y: y0 }, { x: x1, y: y1 }];
const asSegment = ([x0, y0, x1, y1]: Line): Segment => ({ x0, y0, x1, y1 });
function axisDistance(point: Point, line: Line) {
  const [x0, y0, x1, y1] = line;
  const dx = x1 - x0, dy = y1 - y0;
  const length = Math.hypot(dx, dy), ux = dx / length, uy = dy / length;
  const along = (point.x - x0) * ux + (point.y - y0) * uy;
  const distance = along <= 0 ? Math.hypot(point.x - x0, point.y - y0)
    : along >= length ? Math.hypot(point.x - x1, point.y - y1) : Math.abs((point.x - x0) * uy - (point.y - y0) * ux);
  return { along, distance, length };
}
function reverse(segment: PipeTraceSegment): PipeTraceSegment {
  const [x0, y0, x1, y1] = segment.segment_m;
  return { ...segment, segment_m: [x1, y1, x0, y0] };
}
function axisKey(network: NetworkCode, a: Point, b: Point) {
  const ka = vertex(network, a), kb = vertex(network, b);
  return ka < kb ? ka + "/" + kb : kb + "/" + ka;
}

/** Query the existing spatial grid in page metres. Bound cell counts even for an off-sheet click or a page-wide hit radius. */
function spatialLookup(edges: readonly PipeTraceSegment[]) {
  const lines = edges.map(s => asSegment(s.segment_m));
  let extent = 1, xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (const { segment_m: [x0, y0, x1, y1] } of edges) {
    extent = Math.max(extent, Math.abs(x0), Math.abs(y0), Math.abs(x1), Math.abs(y1));
    xMin = Math.min(xMin, x0, x1); xMax = Math.max(xMax, x0, x1);
    yMin = Math.min(yMin, y0, y1); yMax = Math.max(yMax, y0, y1);
  }
  const pitch = Math.sqrt(Math.max(0, xMax - xMin)) * Math.sqrt(Math.max(0, yMax - yMin)) / Math.sqrt(Math.max(1, edges.length));
  const cell = Math.max(0.01, extent / 500_000, Math.min(1, pitch));
  const index = new SegmentIndex(lines, extent, cell);
  return (point: Point, radius: number) => {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(radius) || radius < 0 ||
        Math.abs(point.x) - radius > extent || Math.abs(point.y) - radius > extent) return [];
    return radius > 16 * cell ? lines.map((_, i) => i) : index.near(point, radius);
  };
}

/** Split only at observed vertices. Two lines crossing in their interiors have no joint. */
function splitAtJoints(original: PipeTraceSegment[]) {
  const near = spatialLookup(original);
  const cuts = original.map(edge => {
    const [a, b] = ends(edge.segment_m);
    return [{ at: 0, point: a }, { at: 1, point: b }];
  });
  const vertices = new Set<string>();
  for (const edge of original) {
    for (const point of ends(edge.segment_m)) {
      const key = vertex(edge.network, point);
      if (vertices.has(key)) continue;
      vertices.add(key);
      // Each endpoint and the point on the trunk were rounded independently to 0.0001 m.
      // An oblique trunk can therefore miss a real branch even if both use the same PDF junction.
      const unit = 0.0001;
      const epsilon = 1e-8;
      const exact: { i: number; at: number }[] = [];
      const rounded = new Map<string, { i: number; at: number }[]>();
      for (const i of near(point, unit * Math.SQRT2)) {
        const candidate = original[i];
        if (candidate.network !== edge.network) continue;
        const { along, distance, length } = axisDistance(point, candidate.segment_m);
        if (along <= epsilon || along >= length - epsilon) continue;
        const cut = { i, at: along / length };
        if (distance <= epsilon) { exact.push(cut); continue; }
        const [a, b] = ends(candidate.segment_m);
        const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
        if (dx === 0 || dy === 0 || Math.min(along, length - along) < unit) continue;
        // Project both coordinate-rounding boxes on the trunk normal. Never snap to an endpoint or
        // choose between two nearby trunks. Coincident copies are split at the same observed vertex.
        if (distance >= unit * (dx + dy) / length) continue;
        const line = axisKey(edge.network, a, b);
        const copies = rounded.get(line) ?? [];
        copies.push(cut);
        rounded.set(line, copies);
      }
      const accepted = exact.length ? exact : rounded.size === 1 ? [...rounded.values()][0] : [];
      for (const { i, at } of accepted) cuts[i].push({ at, point });
    }
  }
  // Coincident axes with incompatible known sections are ambiguous even when one source is only a partial
  // duplicate. Resolve this after splitting, so unambiguous portions of either original are still selectable.
  const unique = new Map<string, PipeTraceSegment | null>();
  original.forEach((source, i) => {
    const ordered = cuts[i].sort((a, b) => a.at - b.at);
    for (let j = 1; j < ordered.length; j++) {
      const a = ordered[j - 1].point, b = ordered[j].point;
      const key = axisKey(source.network, a, b);
      const known = unique.get(key);
      if (known === null) continue;
      const part: PipeTraceSegment = { ...source, id: `${source.id}:${j - 1}`, segment_m: [a.x, a.y, b.x, b.y] };
      if (!known) unique.set(key, part);
      else if (sectionChanges(known, part)) unique.set(key, null);
      else {
        const specificity = (s: PipeTraceSegment) => Number(s.dn !== null) + Number(s.material !== null);
        const representative = specificity(part) > specificity(known) ? part : known;
        unique.set(key, { ...representative, dn: known.dn ?? part.dn, material: known.material ?? part.material });
      }
    }
  });
  return [...unique.values()].filter((s): s is PipeTraceSegment => s !== null);
}

function sourceAxes(items: readonly PipeTraceItem[]) {
  const unique = new Map<string, PipeTraceSegment>();
  // The representative of a duplicated axis must be identical on the server, including when its query has a different order.
  for (const item of [...items].sort((a, b) => order(a.takeoff_item_id, b.takeoff_item_id))) {
    const { kind, network, material, dn, segments_m } = item.geometry;
    if (item.pipe_trace_excluded || kind !== "network" || !network || !networkCodes.has(network) || material === "calorifuge") continue;
    segments_m.forEach((line, i) => {
      if (!line.every(Number.isFinite)) return;
      const [a, b] = ends(line);
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (!Number.isFinite(length) || length === 0) return;
      const key = JSON.stringify([axisKey(network, a, b), material, dn]);
      if (!unique.has(key)) unique.set(key, {
        id: `${item.takeoff_item_id}:${i}`, itemId: item.takeoff_item_id, segmentIndex: i, segment_m: line, network, material, dn,
      });
    });
  }
  return [...unique.values()];
}

function sectionChanges(a: PipeTraceSegment, b: PipeTraceSegment) {
  return (a.dn !== null && b.dn !== null && a.dn !== b.dn) ||
    (a.material !== null && b.material !== null && a.material !== b.material);
}

/** Build once per visible page; changing a branch replays a walk on the same adjacency and hit indexes. */
export function createPipeTraceIndex(items: readonly PipeTraceItem[]) {
  const segments = splitAtJoints(sourceAxes(items));
  const near = spatialLookup(segments);
  const byId = new Map(segments.map(s => [s.id, s]));
  const neighbours = new Map<string, PipeTraceSegment[]>();
  for (const s of segments) for (const point of ends(s.segment_m)) {
    const key = vertex(s.network, point);
    const list = neighbours.get(key);
    if (list) list.push(s);
    else neighbours.set(key, [s]);
  }

  function hitTest(point: Point, toleranceM: number): PipeTraceSegment[] {
    return near(point, toleranceM).map(i => ({
      edge: segments[i], distance: axisDistance(point, segments[i].segment_m).distance,
    })).filter(hit => hit.distance <= toleranceM)
      .sort((a, b) => a.distance - b.distance || order(a.edge.id, b.edge.id)).map(hit => hit.edge);
  }

  function trace(seedId: string, choices: Readonly<Record<string, string>> = {}): PipeTrace | null {
    const seed = byId.get(seedId);
    if (!seed) return null;
    const visited = new Set([seed.id]);
    const [start, end] = ends(seed.segment_m);
    const visitedVertices = new Set([vertex(seed.network, start), vertex(seed.network, end)]);
    const junctions: PipeTraceJunction[] = [];
    const appliedChoices: Record<string, string> = {};

    function follow(from: Point) {
      const walked: PipeTraceSegment[] = [];
      let incoming = seed as PipeTraceSegment, point = from;
      for (;;) {
        const key = vertex(incoming.network, point);
        const adjacent = neighbours.get(key)!.filter(s => s.id !== incoming.id);
        const options = adjacent.filter(s => !visited.has(s.id));
        if (!options.length) break;
        let next = options[0];
        if (adjacent.length > 1 || sectionChanges(incoming, next)) {
          const id = `${incoming.id}@${key}`;
          const chosen = choices[id];
          if (chosen === PIPE_TRACE_STOP) { appliedChoices[id] = chosen; break; }
          const selected = options.find(s => s.id === chosen);
          if (!selected) { junctions.push({ id, point, options }); break; }
          next = selected;
          appliedChoices[id] = next.id;
        }
        const [a, b] = ends(next.segment_m);
        const forward = a.x === point.x && a.y === point.y;
        walked.push(forward ? next : reverse(next));
        visited.add(next.id);
        point = forward ? b : a;
        const arrival = vertex(next.network, point);
        if (visitedVertices.has(arrival)) break;
        visitedVertices.add(arrival);
        incoming = next;
      }
      return walked;
    }

    const walked = [...follow(start).reverse().map(reverse), seed, ...follow(end)];
    const length_m = walked.reduce((length, s) => {
      const [x0, y0, x1, y1] = s.segment_m;
      return length + Math.hypot(x1 - x0, y1 - y0);
    }, 0);
    return { segments: walked, length_m, junctions: junctions.map(j => ({ ...j, options: j.options.filter(s => !visited.has(s.id)) })).filter(j => j.options.length), appliedChoices };
  }
  return { segments, hitTest, trace };
}
