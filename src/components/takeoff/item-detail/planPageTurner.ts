"use client";

import { createContext, useContext } from "react";

type Target = { jobId: string; fileId: string; page: number };

/**
 * Turns the plan shown beside a list to a page of the copy a list's entry names (an ouvrage repéré: a reading's file and
 * page, no coordinates). `shows`: whether the plan shows that copy, read before the click, so an entry of another copy
 * opens its PDF at once, as before.
 */
export type PlanPageTurner = { shows: (target: Target) => boolean; turn: (target: Target) => void };

export const PlanPageTurnerContext = createContext<PlanPageTurner | null>(null);
export const usePlanPageTurner = () => useContext(PlanPageTurnerContext);
