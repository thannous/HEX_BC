import type { PlanTracePoint } from "./contracts";
import type { DrawnPathResult } from "./drawn-path";
import { runToTrace } from "./drawn-run";
import type { DrawnSelectionIndex } from "./drawn-selection";
import type { DrawnStrokes } from "./drawn-strokes";
import type { PlanPagePoint } from "./geometry";

type Preview = { type: "preview"; point: PlanPagePoint; tolerance: number };
type Path = { type: "path"; from: PlanPagePoint; point: PlanPagePoint; tolerance: number };
export type FollowQuery = Preview | Path;
export type FollowRequest = { type: "page"; strokes: DrawnStrokes; labels?: DrawnSelectionIndex["labels"] } | (FollowQuery & { id: number });
export type FollowAnswer = { type: "preview"; points: PlanTracePoint[] | null } | { type: "path"; result: DrawnPathResult };
export type FollowResponse = FollowAnswer & { id: number };

export function readFollow(index: DrawnSelectionIndex, query: FollowQuery): FollowAnswer {
  const { point, tolerance } = query;
  if (query.type === "path") return { type: "path", result: index.path(query.from, point, tolerance) };
  const picked = index.pickAxis(point, tolerance);
  return { type: "preview", points: picked && !picked.unfit ? runToTrace(picked, index.strokes.pageSize).points : null };
}
