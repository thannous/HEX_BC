"use client";

import { createContext, useContext, useMemo } from "react";
import type { ColumnKey } from "@/hooks/useColumnVisibility";
import { useEstimatePreferenceKey, useEstimatePreferenceStorage } from "@/hooks/useEstimatePreferenceStorage";

export const gridViews = [
  { id: "compact", label: "Compacte", help: "Heures, type et coefficients. La majoration reste accessible sur la ligne." },
  { id: "essential", label: "Essentielle", help: "Les coefficients et la majoration se règlent dans les détails de la ligne." },
  { id: "detailed", label: "Détaillée", help: "Affiche toutes les colonnes de main-d’œuvre et les coefficients." },
] as const;

type View = typeof gridViews[number]["id"] | null;
const parse = (raw: string | null) => gridViews.find(entry => entry.id === raw)?.id ?? null;
const serialize = (view: View) => view;

export const GridViewContext = createContext<{
  view: View;
  select: (view: View) => void;
} | null>(null);

export function useGridView() {
  const control = useContext(GridViewContext);
  const view = control?.view ?? null;
  return { control, view, hideK: view === "essential", hideMajoration: view === "compact" || view === "essential" };
}

export function useGridViewPreference(versionId: string, columns: ReadonlySet<ColumnKey>, split: boolean) {
  const key = useEstimatePreferenceKey("est-grid-view:" + versionId);
  const [view, select] = useEstimatePreferenceStorage<View>(key, parse, serialize);
  const control = useMemo(() => ({ view, select }), [view, select]);
  const visible = useMemo(() => {
    if (!view && !split) return columns;
    // Keep supplier, cost and margin preferences independent of the input layout.
    const result = new Set(columns);
    result.add("supply_type");
    result.add("labor_role");
    for (const column of ["k_fo", "k_mo"] as const) {
      if (view === "essential") result.delete(column);
      else result.add(column);
    }
    if (view === "compact" || view === "essential") result.delete("h_mo_majoration");
    else result.add("h_mo_majoration");
    return result;
  }, [columns, split, view]);
  return { control, visible };
}
