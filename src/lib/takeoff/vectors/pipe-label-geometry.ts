import { isAirDuct } from "@/lib/takeoff/vectors/air-ducts";
import { axisNeighbours, SegmentIndex, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { Run } from "@/lib/takeoff/vectors/measure";
import { INK_TOLERANCE } from "@/lib/takeoff/vectors/pipe-insulation";
import { clipToRun, runSegment } from "@/lib/takeoff/vectors/pipe-strokes";

type Rail = { id: number; style: number; segment: Segment; peer?: number };
type Overhang = { rail: Rail; tip: Point; axisEnd: Point };

function endpoint(segment: Segment, end: 0 | 1): Point {
  return end === 0 ? { x: segment.x0, y: segment.y0 } : { x: segment.x1, y: segment.y1 };
}

function near(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y) <= INK_TOLERANCE;
}

/** A branch may terminate at the tube wall instead of reaching the axis.
 * Extend the branch direction only across the physical bore of a printed tube. */
export function pipeAxisJunctions(runs: readonly Run[], axes: SegmentIndex) {
  const neighbours = axisNeighbours(axes, INK_TOLERANCE);
  const radius = runs.reduce((max, run) => Math.max(max, run.labelRails?.length ? run.width / 2 : 0), 0);
  if (!radius) return neighbours;
  runs.forEach((branch, id) => {
    for (const end of [0, 1] as const) {
      const tip = endpoint(axes.segments[id], end);
      const sign = end ? 1 : -1;
      for (const other of axes.near(tip, radius + INK_TOLERANCE)) {
        const main = runs[other];
        if (other === id || !main.labelRails?.length || main.width <= 0 || neighbours[id].includes(other)) continue;
        const offset = tip.x * main.n.x + tip.y * main.n.y - main.offset;
        if (Math.abs(offset) > main.width / 2 + INK_TOLERANCE) continue;
        const approach = sign * (branch.u.x * main.n.x + branch.u.y * main.n.y);
        if (Math.abs(approach) < 0.05 || approach * offset >= 0) continue;
        const station = tip.x * main.u.x + tip.y * main.u.y;
        if (station <= main.a + INK_TOLERANCE || station >= main.b - INK_TOLERANCE) continue;
        const travel = -offset / approach;
        // A grazing pipe can intersect the axis far beyond the ink. Infer only a local tee within one bore.
        if (travel > main.width + INK_TOLERANCE) continue;
        const along = station + travel * sign * (branch.u.x * main.u.x + branch.u.y * main.u.y);
        if (along <= main.a + INK_TOLERANCE || along >= main.b - INK_TOLERANCE) continue;
        neighbours[id].push(other);
        neighbours[other].push(id);
      }
    }
  });
  return neighbours;
}

/** An outer mitre proves which two measured runs turn together. Their inner rails can
 * also meet, without overhanging either axis. An exact tie there still identifies one tube. */
export function elbowRailMatch(rails: readonly Rail[]) {
  const turns = new Map<number, Set<number>>();
  for (const { id, peer } of rails) {
    if (peer === undefined) continue;
    const adjacent = turns.get(id) ?? new Set<number>();
    adjacent.add(peer);
    turns.set(id, adjacent);
  }
  return (left: Rail | undefined, right: Rail | undefined, at: Point, distance: number) => {
    if (!left || !right) return false;
    if (left.peer === right.id && right.peer === left.id) return true;
    if (left.style !== right.style || !turns.get(left.id)?.has(right.id)) return false;
    for (const end of [0, 1] as const) {
      const corner = endpoint(left.segment, end);
      if (Math.hypot(at.x - corner.x, at.y - corner.y) > distance + INK_TOLERANCE) continue;
      if (near(corner, endpoint(right.segment, 0)) || near(corner, endpoint(right.segment, 1))) return true;
    }
    return false;
  };

}

/** A straight support stops at the measured axis end. At a mitre, two original rails actually
 * meet beyond that station. Keep their ink for labels only when both the corner and the axis joint agree. */
export function printedLabelRails(runs: readonly Run[], width: number) {
  const rails: Rail[] = [], overhangs: Overhang[] = [];
  runs.forEach((run, id) => {
    if (!run.labelRails?.length) {
      // An air duct's two edges (air-ducts.ts): a label printed beside a duct a section wide stands beside its edge.
      if (isAirDuct(run.network, run.candidates) && run.width >= 1) {
        const axis = runSegment(run);
        for (const side of [-1, 1]) {
          const dx = side * run.n.x * run.width / 2, dy = side * run.n.y * run.width / 2;
          rails.push({ id, style: run.styles[0], segment: { x0: axis.x0 + dx, y0: axis.y0 + dy, x1: axis.x1 + dx, y1: axis.y1 + dy } });
        }
      }
      return;
    }
    const axis = runSegment(run);
    for (const stroke of run.labelRails) {
      for (const ink of clipToRun(stroke, run)) {
        rails.push({ id, style: ink.style, segment: ink.segment });
        if (!stroke.source) continue;
        const original = stroke.source, bounded = ink.segment;
        const forward = (original.x1 - original.x0) * (bounded.x1 - bounded.x0)
          + (original.y1 - original.y0) * (bounded.y1 - bounded.y0) >= 0;
        const tips = forward ? [endpoint(original, 0), endpoint(original, 1)] : [endpoint(original, 1), endpoint(original, 0)];
        for (const end of [0, 1] as const) {
          const tip = tips[end], stop = endpoint(bounded, end);
          // An intervening bore or ownership cut takes precedence over the original PDF stroke.
          if (!near(stop, endpoint(stroke.segment, end)) || near(tip, stop)) continue;
          const station = stop.x * run.u.x + stop.y * run.u.y;
          const high = (tip.x - stop.x) * run.u.x + (tip.y - stop.y) * run.u.y > 0;
          if (Math.abs(station - (high ? run.b : run.a)) > INK_TOLERANCE) continue;
          const rail = { id, style: ink.style, segment: { x0: stop.x, y0: stop.y, x1: tip.x, y1: tip.y } };
          overhangs.push({ rail, tip, axisEnd: endpoint(axis, high ? 1 : 0) });
        }
      }
    }
  });
  if (overhangs.length < 2) return rails;
  const corners = new SegmentIndex(overhangs.map(({ tip }) => ({ x0: tip.x, y0: tip.y, x1: tip.x, y1: tip.y })), width);
  for (const { rail, tip, axisEnd } of overhangs) {
    const run = runs[rail.id], peers = new Set<number>();
    for (const i of corners.near(tip, INK_TOLERANCE)) {
      const other = overhangs[i], next = runs[other.rail.id];
      if (rail.id === other.rail.id || rail.style !== other.rail.style || run.network !== next.network
        || !near(tip, other.tip) || !near(axisEnd, other.axisEnd) || Math.abs(run.width - next.width) > INK_TOLERANCE
        || Math.abs(run.u.x * next.u.y - run.u.y * next.u.x) < 0.05) continue;
      peers.add(other.rail.id);
    }
    if (peers.size === 1) rails.push({ ...rail, peer: [...peers][0] });
  }
  return rails;
}
