import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { SegmentGrid, type Segment } from "@/lib/takeoff/vectors/geometry";

// The visible strokes of an extracted page and their index, apart from page-model.ts: the screens that load the scale rules
// (scale.ts) take nothing of the vocabulary its groups are read with.

type StrokeGeometry = Pick<VectorPageExtraction, "layers" | "groups" | "paths" | "points">;

export function visibleLayout(extraction: StrokeGeometry) {
  const hiddenLayers = new Set(extraction.layers.filter((layer) => !layer.visible).map((layer) => layer.id));
  const keyHidden = extraction.groups.map((key) => key.layer !== null && hiddenLayers.has(key.layer));
  let count = 0;
  for (const path of extraction.paths) if (!keyHidden[path.group]) count += path.count - 1;
  return { hiddenLayers, keyHidden, count };
}

export function edgeAt(points: Float32Array, index: number): Segment {
  return { x0: points[2 * index - 2], y0: points[2 * index - 1], x1: points[2 * index], y1: points[2 * index + 1] };
}

// Ordered by visible path, then by vertex, exactly as buildPageModel.
function visibleEnds(extraction: StrokeGeometry) {
  const { keyHidden, count } = visibleLayout(extraction);
  const ends = new Uint32Array(count);
  let next = 0;
  for (const path of extraction.paths) {
    if (keyHidden[path.group]) continue;
    for (let index = path.start + 1; index < path.start + path.count; index++) ends[next++] = index;
  }
  return ends;
}

/** One end-point id per visible stroke instead of a second copy of the geometry. */
export class RevisionSegmentIndex extends SegmentGrid {
  private readonly points: Float32Array;
  private readonly ends: Uint32Array;

  constructor(extraction: StrokeGeometry, ends: Uint32Array = visibleEnds(extraction)) {
    const { points } = extraction;
    super(ends.length, emit => {
      for (let id = 0; id < ends.length; id++) emit(edgeAt(points, ends[id]), id);
    });
    this.points = points;
    this.ends = ends;
  }

  at(id: number) {
    return edgeAt(this.points, this.ends[id]);
  }
}
