"use client";

import { createContext, useContext } from "react";

/**
 * The place, at the end of the « Préparer le métré » title, where the preparation says whether it is saved. The title
 * belongs to the affaire's zone and the save state to the preparation it renders: the zone provides the element, the
 * preparation portals its state there.
 */
export const PreparationHeaderSlot = createContext<HTMLElement | null>(null);

export function usePreparationHeaderSlot() {
  return useContext(PreparationHeaderSlot);
}
