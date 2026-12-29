import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { SegmentGrid } from "@/lib/takeoff/vectors/geometry";
import { findCotes } from "@/lib/takeoff/vectors/scale";

import type { DrawnStrokes } from "./drawn-strokes";

export type PrintedDimensionInput = Pick<DrawnStrokes, "segments" | "clippedEnds"> & {
  texts: readonly VectorText[];
  denominator: number;
};

function segmentAt(array: Float32Array, id: number) {
  const offset = id * 4;
  return { x0: array[offset], y0: array[offset + 1], x1: array[offset + 2], y1: array[offset + 3] };
}

/** The PDF viewer already supplies visible strokes in page points. A clipped end cannot prove a dimension. */
class VisibleSegments extends SegmentGrid {
  constructor(private readonly array: Float32Array, clipped?: Uint8Array) {
    super(array.length / 4, emit => {
      for (let id = 0; id < array.length / 4; id++) {
        if (!clipped?.[id]) emit(segmentAt(array, id), id);
      }
    });
  }

  at(id: number) {
    return segmentAt(this.array, id);
  }
}

export function printedDimensions({ texts, denominator, segments, clippedEnds }: PrintedDimensionInput) {
  return findCotes(texts, new VisibleSegments(segments, clippedEnds), denominator);
}
