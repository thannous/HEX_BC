"use client";

import { createContext, useContext } from "react";

/** The sections (nav ids) the user's navigation holds, given by the shell; null outside it. */
const ShellSectionsContext = createContext<ReadonlySet<string> | null>(null);

export const ShellSectionsProvider = ShellSectionsContext.Provider;

/** Whether the user's navigation holds this section. Outside the shell nothing is hidden. */
export function useHasShellSection(section: string | undefined) {
  const sections = useContext(ShellSectionsContext);
  return !section || !sections || sections.has(section);
}
