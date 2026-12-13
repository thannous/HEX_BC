import type { PlanTraceCommand } from "@/lib/takeoff/plan-traces/api-contracts";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { HandTool } from "./handMeasuresContext";

export type StrokeDraft = {
  page: number;
  points: PlanTracePoint[];
  paused?: { tool: "trace" | "pick"; points: PlanTracePoint[] };
};

/** Only unfinished points can wait for an annotation. The scope resets the draft on a different poste, copy or unit. */
export function draftForTool(draft: StrokeDraft, page: number, before: HandTool | null, next: HandTool | null, pause: boolean): StrokeDraft {
  if (draft.page !== page) return { page, points: [] };
  if (pause && (before === "trace" || before === "pick") && draft.points.length) {
    return { page, points: [], paused: { tool: before, points: draft.points } };
  }
  if (draft.paused) return { page, points: draft.paused.tool === next ? draft.paused.points : [] };
  if (next !== "trace" && next !== "pick") return { page, points: [] };
  const switchingPick = (next === "pick") !== (before === "pick");
  return switchingPick && before !== "scale" ? { page, points: [] } : draft;
}

export type PendingUndo = { ids: string[]; removedBefore: number };
export type UndoBatch = PendingUndo & { kind: "undo"; through: number };

/** Only acknowledged batches count. A stale or unanswered batch still belongs to the remainder. */
export function remainingUndo(batch: UndoBatch, unconfirmed?: PlanTraceCommand): PendingUndo {
  const confirmed = batch.through - (unconfirmed?.gestures.length ?? 0);
  return { ids: batch.ids.slice(confirmed), removedBefore: batch.removedBefore + confirmed };
}

/** A concurrent removal leaves the selection without adding to our confirmed count. */
export function liveUndoIds(ids: readonly string[], traces: readonly { id: string }[]) {
  if (!ids.length || !traces.length) return [];
  const live = new Set(traces.map(trace => trace.id));
  return ids.filter(id => live.has(id));
}
