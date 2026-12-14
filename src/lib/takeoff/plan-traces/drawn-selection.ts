import type { VectorText } from "../vectors/extraction";
import { drawnExclusion } from "./drawn-exclusion";
import type { LabelBlock } from "../vectors/labels";
import { createAxisReader, type DrawnAxis } from "@/lib/takeoff/plan-traces/drawn-axis";
import { createPathFinder, type DrawnPathOptions, type DrawnPathResult } from "@/lib/takeoff/plan-traces/drawn-path";
import { createDrawnRunCore, type DrawnRun, type DrawnRunIndex } from "@/lib/takeoff/plan-traces/drawn-run";
import { sameStyle, sameStyleNow, type DrawnSameStyleOptions, type DrawnSameStyleResult } from "@/lib/takeoff/plan-traces/drawn-same-style";
import type { SelectionContext } from "@/lib/takeoff/plan-traces/drawn-selection-rules";
import { createSnapper, type DrawnSnap } from "@/lib/takeoff/plan-traces/drawn-snap";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import type { PlanPagePoint } from "@/lib/takeoff/plan-traces/geometry";

/**
 * The selection tools of the hand measure on a vector plan, on one index of the page's printed strokes: what a click
 * takes (`pick`, `near`, as drawn-run.ts's index, unchanged), and beside it
 *
 * - `candidates`: the runs under the pointer, nearest first, to step from one to the next (Tab); the first is `pick`'s;
 * - `snap`: where the pointer lands (an end, a junction, a turn, else on the stroke), for its preview (drawn-snap.ts);
 * - `path`: the shortest way along the drawn network between two clicks, by points of passage, with the other ways
 *   close to it (drawn-path.ts);
 * - `sameStyle` / `sameStyleNow`: every run of the page drawn with the pen of a run, in slices (drawn-same-style.ts);
 * - `pickAxis` / `axisOf`: the axis of a pipe drawn by two faces, from a face or from between them; else the run, as
 *   `pick` (drawn-axis.ts).
 *
 * Everything reads the strokes of the page in page points (drawn-strokes.ts) and hands back polylines in page points
 * that `runToTrace` turns into a tracé of kind length. Only the labels visible on this page support interruptions. No scale, quantity or server is used.
 * A run or an axis marked `unfit` (too detailed for a tracé within the length budget, drawn-run.ts) is handed back so
 * that the screen can say why, never to be offered; `path` refuses such a way and `sameStyle` leaves such runs out.
 */

export type DrawnSelectionIndex = DrawnRunIndex & {
  labels?: readonly LabelBlock[];
  exclusion?: ReturnType<typeof drawnExclusion>;
  partialReview?: boolean;
  candidates(point: PlanPagePoint, tolerance: number): DrawnRun[];
  snap(point: PlanPagePoint, tolerance: number, options?: { styleIndex?: number }): DrawnSnap | null;
  path(from: PlanPagePoint, to: PlanPagePoint, tolerance: number, options?: DrawnPathOptions): DrawnPathResult;
  sameStyle(run: DrawnRun, options?: DrawnSameStyleOptions): Promise<DrawnSameStyleResult>;
  sameStyleNow(run: DrawnRun, options?: Pick<DrawnSameStyleOptions, "maxRuns">): DrawnSameStyleResult;
  pickAxis(point: PlanPagePoint, tolerance: number): DrawnAxis | DrawnRun | null;
  axisOf(run: DrawnRun): DrawnAxis | null;
};

export function isDrawnAxis(selection: DrawnAxis | DrawnRun | null | undefined): selection is DrawnAxis {
  return Boolean(selection && "axis" in selection && selection.axis === true);
}

export function createDrawnSelectionIndex(strokes: DrawnStrokes, labels?: readonly LabelBlock[], texts?: readonly VectorText[]): DrawnSelectionIndex {
  const core = createDrawnRunCore(strokes, labels);
  const exclusion = drawnExclusion(strokes, texts ?? []);
  const context: SelectionContext = { core, strokes, exclusion };
  const snapper = createSnapper(context);
  const path = createPathFinder(context, snapper.snapOnRun);
  const axes = createAxisReader(context);
  return {
    ...core.index, exclusion, partialReview: !texts?.length || strokes.count > 30_000 || texts.length > 3_000, ...(labels?.length && { labels }),
    candidates: snapper.candidates,
    snap: snapper.snap,
    path,
    sameStyle: (run, options) => sameStyle(context, run, options),
    sameStyleNow: (run, options) => sameStyleNow(context, run, options),
    pickAxis: axes.pickAxis,
    axisOf: axes.axisOf,
  };
}
