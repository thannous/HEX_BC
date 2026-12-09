"use client";

import { useCallback, useSyncExternalStore } from "react";

import { useOptionalUserContext } from "@/lib/auth/user-context";

/**
 * How tall a row of the products table is, kept in the person's browser for the active company: « Compacte », one
 * line per article (the default, 2 500 imported articles read at a glance), or « Confortable », the stacked cells
 * with the price source, the review link and the supplier tariff each on its own line.
 */
export type ProductsTableDensity = "compact" | "comfortable";

export const DEFAULT_PRODUCTS_TABLE_DENSITY: ProductsTableDensity = "compact";

const KEY = "mergeone:products-table-density:v1";

export function productsTableDensityKey(userId: string | null | undefined, tenantId: string | null | undefined) {
  return `${KEY}:${userId || "guest"}:${tenantId || "none"}`;
}

function parse(raw: string | null): ProductsTableDensity {
  return raw === "compact" || raw === "comfortable" ? raw : DEFAULT_PRODUCTS_TABLE_DENSITY;
}

export function readProductsTableDensity(key: string): ProductsTableDensity {
  if (typeof window === "undefined") return DEFAULT_PRODUCTS_TABLE_DENSITY;
  try {
    return parse(window.localStorage.getItem(key));
  } catch {
    // Storage blocked (private window, site data refused): the default rows.
    return DEFAULT_PRODUCTS_TABLE_DENSITY;
  }
}

const listeners = new Set<() => void>();

export function writeProductsTableDensity(key: string, density: ProductsTableDensity) {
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

/** A choice that storage refused, kept for the life of the page. */
const memory = new Map<string, ProductsTableDensity>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** The density of the products table for the signed-in person and active company, and its setter. */
export function useProductsTableDensity() {
  const profile = useOptionalUserContext()?.profile;
  const key = productsTableDensityKey(profile?.id, profile?.tenant_id);
  const density = useSyncExternalStore(
    subscribe,
    () => memory.get(key) ?? readProductsTableDensity(key),
    // The server renders the default rows; the stored choice applies once the page is hydrated.
    () => DEFAULT_PRODUCTS_TABLE_DENSITY,
  );
  const setDensity = useCallback((next: ProductsTableDensity) => writeProductsTableDensity(key, next), [key]);
  return [density, setDensity] as const;
}
