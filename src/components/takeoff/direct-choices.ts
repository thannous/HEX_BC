"use client";

import { createContext } from "react";

// Transient launch choices are not part of the shared preparation. They live only in this open affaire.
export type DirectSelection = { scope: string; revision: number | null; choices: Record<string, boolean> };
export const DirectChoices = createContext<{
  selection?: DirectSelection;
  rememberSelection: (selection: DirectSelection | undefined) => void;
} | null>(null);
