"use client";

import { createContext, useContext } from "react";

import type { WorkspacePanelControl } from "@/components/workspace";

/**
 * « Autres ouvrages repérés » laid as a window of the detail (from 64rem): the screen that lays it keeps its open state and
 * names it, so the button in the windows' rail opens and closes it. Without one the panel keeps its own fold.
 */
export type ReviewFindingsWindow = { id: string; control: WorkspacePanelControl };

export const ReviewFindingsWindowContext = createContext<ReviewFindingsWindow | null>(null);
export const useReviewFindingsWindow = () => useContext(ReviewFindingsWindowContext);
