"use client";

import { createContext, type RefObject } from "react";

export function findDesktopEstimateRow(itemId: string) {
  return document.querySelector<HTMLElement>(
    `[data-estimate-grid] [data-estimate-item-id="${CSS.escape(itemId)}"]`,
  );
}

/**
 * Shows a line of the draft in the grid and selects it. `focus: false` (TI-746): a move asked by an assistant's answer
 * leaves the keyboard where the member types; the member's own click takes it.
 */
export type LineFocus = (itemId: string, options?: { focus?: boolean }) => boolean;
/** The chip's « Lignes à chiffrer »: the grid filtered on the lines to price, and the first one shown (TI-746). */
export type LinesToPrice = (options: { focus: boolean }) => void;

/** The grid installs its existing showLine handler here when it is mounted. */
export const EstimateLineFocusContext = createContext<RefObject<LineFocus | null> | null>(null);
/** The grid installs here the chip's path to the lines to price, for the pricing round. */
export const EstimateLinesToPriceContext = createContext<RefObject<LinesToPrice | null> | null>(null);

export type GridSelection = {
  checked: readonly string[];
  selected: { id: string; label: string } | null;
};

export const GridSelectionContext = createContext<RefObject<GridSelection | null> | null>(null);
