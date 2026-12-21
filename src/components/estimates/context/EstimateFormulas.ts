"use client";

import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { useToast } from "@/components/feedback/toast-provider";
import { formulaFields, type FormulaField, parseMeasureFormula, parsePurchasePriceCents } from "@/lib/estimates/purchase-price-input";
import type { EditorEstimateItem } from "@/lib/estimates/editor-items";
import type { SupportedEstimateCurrency } from "@/lib/money";

const isPrice = (field: FormulaField) => field === "unit_price_ht_cents" || field === "imposed_pu_ht_cents";
export type FormulaCell = { item: EditorEstimateItem; field: FormulaField };

function decode(raw: string | null): Map<string, string> {
  const values = new Map<string, string>();
  if (raw) {
    try {
      for (const [key, value] of Object.entries(JSON.parse(raw))) {
        if (typeof value === "string" && value.startsWith("=") && value.length <= 256) values.set(key, value);
      }
    } catch { /* A damaged cache must never block the quote. */ }
  }
  return values;
}

// Only the numeric input is part of the estimate. Never reapply a browser's formula
// to a value changed by a supplier, an import, another editor or a different currency.
export function createFormulaStore(storageKey: string | null, currency: SupportedEstimateCurrency, warn: () => void) {
  const listeners = new Set<() => void>();
  const read = () => {
    try { return storageKey ? decode(localStorage.getItem(storageKey)) : new Map<string, string>(); }
    catch { return new Map<string, string>(); }
  };
  let values = read();
  let volatile = false;
  const key = (id: string, field: FormulaField) =>
    isPrice(field) ? `${id}:${field}:${currency}` : `${id}:${field}`;
  const notify = () => listeners.forEach(fn => fn());
  const flush = () => {
    if (storageKey && !volatile) {
      try {
        if (values.size) localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(values)));
        else localStorage.removeItem(storageKey);
      } catch { volatile = true; warn(); }
    }
    notify();
  };
  const lookup = (item: EditorEstimateItem, field: FormulaField) => {
    const raw = values.get(key(item.id, field));
    if (!raw || item[field] == null) return null;
    const result = isPrice(field)
      ? parsePurchasePriceCents(raw, currency)
      : parseMeasureFormula(raw, field.endsWith("_per_unit"));
    return result !== null && result === item[field] ? raw : null;
  };
  return {
    currency,
    lookup,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    observe() {
      if (!storageKey) return;
      const sync = (event: StorageEvent) => {
        if (event.key === storageKey || event.key === null) { values = read(); notify(); }
      };
      window.addEventListener("storage", sync);
      return () => window.removeEventListener("storage", sync);
    },
    write(entries: readonly { id: string; field: FormulaField; text: string }[]) {
      let changed = false;
      for (const { id, field, text } of entries) {
        const cell = key(id, field), raw = text.trim();
        if (raw.startsWith("=")) {
          if (values.get(cell) === raw) continue;
          values.set(cell, raw);
        } else if (!values.delete(cell)) continue;
        changed = true;
      }
      if (changed) flush();
    },
    resolveTemporaryIds(items: readonly EditorEstimateItem[]) {
      if (!values.size) return;
      let changed = false;
      for (const { id, _clientKey, _tempId } of items) {
        const former = _tempId ?? _clientKey;
        if (!former || !former.startsWith("tmp:") || id === former) continue;
        for (const field of formulaFields) {
          const from = key(former, field), target = key(id, field);
          const text = values.get(from);
          if (!text) continue;
          if (!values.has(target)) values.set(target, text);
          values.delete(from);
          changed = true;
        }
      }
      if (changed) flush();
    },
  };
}

export type FormulaStore = ReturnType<typeof createFormulaStore>;
export const FormulaContext = createContext<FormulaStore | null>(null);

export function useEstimateFormulas(versionId: string, currency: SupportedEstimateCurrency, items: readonly EditorEstimateItem[]) {
  const actor = useOptionalUserContext();
  const toast = useToast();
  const key = actor?.profile?.id && actor.tenantId && versionId
    ? `est-formulas:v1:${actor.tenantId}:${actor.profile.id}:${versionId}` : null;
  const store = useMemo(() => createFormulaStore(key, currency, () => toast.warning({
    title: "Stockage des formules indisponible",
    description: "Les calculs restent visibles jusqu’à la fermeture de cette page. Seuls les résultats sont enregistrés dans le devis.",
  })), [currency, key, toast]);
  useEffect(() => store.observe(), [store]);
  useEffect(() => { store.resolveTemporaryIds(items); }, [items, store]);
  return store;
}

const empty = () => null;
const ignore = () => () => {};
export function useCellFormula(cell?: FormulaCell) {
  const store = useContext(FormulaContext);
  const source = useSyncExternalStore(
    cell && store ? store.subscribe : ignore,
    () => cell && store ? store.lookup(cell.item, cell.field) : null,
    empty,
  );
  return { source, currency: store?.currency ?? "EUR", remember(text: string) {
    if (cell) store?.write([{ id: cell.item.id, field: cell.field, text }]);
  } };
}
