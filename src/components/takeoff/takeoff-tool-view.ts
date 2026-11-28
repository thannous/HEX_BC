"use client";

import { createContext, useContext, useEffect } from "react";

import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";

export const TAKEOFF_TOOL_NOT_FOUND = "Ce poste est introuvable dans la liste de l’affaire.";
export const TAKEOFF_TOOL_TABLE_FAILURE = "Impossible de lire les postes du métré.";

export const UNKNOWN_ITEM_STATE = "État inconnu";
export const READING_ITEM_STATE = "Relecture en cours…";

export type TakeoffToolPlanIdentity = { itemId: string; planRequest: string; page: number; documentKey: string | null };
export type TakeoffToolRow = { line: ItemTableResponseLine } | { itemId: string; label: string; etat: string };
export type TakeoffToolDecision = { shown: true } | { shown: false; pending: boolean; message: string };

export type TakeoffToolViews = {
  table: { query: string } & ({ page: { total: number; lines: TakeoffToolRow[] } } | { error: unknown });
  detail: { query: string } & ({
    line: ItemTableResponseLine; planName: string | null; planIdentity: TakeoffToolPlanIdentity; decision: TakeoffToolDecision;
  } | { error: string });
  plan: { query: string; identity: TakeoffToolPlanIdentity; name: string | null; painted: boolean; unavailable: string | null };
};

export function createTakeoffToolViewStore() {
  const changes = new EventTarget();
  const views: Partial<TakeoffToolViews> = {};
  return {
    read: () => views,
    publish<K extends keyof TakeoffToolViews>(key: K, view: TakeoffToolViews[K]) {
      views[key] = view;
      changes.dispatchEvent(new Event("change"));
      return () => {
        if (views[key] !== view) return;
        delete views[key];
        changes.dispatchEvent(new Event("change"));
      };
    },
    // Subscribe until the rendered screen matches, the call is cancelled, or its deadline expires.
    wait<T>(read: () => T | undefined, signal: AbortSignal): Promise<T | undefined> {
      return new Promise((resolve) => {
        const check = () => {
          const value = signal.aborted ? undefined : read();
          if (value === undefined && !signal.aborted) return;
          changes.removeEventListener("change", changed);
          signal.removeEventListener("abort", check);
          resolve(value);
        };
        // A detail and its plan publish separately during the same React commit.
        const changed = () => queueMicrotask(check);
        changes.addEventListener("change", changed);
        signal.addEventListener("abort", check, { once: true });
        check();
      });
    },
  };
}

export const TakeoffToolViewContext = createContext<ReturnType<typeof createTakeoffToolViewStore> | null>(null);

export function useTakeoffToolView<K extends keyof TakeoffToolViews>(key: K, view: TakeoffToolViews[K] | null) {
  const store = useContext(TakeoffToolViewContext);
  useEffect(() => {
    if (store && view) return store.publish(key, view);
  }, [store, key, view]);
}
