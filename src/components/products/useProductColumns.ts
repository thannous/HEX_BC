"use client";

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";

import {
  defaultProductColumns,
  isDefaultProductColumns,
  legacyProductColumnsStorageKey,
  migrateLegacyProductColumns,
  parseProductColumns,
  productColumnsStorageKey,
  serializeProductColumns,
  type ProductColumnId,
} from "@/components/products/product-columns";
import { useOptionalUserContext } from "@/lib/auth/user-context";

export type ProductColumnsState = {
  /** The optional columns shown, Référence and Désignation aside. */
  visible: ReadonlySet<ProductColumnId>;
  isDefault: boolean;
  toggle: (id: ProductColumnId) => void;
  reset: () => void;
};

function readStored(key: string | null) {
  if (!key) return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    // Blocked storage: the default columns.
    return null;
  }
}

function writeStored(key: string | null, raw: string | null) {
  if (!key) return;
  try {
    if (raw === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, raw);
  } catch {
    // Full or blocked storage: the choice holds for this visit only.
  }
}

function subscribe(onChange: () => void) {
  // Another tab of the same person changed the choice.
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

/**
 * The columns one person chose for the products table in the active company, kept in their browser. An identified
 * session without a profile id reads and writes nothing, so it never shows another person's choice. The server
 * render and hydration use the default set; the stored choice applies right after. Without a current (v2) choice,
 * a v1 choice is read through migrateLegacyProductColumns; the next save stores v2 and forgets v1.
 */
export function useProductColumns(): ProductColumnsState {
  const context = useOptionalUserContext();
  const key = context
    ? (context.profile?.id ? productColumnsStorageKey(context.profile.id, context.tenantId) : null)
    : productColumnsStorageKey();
  const legacyKey = context
    ? (context.profile?.id ? legacyProductColumnsStorageKey(context.profile.id, context.tenantId) : null)
    : legacyProductColumnsStorageKey();
  const stored = useSyncExternalStore(subscribe, () => readStored(key), () => null);
  const legacy = useSyncExternalStore(subscribe, () => (stored === null ? readStored(legacyKey) : null), () => null);
  // The choice made during this visit, kept when storage refuses it; tied to its key so a change of company
  // or person reads its own choice.
  const [chosen, setChosen] = useState<{ key: string | null; raw: string | null } | null>(null);
  const chosenHere = chosen !== null && chosen.key === key;
  const raw = chosenHere ? chosen.raw : stored;
  const fromLegacy = !chosenHere && raw === null && legacy !== null;
  const visible = useMemo(
    () => (fromLegacy ? migrateLegacyProductColumns(legacy) : parseProductColumns(raw)),
    [fromLegacy, legacy, raw],
  );

  const save = useCallback((next: ReadonlySet<ProductColumnId>) => {
    const nextRaw = serializeProductColumns(next);
    setChosen({ key, raw: nextRaw });
    writeStored(key, nextRaw);
    writeStored(legacyKey, null);
  }, [key, legacyKey]);

  const toggle = useCallback((id: ProductColumnId) => {
    const next = new Set(visible);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    save(next);
  }, [save, visible]);

  const reset = useCallback(() => save(defaultProductColumns()), [save]);

  return { visible, isDefault: isDefaultProductColumns(visible), toggle, reset };
}
