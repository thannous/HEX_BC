"use client";

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";

import {
  defaultColumns,
  isDefaultColumns,
  parseColumns,
  serializeColumns,
  type TableColumnsConfig,
} from "@/components/data-table/table-columns";
import { useOptionalUserContext } from "@/lib/auth/user-context";

export type TableColumnsState<Id extends string> = {
  /** The optional columns shown, fixed ones aside. */
  visible: ReadonlySet<Id>;
  isDefault: boolean;
  toggle: (id: Id) => void;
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
 * The columns one person chose for a table in the active company, kept in their browser. An identified session
 * without a profile id reads and writes nothing, so it never shows another person's choice. The server render and
 * hydration use the default set; the stored choice applies right after. Without a current choice, a legacy choice is
 * read through `config.legacy.migrate`; the next save stores the current version and forgets the legacy one.
 */
export function useTableColumns<Id extends string>(config: TableColumnsConfig<Id>): TableColumnsState<Id> {
  const context = useOptionalUserContext();
  const scoped = (build: (profileId?: string, tenantId?: string | null) => string) =>
    context ? (context.profile?.id ? build(context.profile.id, context.tenantId) : null) : build();
  const key = scoped(config.storageKey);
  const legacyKey = config.legacy ? scoped(config.legacy.storageKey) : null;
  const stored = useSyncExternalStore(subscribe, () => readStored(key), () => null);
  const legacy = useSyncExternalStore(subscribe, () => (stored === null ? readStored(legacyKey) : null), () => null);
  // The choice made during this visit, kept when storage refuses it; tied to its key so a change of company
  // or person reads its own choice.
  const [chosen, setChosen] = useState<{ key: string | null; raw: string | null } | null>(null);
  const chosenHere = chosen !== null && chosen.key === key;
  const raw = chosenHere ? chosen.raw : stored;
  const fromLegacy = !chosenHere && raw === null && legacy !== null && config.legacy !== undefined;
  const visible = useMemo(
    () => (fromLegacy && config.legacy ? config.legacy.migrate(legacy) : parseColumns(config, raw)),
    [config, fromLegacy, legacy, raw],
  );

  const save = useCallback((next: ReadonlySet<Id>) => {
    const nextRaw = serializeColumns(config, next);
    setChosen({ key, raw: nextRaw });
    writeStored(key, nextRaw);
    writeStored(legacyKey, null);
  }, [config, key, legacyKey]);

  const toggle = useCallback((id: Id) => {
    const next = new Set(visible);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    save(next);
  }, [save, visible]);

  const reset = useCallback(() => save(defaultColumns(config)), [config, save]);

  return { visible, isDefault: isDefaultColumns(config, visible), toggle, reset };
}
