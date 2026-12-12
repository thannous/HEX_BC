import { readFollow, type FollowRequest, type FollowResponse } from "@/lib/takeoff/plan-traces/drawn-follow";
import { createDrawnSelectionIndex, type DrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";

let index: DrawnSelectionIndex | undefined;
self.onmessage = ({ data }: MessageEvent<FollowRequest>) => {
  if (data.type === "page") {
    index = createDrawnSelectionIndex(data.strokes, data.labels);
    return;
  }
  if (!index) throw new Error("Page absente du calcul de tracé.");
  self.postMessage({ id: data.id, ...readFollow(index, data) } satisfies FollowResponse);
};
