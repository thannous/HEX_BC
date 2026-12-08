"use client";

import { useState } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/countMarksContext";
import { Button } from "@/components/ui/button";
import { callTakeoffApi, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS, TakeoffApiError } from "@/lib/takeoff/client-http";
import { countMarksLocateResultSchema, describeCountMarksLocate } from "@/lib/takeoff/count-mark-locate-contracts";

const FAILURE = "Impossible de situer les éléments sur le plan.";

type State = { kind: "idle" } | { kind: "done" | "failed"; text: string };

/**
 * « Situer sur le plan », in the proof of a counted answer read before positions were recorded: offered to whoever may
 * correct its marks while it has none; the server proposes, once, a mark on each occurrence of what its observations cite,
 * then the marks shown are read again and the result said in one line. A proposal counts nothing until it is retained.
 */
export function ItemDetailLocateMarks({ projectId, answerId, locatable, size = "xs" }: { projectId: string; answerId: string; locatable: boolean;
  /** « md » where it sits among touch-sized actions (the poste highlight's bar). */
  size?: "xs" | "md" }) {
  const marks = useCountMarks();
  const [state, setState] = useState<State>({ kind: "idle" });
  if (state.kind === "done") return <p role="status" className="text-xs">{state.text}</p>;
  const summary = marks?.status === "ready" && marks.answer?.answerId === answerId ? marks.summary : null;
  const unmarked = summary !== null && summary.proposed + summary.toAttribute + summary.retained + summary.removed + summary.pending === 0;
  if (!locatable || !marks?.canEdit || !unmarked) return null;

  async function locate() {
    try {
      const result = await callTakeoffApi(`/api/affaires/${encodeURIComponent(projectId)}/takeoff/count-marks/locate`,
        { method: "POST", cache: "no-store", body: JSON.stringify({ answerId }) }, countMarksLocateResultSchema, FAILURE,
        TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
      setState({ kind: "done", text: describeCountMarksLocate(result) });
      marks?.readAgain();
    } catch (caught) {
      setState({ kind: "failed", text: caught instanceof TakeoffApiError && caught.message ? caught.message : FAILURE });
    }
  }

  return (
    <div className="space-y-1">
      <Button size={size} variant="outline" className={size === "md" ? "pointer-coarse:min-h-11" : undefined} onClick={locate} pendingAnnouncement="Recherche des éléments sur le plan">
        Situer sur le plan
      </Button>
      {state.kind === "failed" ? <p role="alert" className="text-xs text-destructive">{state.text}</p> : null}
    </div>
  );
}
