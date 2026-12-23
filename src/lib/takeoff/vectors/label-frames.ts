import { boxCentre, returnsToStart, SegmentIndex, textCentre, type Box, type Point } from "@/lib/takeoff/vectors/geometry";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";

// The frame a drawing tool puts around a label (a multileader with a text frame), drawn with its leader in the pen of the
// network it names: « Robinet du garage » in a blue box, a blue line to the pipe. Neither is pipe. A framed label is sure
// by three signs together: an upright rectangle drawn as one path, texts that fill it, and its leader, the one line that
// ends on its edge, of its pen. A pipe drawn as a rectangle at its width, its size written inside, has no such leader. A
// framed appliance (« Nourrice EF ») has pipes instead: several, whatever their shape and their network, or one that runs
// square to it for long, turns at 45° or slants from its very edge, where a leader lands square and short on the frame,
// then slants. When in doubt the line is pipe, which the reader shows.

/** Texts cover this share of a framed label at least. */
const TEXT_SHARE = 0.15;
/** A text may cross its frame by this, and a leader stop short of it (pt). */
const EDGE_PT = 0.5;
/** A leader is a line of three legs at most, and this long at most on the sheet (pt): 100 mm, more than any read so far. */
const LEADER_POINTS = 4, LEADER_MAX_PT = 283;
/** A leader lands on its frame by this at most (pt): 10 mm, where the longest landing read so far makes 7.4. */
const LANDING_MAX_PT = 28.4;
/** A leg this close to the frame's axes is square to it, and this close to 45° is a pipe's elbow. */
const LEG_ANGLE = Math.PI / 180;

/** Whether a point is on the edge of a box. */
const onEdge = ({ x, y }: Point, box: Box) =>
  x > box.x0 - EDGE_PT && x < box.x1 + EDGE_PT && y > box.y0 - EDGE_PT && y < box.y1 + EDGE_PT
  && !(x > box.x0 + EDGE_PT && x < box.x1 - EDGE_PT && y > box.y0 + EDGE_PT && y < box.y1 - EDGE_PT);
const beyond = ({ x, y }: Point, box: Box) => x < box.x0 - EDGE_PT || x > box.x1 + EDGE_PT || y < box.y0 - EDGE_PT || y > box.y1 + EDGE_PT;

/** Whether a line drawn from the edge of a frame is a leader: a landing square to the frame, then slanted legs to its tip. */
function isLeader(line: readonly Point[]) {
  const legs = line.slice(1).map(({ x, y }, k) => ({ x: Math.abs(x - line[k].x), y: Math.abs(y - line[k].y) }));
  const slants = legs.map((leg) => Math.atan2(Math.min(leg.x, leg.y), Math.max(leg.x, leg.y)));
  return legs.length > 1 && line.length <= LEADER_POINTS && Math.hypot(legs[0].x, legs[0].y) <= LANDING_MAX_PT && slants.every((slant, k) => (k === 0 ? slant <= LEG_ANGLE : slant > LEG_ANGLE && slant < Math.PI / 4 - LEG_ANGLE))
    && legs.reduce((sum, { x, y }) => sum + Math.hypot(x, y), 0) <= LEADER_MAX_PT;
}

/** An index of points, to read those around a box only. */
function pointIndex(points: readonly Point[], width: number) {
  const index = new SegmentIndex(points.map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y })), width);
  return (box: Box) => index.near(boxCentre(box), Math.max(box.x1 - box.x0, box.y1 - box.y0) / 2 + EDGE_PT);
}

/** A framed label: its frame, and its leader from the frame to the pipe. */
export type LabelFrame = { box: Box; leader: readonly Point[]; style: number };

/** The strokes of the framed labels of the groups `eligible` with their leaders, and those of the leaders, by segment of the page model. */
export function labelFrameStrokes({ extraction, groups, groupOf, pathSegment }: PageModel, eligible: readonly boolean[]): { strokes: Set<number>; leaders: Set<number>; frames: LabelFrame[] } {
  const frames: LabelFrame[] = [];
  const { paths, points, texts } = extraction, strokes = new Set<number>(), leaders = new Set<number>();
  const at = (index: number): Point => ({ x: points[2 * index], y: points[2 * index + 1] });
  const boxes = texts.filter(({ str }) => str.trim() !== "").map((text) => {
    const centre = textCentre(text), c = Math.abs(Math.cos(text.angle)), s = Math.abs(Math.sin(text.angle));
    const width = (c * text.width + s * text.height) / 2, height = (s * text.width + c * text.height) / 2;
    return { centre, area: text.width * text.height, x0: centre.x - width, x1: centre.x + width, y0: centre.y - height, y1: centre.y + height };
  });
  const textsAround = pointIndex(boxes.map(({ centre }) => centre), extraction.width);
  /** The rectangle a path draws, when texts fill it. */
  const framed = (start: number, count: number): Box | null => {
    const corners = Array.from({ length: count - 1 }, (_, k) => at(start + k)), xs = corners.map(({ x }) => x), ys = corners.map(({ y }) => y);
    const box = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    if (corners.some((corner, k) => (Math.abs(corner.x - corners[(k + 1) % 4].x) > EDGE_PT) === (Math.abs(corner.y - corners[(k + 1) % 4].y) > EDGE_PT))) return null;
    const inside = textsAround(box).map((id) => boxes[id]).filter(({ centre: { x, y } }) => x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1);
    const whole = inside.every((text) => text.x0 > box.x0 - EDGE_PT && text.x1 < box.x1 + EDGE_PT && text.y0 > box.y0 - EDGE_PT && text.y1 < box.y1 + EDGE_PT);
    const covered = inside.reduce((sum, { area }) => sum + area, 0);
    return whole && covered >= TEXT_SHARE * (box.x1 - box.x0) * (box.y1 - box.y0) ? box : null;
  };
  const rectangles: Array<{ path: number; box: Box }> = [], open: number[] = [];
  paths.forEach((path, id) => {
    if (pathSegment[id] < 0) return;
    const shut = path.closed || returnsToStart(points, path.start, path.count);
    // A coloured pipe whose network nobody has named yet still shows an appliance; walls and dimensions, in grey, do not.
    const group = groupOf[path.group];
    if (!shut && (eligible[group] || !groups[group].grey)) open.push(id);
    const box = shut && path.count === 5 && eligible[group] ? framed(path.start, path.count) : null;
    if (box) rectangles.push({ path: id, box });
  });
  const take = (id: number, set: Set<number>) => { for (let k = 0; k < paths[id].count - 1; k += 1) set.add(pathSegment[id] + k); };
  const endsAround = pointIndex(rectangles.length ? open.flatMap((id) => [at(paths[id].start), at(paths[id].start + paths[id].count - 1)]) : [], extraction.width);
  for (const { path, box } of rectangles) {
    // What ends on the frame from outside; a line between two rows of a label stays in it.
    const [leader, ...others] = [...new Set(endsAround(box).map((end) => open[end >> 1]))].flatMap((id) => {
      const { start, count, group } = paths[id];
      if (!onEdge(at(start), box) && !onEdge(at(start + count - 1), box)) return [];
      const line = Array.from({ length: count }, (_, k) => at(start + k));
      return line.some((point) => beyond(point, box)) ? [{ id, group, line: onEdge(line[0], box) ? line : line.reverse() }] : [];
    });
    if (leader && others.length === 0 && leader.group === paths[path].group && leader.line.slice(1).every((point) => beyond(point, box)) && isLeader(leader.line)) {
      for (const id of [path, leader.id]) take(id, strokes);
      take(leader.id, leaders);
      frames.push({ box, leader: leader.line, style: paths[leader.id].group });
    }
  }
  return { strokes, leaders, frames };
}
