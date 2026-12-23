import { drawingTextOverImages } from "@/lib/takeoff/vectors/page-images";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import type { VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import { isContradictedScale } from "@/lib/takeoff/vectors/scale";
import { readFlowPoints } from "./flow-points";
import { pairedStrokeHints } from "./parallel-strokes";

/** Independent paper evidence for the lab only. Never feed these hints into the quantity totals. */
export function labPageHints(model: PageModel, reading: VectorPageReading) {
  const excluded = [...reading.legend.boxes, ...(reading.networks?.excluded.diagram_frames ?? [])];
  const { status, reason } = reading.scale;
  const raster = reading.mode === "raster";
  const flow = raster && !drawingTextOverImages(model.extraction)
    ? { status: "unsupported" as const, level: null, points: [] }
    : readFlowPoints(model.extraction, excluded);
  return {
    // Keep an eligible overlay's elevation and diagnosis even without a confirmed arrow legend.
    flow: raster && flow.status !== "unsupported" ? { ...flow, vector_overlay: true as const } : flow,
    side_hints: status === "zoned" || isContradictedScale(reason) || reason === "ambiguous_scale"
      ? [] : pairedStrokeHints(model, excluded),
  };
}
