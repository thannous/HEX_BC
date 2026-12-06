"use client";

import { createContext, use, useEffect, type Dispatch, type SetStateAction } from "react";

/**
 * Around the takeoff page (TakeoffActivityCenter): how many parts streamed into it hold the page's one ink, such as the
 * list of items while no list is saved. The page then steps its own next action back to outline. Its value is the
 * stable setter of the page's count, so a claim that arrives after hydration re-renders the page, never a part still
 * streaming in.
 */
export const TakeoffPageStepClaims = createContext<Dispatch<SetStateAction<number>> | null>(null);

/** Rendered by a part that holds the page's next step, while it holds it. Outside the takeoff page it does nothing. */
export function ClaimTakeoffPageStep() {
  const setClaims = use(TakeoffPageStepClaims);
  useEffect(() => {
    if (!setClaims) return;
    setClaims((count) => count + 1);
    return () => setClaims((count) => count - 1);
  }, [setClaims]);
  return null;
}
