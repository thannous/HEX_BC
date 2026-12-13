import { isMeasuredNetwork, type GroupClass } from "@/lib/takeoff/vectors/classify";
import { isDarkColor as isDark } from "@/lib/takeoff/vectors/colors";
import { boxContains, returnsToStart, segmentLength, type Box } from "@/lib/takeoff/vectors/geometry";
import { BAND_MAX_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";

function sameFrame(a: Box, b: Box) {
  return Math.abs(a.x0 - b.x0) < 1 && Math.abs(a.y0 - b.y0) < 1 && Math.abs(a.x1 - b.x1) < 1 && Math.abs(a.y1 - b.y1) < 1;
}

/** Dark closed drawing frames of usable size, excluding the outlines of pipes. */
export function drawingFrames(model: PageModel, classes: readonly GroupClass[], forScale = false): Box[] {
  const { extraction, groupOf, groups } = model;
  const pageArea = extraction.width * extraction.height;
  const frames: Box[] = [];
  for (const path of extraction.paths) {
    if (path.count < 4 || path.count > 6) continue;
    const shut = path.closed || returnsToStart(extraction.points, path.start, path.count);
    if (!shut) continue;
    const group = groups[groupOf[path.group]];
    // A network stroke is the pipe itself (a band drawn as a closed outline), never the frame of a detail; a hidden layer is not printed.
    if (group.hidden || !group.colors.some(isDark) || isMeasuredNetwork(classes[groupOf[path.group]])) continue;
    const xs: number[] = [], ys: number[] = [];
    for (let index = path.start; index < path.start + path.count; index += 1) {
      xs.push(extraction.points[2 * index]);
      ys.push(extraction.points[2 * index + 1]);
    }
    const box = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    const area = (box.x1 - box.x0) * (box.y1 - box.y0);
    if (area < 0.003 * pageArea || area > (forScale ? 0.95 : 0.4) * pageArea) continue;
    if (Math.min(box.x1 - box.x0, box.y1 - box.y0) < 10 * BAND_MAX_PT) continue;
    // A diagonal joining opposite corners outlines a bow tie, not a scale region.
    if (forScale && xs.some((x, i) => {
      const next = (i + 1) % xs.length;
      return Math.abs(x - xs[next]) > 0.5 && Math.abs(ys[i] - ys[next]) > 0.5;
    })) continue;
    const corners = new Set<number>();
    const atCorners = xs.every((x, index) => {
      const left = Math.abs(x - box.x0) < 0.5, right = Math.abs(x - box.x1) < 0.5;
      const top = Math.abs(ys[index] - box.y0) < 0.5, bottom = Math.abs(ys[index] - box.y1) < 0.5;
      if (!(left || right) || !(top || bottom)) return false;
      corners.add((right ? 1 : 0) + (bottom ? 2 : 0));
      return true;
    });
    if (atCorners && corners.size === 4 && !frames.some(frame => sameFrame(frame, box))) frames.push(box);
  }
  return frames;
}

/** Diagram frames: dark closed rectangles holding network strokes and almost no background. */
export function findDiagramFrames(model: PageModel, classes: readonly GroupClass[], viewFrame?: Box | null): Box[] {
  const frames = drawingFrames(model, classes).filter(frame => !viewFrame || !sameFrame(frame, viewFrame));
  if (frames.length === 0) return [];
  const { groups } = model;
  const network = frames.map(() => 0), background = frames.map(() => 0);
  const at = readStrokes(model);
  model.segmentGroup.forEach((groupIndex, id) => {
    const group = groups[groupIndex];
    const isNetwork = isMeasuredNetwork(classes[groupIndex]) || classes[groupIndex].candidates.length > 0;
    if (!isNetwork && !group.grey) return;
    const segment = at(id);
    const mid = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
    const length = segmentLength(segment);
    frames.forEach((frame, index) => {
      // Strictly inside: the frame's own edges (black is grey) are not the background it holds.
      if (!boxContains({ x0: frame.x0 + 1, y0: frame.y0 + 1, x1: frame.x1 - 1, y1: frame.y1 - 1 }, mid)) return;
      if (isNetwork) network[index] += length;
      else background[index] += length;
    });
  });
  return frames.filter((_, index) => network[index] > 0 && background[index] < 0.05 * network[index]);
}
