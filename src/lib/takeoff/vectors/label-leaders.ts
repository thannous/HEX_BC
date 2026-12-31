import { isMarked, isMeasuredNetwork, isNetworkClass, type GroupClass } from "@/lib/takeoff/vectors/classify";
import { isDarkColor as isDark, isGrey } from "@/lib/takeoff/vectors/colors";
import { foldedAngle, SegmentIndex, boxContains, distanceToSegment, orientation, orientationGap, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import type { LabelFrame } from "@/lib/takeoff/vectors/label-frames";
import type { VectorClass } from "@/lib/takeoff/vectors/vocabulary";

export type LeaderIndex = {
  index: SegmentIndex;
  /** The framed labels: whichever row of one a leader leaves from, it leads every row. */
  frames?: readonly LabelFrame[];
  /**
   * Per leader segment: its PDF subpath's joins, its extraction style if grey (else -1), its extraction style, and the
   * riser arrows: a name written along one is its whole length away from the pipe. */
  paths?: { joins: ReadonlySet<number>; neutralStyles: readonly number[]; styles: readonly number[]; arrows?: ReadonlySet<number> };
};

/**
 * The page's dark strokes outside its networks, with what leads a name to its pipe in the pen of its network: the riser
 * arrows (riser-arrows.ts) and the leaders of the framed labels (label-frames.ts).
 */
export function darkLeaderIndex(model: PageModel, classes: readonly GroupClass[], width: number,
  correspondences?: ReadonlyMap<string, VectorClass>, neutralOnly = false, { arrows, leaders }: { arrows?: ReadonlySet<number>; leaders?: ReadonlySet<number> } = {}): LeaderIndex {
  const segments: Segment[] = [];
  const pathJoins = new Set<number>();
  const neutralStyles: number[] = [];
  const styles: number[] = [];
  const shafts = new Set<number>();
  const grey = model.extraction.groups.map((key) => isGrey(key.color));
  // By style: whether its strokes may lead a label to its pipe, dark ones of no network.
  const leads = model.extraction.groups.map((key, style) => {
    const group = model.groupOf[style], entry = classes[group];
    return isDark(key.color) && (!neutralOnly || grey[style]) && !isMeasuredNetwork(entry) && !isMarked(entry) && entry.candidates.length === 0
      && !isNetworkClass(correspondences?.get(model.groups[group].id) ?? null);
  });
  // Match buildPageModel's segment order. A layer may combine source styles;
  // the PDF subpath and extraction style preserve the origin of each segment.
  let end = 0;
  for (const path of model.extraction.paths) {
    if (model.groups[model.groupOf[path.group]].hidden) continue;
    const start = end;
    end += path.count - 1;
    if (arrows?.size || leaders?.size) for (let id = start; id < end; id += 1) {
      if (arrows?.has(id)) shafts.add(segments.length);
      else if (!leaders?.has(id)) continue;
      else if (id + 1 < end) pathJoins.add(segments.length);
      neutralStyles.push(-1);
      styles.push(path.group);
      segments.push(model.segments[id]);
    }
    if (!leads[path.group]) continue;
    for (let id = start; id < end; id += 1) {
      if (id + 1 < end) pathJoins.add(segments.length);
      neutralStyles.push(grey[path.group] ? path.group : -1);
      styles.push(path.group);
      segments.push(model.segments[id]);
    }
  }
  return { index: new SegmentIndex(segments, width), paths: { joins: pathJoins, neutralStyles, styles, arrows: shafts } };
}

/** A leader followed from a label: its tip, its strokes and, from a classified page's index, their extraction styles. */
export type LeaderTrace = { tip: Point; subpathJoins?: Point[]; segments: readonly Segment[]; styles?: ReadonlySet<number> };

function nextLeaderLeg({ index, paths }: LeaderIndex, id: number, step: number, tip: Point, visited: readonly Segment[]) {
  const neighbour = id + step;
  if (paths?.joins.has(Math.min(id, neighbour))) return { id: neighbour, step };
  // A coloured stroke ending against another subpath may have reached the pipe.
  // A split black/grey elbow can continue only in a single stroke of the same source style.
  const style = paths?.neutralStyles[id];
  if (style === -1) return null;
  let continuation: { id: number; step: number } | null = null;
  for (const other of index.near(tip, 0.6)) {
    const segment = index.segments[other];
    if (other === id || (paths && (paths.neutralStyles[other] !== style || visited.includes(segment)))) continue;
    const atStart = Math.hypot(segment.x0 - tip.x, segment.y0 - tip.y) <= 0.5;
    if (!atStart && Math.hypot(segment.x1 - tip.x, segment.y1 - tip.y) > 0.5) continue;
    if (continuation) return null;
    continuation = { id: other, step: atStart ? 1 : -1 };
    if (!paths) break; // Geometry-only callers retain their first endpoint match.
  }
  return continuation;
}

export function traceLeaderTips(block: LabelBlock, leaders: LeaderIndex, scope: "group" | "size"): LeaderTrace[] {
  const traces: LeaderTrace[] = [];
  const h = block.height;
  const box = { x0: block.box.x0 - 1.2 * h, y0: block.box.y0 - 1.2 * h, x1: block.box.x1 + 1.2 * h, y1: block.box.y1 + 1.2 * h };
  const radius = Math.max(box.x1 - box.x0, box.y1 - box.y0);
  // A rotated text line leaves empty triangles in its axis-aligned search box.
  const glyphs = scope === "size" ? block.glyphs.map(line => ({ line, c: Math.cos(line.angle), s: Math.sin(line.angle) })) : [];
  const touchesText = (point: Point) => glyphs.some(({ line, c, s }) => {
    const dx = point.x - line.x, dy = point.y - line.y;
    const along = dx * c + dy * s, above = dx * s - dy * c;
    const margin = 1.2 * line.height;
    return along >= -margin && along <= line.width + margin && above >= -margin && above <= line.height + margin;
  });
  for (const id of leaders.index.near(block.centre, radius)) {
    const segment = leaders.index.segments[id];
    const ends = [{ x: segment.x0, y: segment.y0 }, { x: segment.x1, y: segment.y1 }];
    const inBox = scope === "size" ? ends.map(touchesText) : ends.map(end => boxContains(box, end));
    // An underline starts or ends at its label: a wall that only passes under it is not one.
    const under = inBox.some(Boolean) && distanceToSegment(block.centre, segment) <= 1.2 * h
      && orientationGap(orientation(segment), foldedAngle(block.angle)) <= (5 * Math.PI) / 180;
    if (!under && !inBox.some(Boolean)) continue;
    for (const [endIndex, end] of ends.entries()) {
      if (!under && inBox[endIndex]) continue;
      let tip = end, currentId = id, step = endIndex === 0 ? -1 : 1;
      const segments = [segment];
      const ids = [id];
      const subpathJoins: Point[] = [];
      let leg = nextLeaderLeg(leaders, currentId, step, tip, segments);
      while (leg && segments.length <= 5) {
        if (scope === "size" && leaders.paths &&
          (leg.id !== currentId + step || !leaders.paths.joins.has(Math.min(currentId, leg.id)))) subpathJoins.push(tip);
        currentId = leg.id;
        ids.push(currentId);
        step = leg.step;
        const next = leaders.index.segments[currentId];
        tip = step > 0 ? { x: next.x1, y: next.y1 } : { x: next.x0, y: next.y0 };
        segments.push(next);
        leg = nextLeaderLeg(leaders, currentId, step, tip, segments);
      }
      if (leaders.paths && leg) continue; // Exploring only part of a leader does not establish its tip.
      if (leaders.paths && currentId === id && inBox[endIndex] && !(under && leaders.paths.arrows?.has(id))) continue;
      const paths = leaders.paths;
      traces.push(paths ? { tip, segments, subpathJoins, styles: new Set(ids.map((leader) => paths.styles[leader])) } : { tip, segments });
    }
  }
  if (scope === "size" && traces.length === 0) for (const { box: frame, leader, style } of leaders.frames ?? []) {
    if (!boxContains(frame, block.centre)) continue;
    const segments = leader.slice(1).map(({ x, y }, k) => ({ x0: leader[k].x, y0: leader[k].y, x1: x, y1: y }));
    traces.push({ tip: leader[leader.length - 1], segments, subpathJoins: [], styles: new Set([style]) });
  }
  return traces;
}

export function leaderTips(block: LabelBlock, leaders: SegmentIndex, scope: "group" | "size" = "group"): Point[] {
  // The group-evidence caller supplies a geometry-only index.
  return traceLeaderTips(block, { index: leaders }, scope).map(({ tip }) => tip);
}
