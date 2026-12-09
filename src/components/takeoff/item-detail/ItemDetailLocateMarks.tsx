"use client";

import { useEffect, useSyncExternalStore } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/countMarksContext";
import { Button } from "@/components/ui/button";
import { callTakeoffApi, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS, TakeoffApiError } from "@/lib/takeoff/client-http";
import { countMarksLocateResultSchema, describeCountMarksLocate } from "@/lib/takeoff/count-mark-locate-contracts";

const FAILURE = "Impossible de situer les éléments sur le plan.";

type State = { kind: "idle" | "running" } | { kind: "done" | "failed"; text: string };
const IDLE: State = { kind: "idle" };

/**
 * One state per answer, shared by every « Situer sur le plan » shown for it (the proof, the poste highlight's bar): one
 * request at a time, one result said. Forgotten once no button of the answer is mounted (and none runs).
 */
const states = new Map<string, State>();
const mounted = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
function setState(answerId: string, state: State) {
  if (state.kind !== "running" && !mounted.get(answerId)) states.delete(answerId);
  else states.set(answerId, state);
  listeners.forEach((listener) => listener());
}

/**
 * « Situer sur le plan », in the proof of a counted answer read before positions were recorded: offered to whoever may
 * correct its marks while it has none; the server proposes, once, a mark on each occurrence of what its observations cite,
 * then the marks shown are read again and the result said in one line. A proposal counts nothing until it is retained.
 */
export function ItemDetailLocateMarks({ projectId, answerId, locatable, size = "xs" }: { projectId: string; answerId: string; locatable: boolean;
  /** « md » where it sits among touch-sized actions (the poste highlight's bar). */
  size?: "xs" | "md" }) {
  const marks = useCountMarks();
  const state = useSyncExternalStore(subscribe, () => states.get(answerId) ?? IDLE, () => IDLE);
  useEffect(() => {
    mounted.set(answerId, (mounted.get(answerId) ?? 0) + 1);
    return () => {
      const left = (mounted.get(answerId) ?? 1) - 1;
      if (left > 0) mounted.set(answerId, left);
      else {
        mounted.delete(answerId);
        if (states.get(answerId)?.kind !== "running") states.delete(answerId);
      }
    };
  }, [answerId]);
  if (state.kind === "done") return <p role="status" className="text-xs">{state.text}</p>;
  const summary = marks?.status === "ready" && marks.answer?.answerId === answerId ? marks.summary : null;
  const unmarked = summary !== null && summary.proposed + summary.toAttribute + summary.retained + summary.removed + summary.pending === 0;
  if (!locatable || !marks?.canEdit || !unmarked) return null;

  async function locate() {
    if (states.get(answerId)?.kind === "running") return;
    setState(answerId, { kind: "running" });
    try {
      const result = await callTakeoffApi(`/api/affaires/${encodeURIComponent(projectId)}/takeoff/count-marks/locate`,
        { method: "POST", cache: "no-store", body: JSON.stringify({ answerId }) }, countMarksLocateResultSchema, FAILURE,
        TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
      setState(answerId, { kind: "done", text: describeCountMarksLocate(result) });
      marks?.readAgain();
    } catch (caught) {
      setState(answerId, { kind: "failed", text: caught instanceof TakeoffApiError && caught.message ? caught.message : FAILURE });
    }
  }

  return (
    <div className="space-y-1">
      <Button size={size} variant="outline" className={size === "md" ? "pointer-coarse:min-h-11" : undefined} onClick={locate}
        pendingAnnouncement="Recherche des éléments sur le plan">
        Situer sur le plan
      </Button>
      {state.kind === "failed" ? <p role="alert" className="text-xs text-destructive">{state.text}</p> : null}
    </div>
  );
}
