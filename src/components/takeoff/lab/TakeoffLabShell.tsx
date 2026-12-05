"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";

import { errorMessage, labApi } from "@/components/takeoff/lab/lab-api";
import type { LabState } from "@/lib/takeoff/lab/contracts";

/**
 * Screens of the takeoff lab (TI-661), one link each in the lab's top row. A new
 * screen adds its route under /dashboard/admin/takeoff/lab and one entry here;
 * the shell, its access check and the top row (LabTop) stay shared. « Vecteurs »
 * (TI-662): layers and colours of a page, and its « classe de calque » task.
 */
export const LAB_VIEWS = [
  { href: "/dashboard/admin/takeoff/lab", label: "Essai" },
  { href: "/dashboard/admin/takeoff/lab/vectors", label: "Vecteurs" },
  { href: "/dashboard/admin/takeoff/lab/verdicts", label: "Verdicts" },
  { href: "/dashboard/admin/takeoff/lab/stats", label: "Stats" },
] as const;

type LabContextValue = { state: LabState; refresh: () => Promise<LabState | null>; refreshError: string | null };
const LabContext = createContext<LabContextValue | null>(null);

export function useTakeoffLab() {
  const value = useContext(LabContext);
  if (!value) throw new Error("useTakeoffLab must be used inside TakeoffLabShell.");
  return value;
}

/**
 * The lab's state, shared by its four screens. It draws no bar of its own: each screen puts the lab's top row
 * (LabTop) in its Workspace, so the top is one piece on the four screens.
 */
export function TakeoffLabShell({ initialState, children }: Readonly<{ initialState: LabState; children: React.ReactNode }>) {
  const [state, setState] = useState(initialState);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      const next = await labApi.state();
      setState(next);
      setRefreshError(null);
      return next;
    } catch (error) {
      setRefreshError(errorMessage(error));
      return null;
    }
  }, []);
  const value = useMemo(() => ({ state, refresh, refreshError }), [state, refresh, refreshError]);
  return (
    <LabContext.Provider value={value}>
      <div className="h-full min-h-0">{children}</div>
    </LabContext.Provider>
  );
}
