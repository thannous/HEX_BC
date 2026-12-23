import type { GroupClass } from "@/lib/takeoff/vectors/classify";
import { orientation, orientationGap, segmentLength, SegmentIndex, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import { ANGLE_SPAN } from "@/lib/takeoff/vectors/measure-tolerances";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";

/** How far outside a filled line its own edges may lie (pt). */
const BODY_EDGE_PT = 0.3;

/**
 * The strokes that draw again a pipe printed as a fill, whatever their layer: its edges and its axis, of its network, all
 * along it. The fill is the pipe.
 */
export function strokesInBodies(model: PageModel, classes: readonly GroupClass[], eligible: readonly boolean[]) {
  const { groups } = model.extraction, inside = new Set<number>(), bodies: Array<{ segment: Segment; half: number; network: string }> = [], at = readStrokes(model);
  // An edge goes on past the axis at a corner, by half the width.
  const withinBody = ({ x, y }: Point, { segment: { x0, y0, x1, y1 }, half }: { segment: Segment; half: number }) => {
    const long = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / long, uy = (y1 - y0) / long, along = (x - x0) * ux + (y - y0) * uy;
    return Math.abs((y - y0) * ux - (x - x0) * uy) <= half && along >= -half && along <= long + half;
  };
  const networkOf = (id: number) => { const { class: own, candidates } = classes[model.segmentGroup[id]]; return own ?? candidates.join("+"); };
  model.segmentStyle.forEach((style, id) => {
    if (groups[style].body && eligible[model.segmentGroup[id]]) bodies.push({ segment: at(id), half: groups[style].width / 2 + BODY_EDGE_PT, network: networkOf(id) });
  });
  if (bodies.length === 0) return inside;
  const index = new SegmentIndex(bodies.map(({ segment }) => segment), Math.max(model.extraction.width, 1)), reach = Math.max(...bodies.map(({ half }) => half));
  model.segmentStyle.forEach((style, id) => {
    if (groups[style].body || !eligible[model.segmentGroup[id]] || model.segmentNearWhite[id]) return;
    const segment = at(id), length = segmentLength(segment), network = networkOf(id), steps = Math.max(1, Math.ceil(length / 4));
    if (length === 0) return;
    let along = 0;
    const covered = Array.from({ length: steps }, (_, k) => (k + 0.5) / steps).every((t) => {
      const point = { x: segment.x0 + t * (segment.x1 - segment.x0), y: segment.y0 + t * (segment.y1 - segment.y0) };
      const around = index.near(point, 2 * reach).filter((body) => bodies[body].network === network && withinBody(point, bodies[body]));
      if (around.some((body) => length <= 2 * bodies[body].half || orientationGap(orientation(bodies[body].segment), orientation(segment)) <= ANGLE_SPAN)) along += 1;
      return around.length > 0;
    }) && 2 * along >= steps;
    if (covered) inside.add(id);
  });
  return inside;
}
