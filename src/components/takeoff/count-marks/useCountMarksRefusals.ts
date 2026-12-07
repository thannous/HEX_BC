"use client";

import { useCallback, useLayoutEffect, useRef } from "react";

import { isReadRefusal } from "@/components/takeoff/count-marks/countMarksReads";
import { isRightRefusal, type Completion } from "@/components/takeoff/item-detail/useCompletions";

/**
 * How the counted marks' scope meets a refused read or command: a refusal of the member's right withdraws the marks and
 * the screen that owns them, a refusal for an answer gone the marks alone, at once or once what started it ends.
 */
export function useCountMarksRefusals({ withdraw, onRefused }: {
  /** Withdraws the layer, the list and the history of the marks. */
  withdraw: () => void;
  onRefused?: (caught: unknown) => boolean;
}) {
  // A refusal of the member's right withdraws the marks and the screen that owns them (the detail), with its data and
  // its decisions: never the marks alone.
  const onRefusedRef = useRef(onRefused);
  useLayoutEffect(() => {
    onRefusedRef.current = onRefused;
  });
  const withdrawForRight = useCallback((error: unknown) => {
    withdraw();
    onRefusedRef.current?.(error);
  }, [withdraw]);
  const refuse = useCallback((error: unknown) => {
    if (!isReadRefusal(error)) return false;
    if (isRightRefusal(error)) withdrawForRight(error);
    else withdraw();
    return true;
  }, [withdraw, withdrawForRight]);
  /**
   * A refused read or command that ended later: a refusal of the member's right (401, 403) withdraws the marks at once
   * while this is still the screen that started it, whatever answer is shown now; a refusal for an answer gone (404)
   * only while that answer is shown. Either is then settled (a refusal for a previous screen stays discarded); any
   * other failure is the caller's, told only while what started it is shown.
   */
  const refusedBy = useCallback((error: unknown, done: Completion) => {
    if (isRightRefusal(error)) {
      if (done.ownScreen()) withdrawForRight(error);
      return true;
    }
    if (!isReadRefusal(error)) return false;
    if (done.current()) withdraw();
    return true;
  }, [withdraw, withdrawForRight]);
  return { withdrawForRight, refuse, refusedBy };
}
