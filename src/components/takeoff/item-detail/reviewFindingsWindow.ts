"use client";

import { createContext, useContext, useMemo } from "react";

import type { WorkspacePanelControl } from "@/components/workspace";

/**
 * « Autres ouvrages repérés » laid as a window of the detail (from 64rem): the screen that lays it keeps its open state and
 * names it, so the button in the windows' rail opens and closes it. Without one the panel keeps its own fold.
 */
export type ReviewFindingsWindow = { id: string; control: WorkspacePanelControl };

export const ReviewFindingsWindowContext = createContext<ReviewFindingsWindow | null>(null);
export const useReviewFindingsWindow = () => useContext(ReviewFindingsWindowContext);

/**
 * The window as the screen that lays it gives it: the same object while its open state is the same (a new one at each
 * render drew the findings again at each step of the plan).
 */
export function useReviewFindingsWindowValue(id: string, control: WorkspacePanelControl): ReviewFindingsWindow {
  const { choice, frameFolded } = control;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the control's functions act on the same panel whatever the render
  return useMemo(() => ({ id, control }), [id, choice, frameFolded]);
}
