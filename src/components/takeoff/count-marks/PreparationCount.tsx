"use client";

import { useLayoutEffect, useRef } from "react";
import { isDrawnCountMark } from "@/lib/takeoff/count-marks-view";
import type { PreparationCountMark } from "../preparation-atelier";
import { useCountMarks } from "./CountMarksScope";

export function usePreparationCount(initial: PreparationCountMark | undefined,
  target: { owner: string; itemId: string; answerId: string; page: number } | null) {
  const address = target && JSON.stringify([target.owner, target.itemId, target.answerId, target.page]);
  const selection = useRef<{ pending?: PreparationCountMark; selected?: PreparationCountMark }>({ pending: initial });
  // A different sheet or leaving count mode cancels even a read still in flight.
  useLayoutEffect(() => {
    if (selection.current.pending?.address !== address) selection.current.pending = undefined;
  }, [address]);
  return { address, selection };
}

export type CountPosition = ReturnType<typeof usePreparationCount>;

/** Only the last saved manual mark, never a draft, tool or list index. */
export function PreparationCount({ position: { address, selection } }: { position: CountPosition }) {
  const { status, loaded, shown, activeId, mode, select, answer, draft } = useCountMarks()!;
  const idle = mode.kind === "idle" && !draft?.entries.length;
  useLayoutEffect(() => {
    const state = selection.current;
    if (!address || status !== "ready" || !loaded) return;
    const { viewerId, geometry } = loaded.view;
    const source = JSON.stringify([viewerId, answer?.jobId, loaded.answerId, loaded.page,
      geometry?.plan_file_id, geometry?.plan_generation]);
    const available = (id: string) => shown.some(mark => mark.markId === id && mark.origin === "manual"
      && mark.mark && !mark.unsaved && isDrawnCountMark(mark));
    const pending = state.pending;
    if (pending) {
      const match = pending.address === address && pending.source === source && !activeId && idle;
      const found = match && available(pending.markId);
      // A large page may need the user's next lot. Never fetch extra pages or select a neighbour.
      if (match && !found && loaded.nextAfter) return;
      state.pending = undefined;
      if (found) select(pending.markId, { centre: false });
    }
    state.selected = activeId && available(activeId) ? { address, source, markId: activeId } : undefined;
    return () => { state.selected = undefined; };
  }, [address, selection, status, loaded, answer?.jobId, activeId, idle, select, shown]);
  return null;
}
