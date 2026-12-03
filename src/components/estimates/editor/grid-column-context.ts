"use client";

import { createContext, useContext, useLayoutEffect, type RefObject } from "react";
import type { ColumnKey } from "@/hooks/useColumnVisibility";

export const essentialColumns: ReadonlySet<ColumnKey> = new Set();
export const GridColumnContext = createContext<RefObject<ReadonlySet<ColumnKey>> | null>(null);

export function resolveEstimateViewportColumns(columns: ReadonlySet<ColumnKey>, compact: boolean) {
  return compact ? essentialColumns : columns;
}

export function useViewportColumns(columns: ReadonlySet<ColumnKey>, compact: boolean) {
  const published = useContext(GridColumnContext);
  const visible = resolveEstimateViewportColumns(columns, compact);
  useLayoutEffect(() => {
    if (!published) return;
    published.current = visible;
    return () => { published.current = essentialColumns; };
  }, [published, visible]);
  return visible;
}
