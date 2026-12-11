"use client";
import { useEffect, useRef } from "react";
import type {
  HandMeasuresFrame,
  HandMeasuresRetain,
} from "./handMeasuresContext";
import type { PlanTracesView } from "@/lib/takeoff/plan-traces/api-contracts";
import {
  pipeSourceKey,
  pipeSourceNote,
  pipeSourceRef,
} from "@/lib/takeoff/plan-traces/pipe-source";
import { savedPipeRoutes } from "@/lib/takeoff/plan-traces/pipe-between";
import { readPipeProposals } from "../item-detail/readPipeProposals";

/** The ordinary poste entry can also retain an already applied pipe. Recover its evidence from the exact PDF copy. */
export function usePipeRetainProof(
  retain: HandMeasuresRetain | null | undefined,
  view: PlanTracesView | null,
  item: string,
  frame: HandMeasuresFrame | null,
  identity: string | null,
  page: number,
): HandMeasuresRetain | null | undefined {
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [identity, page]);
  if (
    !retain ||
    process.env.NEXT_PUBLIC_MERGEONE_PIPE_PROPOSALS !== "1" ||
    !frame?.drawnStrokes ||
    !frame.printedLabels ||
    frame.page !== page
  )
    return retain;
  const drawings = view?.pages
    .find((p) => p.page === page)
    ?.traces.filter(
      (t) => t.itemId === item && t.kind === "length" && t.origin === "drawing",
    );
  if (!drawings?.length) return retain;
  return {
    ...retain,
    onRetain: async (prefill) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      let note = prefill.note;
      try {
        const { routes } = await readPipeProposals(
          frame,
          {},
          controller.signal,
        );
        const labels = new Set<string>();
        for (const t of drawings) {
          const matches = savedPipeRoutes(routes, t.points, frame.size);
          if (matches.length === 1)
            for (const proof of matches[0].proof) labels.add(proof.text);
        }
        const key = labels.size && pipeSourceKey(view, item);
        if (key)
          note = pipeSourceNote(
            prefill.note,
            page,
            [...labels],
            await pipeSourceRef(key),
          );
      } catch {
        /* Without a verified label the existing measured note still describes the total. */
      }
      if (!controller.signal.aborted) retain.onRetain({ ...prefill, note });
    },
  };
}
