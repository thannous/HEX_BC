"use client";

import { useCallback, useSyncExternalStore } from "react";

import { useOptionalUserContext } from "@/lib/auth/user-context";

/**
 * How tall a row of a data table is (« Compacte / Confortable »), kept in the person's browser for the active
 * company and for one table: « Compacte », one line per row (the default), or « Confortable », the stacked cells.
 */
export type TableDensity = "compact" | "comfortable";

export const DEFAULT_TABLE_DENSITY: TableDensity = "compact";

/** The key of one person's choice in one company for one table (`products`, `supplier-prices`). */
export function tableDensityKey(tableId: string, userId: string | null | undefined, tenantId: string | null | undefined) {
  return `mergeone:${tableId}-table-density:v1:${userId || "guest"}:${tenantId || "none"}`;
}

function parse(raw: string | null): TableDensity {
  return raw === "compact" || raw === "comfortable" ? raw : DEFAULT_TABLE_DENSITY;
}

/** A choice that storage refused, kept for the life of the page. */
const memory = new Map<string, TableDensity>();
const listeners = new Set<() => void>();

export function readTableDensity(key: string): TableDensity {
  if (typeof window === "undefined") return DEFAULT_TABLE_DENSITY;
  try {
    return parse(window.localStorage.getItem(key));
  } catch {
    // Storage blocked (private window, site data refused): the default rows.
    return DEFAULT_TABLE_DENSITY;
  }
}

export function writeTableDensity(key: string, density: TableDensity) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, density);
    memory.delete(key);
  } catch {
    // Full or blocked storage: the choice holds until the page is left.
    memory.set(key, density);
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** The density of one table for the signed-in person and active company, and its setter. */
export function useTableDensity(tableId: string) {
  const profile = useOptionalUserContext()?.profile;
  const key = tableDensityKey(tableId, profile?.id, profile?.tenant_id);
  const density = useSyncExternalStore(
    subscribe,
    () => memory.get(key) ?? readTableDensity(key),
    // The server renders the default rows; the stored choice applies once the page is hydrated.
    () => DEFAULT_TABLE_DENSITY,
  );
  const setDensity = useCallback((next: TableDensity) => writeTableDensity(key, next), [key]);
  return [density, setDensity] as const;
}
