import { findPipeProposals, type PipeSearch } from "@/lib/takeoff/plan-traces/pipe-proposal";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";

self.onmessage = ({ data }: MessageEvent<{ strokes: DrawnStrokes; labels: LabelBlock[]; search: Partial<PipeSearch> }>) => {
  self.postMessage(findPipeProposals(data.strokes, data.labels, data.search));
};
