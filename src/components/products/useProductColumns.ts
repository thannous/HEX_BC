"use client";

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";

import {
  defaultProductColumns,
  isDefaultProductColumns,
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
 * render and hydration use the default set; the stored choice applies right after.
 */
export function useProductColumns(): ProductColumnsState {
  const context = useOptionalUserContext();
  const key = context
    ? (context.profile?.id ? productColumnsStorageKey(context.profile.id, context.tenantId) : null)
    : productColumnsStorageKey();
  const stored = useSyncExternalStore(subscribe, () => readStored(key), () => null);
  // The choice made during this visit, kept when storage refuses it; tied to its key so a change of company
  // or person reads its own choice.
  const [chosen, setChosen] = useState<{ key: string | null; raw: string | null } | null>(null);
  const raw = chosen && chosen.key === key ? chosen.raw : stored;
  const visible = useMemo(() => parseProductColumns(raw), [raw]);

  const save = useCallback((next: ReadonlySet<ProductColumnId>) => {
    const nextRaw = serializeProductColumns(next);
    setChosen({ key, raw: nextRaw });
    writeStored(key, nextRaw);
  }, [key]);

  const toggle = useCallback((id: ProductColumnId) => {
    const next = new Set(visible);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    save(next);
  }, [save, visible]);

  const reset = useCallback(() => save(defaultProductColumns()), [save]);

  return { visible, isDefault: isDefaultProductColumns(visible), toggle, reset };
}
