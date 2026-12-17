"use client";

import { createContext, useContext, useLayoutEffect, type RefObject } from "react";
import type { ColumnKey } from "@/hooks/useColumnVisibility";

export const essentialColumns: ReadonlySet<ColumnKey> = new Set();
export type PublishedColumns = ReadonlySet<ColumnKey | "workshop">;
export const GridColumnContext = createContext<RefObject<PublishedColumns> | null>(null);

export function resolveEstimateViewportColumns(columns: ReadonlySet<ColumnKey>, compact: boolean) {
  return compact ? essentialColumns : columns;
}

export function useViewportColumns(columns: ReadonlySet<ColumnKey>, compact: boolean, showWorkshop: boolean) {
  const published = useContext(GridColumnContext);
  const visible = resolveEstimateViewportColumns(columns, compact);
  useLayoutEffect(() => {
    if (!published) return;
    published.current = showWorkshop ? new Set([...visible, "workshop" as const]) : visible;
    return () => { published.current = essentialColumns; };
  }, [published, visible, showWorkshop]);
  return visible;
}
