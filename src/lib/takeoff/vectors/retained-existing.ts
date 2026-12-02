import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { isMeasuredNetwork, type GroupClass } from "./classify";
import { distanceToSegment, orientation, orientationGap, returnsToStart, SegmentIndex, type Point } from "./geometry";
import type { LabelBlock } from "./labels";
import type { PageModel } from "./page-model";
import { normalizeToken } from "./vocabulary";

/** An explicitly retained pipe is out of the measured scope. Bind the note to one original open PDF subpath:
 * colour, missing DN and approximate continuity between separate strokes cannot establish its scope. */
export function retainedExistingSegments(model: PageModel, classes: readonly GroupClass[], labels: readonly LabelBlock[],
  read: readonly number[], leaderTips: (block: LabelBlock) => readonly Point[], leaderReach: number) {
  const marked = new Set(labels.filter(block => block.label.network !== null && !block.superposed
    && /^\S+\s+(?:[-–]\s+)?EXISTANTE?S?\s+(?:CONSERVEE?S?|A CONSERVER)\.?$/.test(
      normalizeToken(block.text).replace(/\bDN\s*\d+(?:[.,]\d+)?\b/g, " ").replace(/\s+/g, " ").trim())));
  const excluded = new Set<number>();
  const review = new Set<NetworkCode>();
  if (marked.size === 0) return { excluded, review };
  const eligible = new Set(read);
  const paths = model.extraction.paths;
  const pathOf = new Int32Array(model.segments.length).fill(-1);
  paths.forEach((path, id) => {
    const first = model.pathSegment[id];
    if (first >= 0) pathOf.fill(id, first, first + path.count - 1);
  });
  const index = new SegmentIndex(model.segments, model.extraction.width);
  const preserved = new Set<number>(), retained = new Set<number>();
  for (const block of labels) {
    if (block.label.network === null) continue;
    const tips = leaderTips(block);
    const targets = new Set<number>();
    for (const point of tips.length ? tips : [block.centre]) {
      const radius = tips.length ? leaderReach : 2.5 * block.height;
      for (const id of index.near(point, radius)) {
        const segment = model.segments[id];
        const entry = classes[model.segmentGroup[id]];
        if (!eligible.has(id) || !isMeasuredNetwork(entry) || distanceToSegment(point, segment) > radius) continue;
        if (!tips.length) {
          if (orientationGap(orientation(segment), block.angle) > Math.PI / 18) continue;
          // The text runs along the segment, not beyond its endpoint.
          const dx = segment.x1 - segment.x0, dy = segment.y1 - segment.y0;
          const along = (point.x - segment.x0) * dx + (point.y - segment.y0) * dy;
          if (along <= 0 || along >= dx * dx + dy * dy) continue;
        }
        targets.add(pathOf[id]);
      }
    }
    // A competing ordinary label, a doubtful annotation, or several possible target paths prevent an exclusion.
    if (!marked.has(block) || targets.size !== 1 || tips.length > 1) {
      if (marked.has(block)) review.add(block.label.network);
      for (const id of targets) preserved.add(id);
      continue;
    }
    const [pathId] = targets;
    const path = paths[pathId], entry = classes[model.groupOf[path.group]];
    if (!path.closed && !returnsToStart(model.extraction.points, path.start, path.count) && entry.class === block.label.network) retained.add(pathId);
  }
  for (const id of retained) {
    if (preserved.has(id)) {
      const entry = classes[model.groupOf[paths[id].group]];
      if (isMeasuredNetwork(entry)) review.add(entry.class);
      continue;
    }
    const first = model.pathSegment[id];
    for (let j = 0; j < paths[id].count - 1; j++) excluded.add(first + j);
  }
  return { excluded, review };
}
