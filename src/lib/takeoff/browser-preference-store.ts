/** The browser's local storage, or null on the server or when the browser refuses it. */
export function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The readers of the entries under one prefix: `notify` tells this page's readers of a change, `subscribe` (for
 * useSyncExternalStore) hears this page's changes and another tab's through the storage event.
 */
export function createPrefixedStore(prefix: string) {
  const listeners = new Set<() => void>();
  return {
    notify() {
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      const onStorage = (event: StorageEvent) => {
        if (event.key === null || event.key.startsWith(prefix)) listener();
      };
      if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(listener);
        if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
      };
    },
  };
}

/** A per-member JSON preference, kept in memory when the browser refuses storage. */
export function createViewerPreference<T extends object>(
  prefix: string,
  fallback: T,
  decode: (record: Record<string, unknown>) => T,
) {
  const { subscribe, notify } = createPrefixedStore(prefix);
  const inPage = new Map<string, T>();
  // useSyncExternalStore needs the same object on repeated reads of the same text.
  const parsed = new Map<string, T>();

  function key(viewer: { tenantId?: string | null; userId?: string | null }) {
    return prefix + (viewer.tenantId && viewer.userId ? JSON.stringify([viewer.tenantId, viewer.userId]) : "device");
  }

  function read(key: string): T {
    const kept = inPage.get(key);
    if (kept) return kept;
    let text: string | null;
    try {
      text = browserStorage()?.getItem(key) ?? null;
    } catch {
      return fallback;
    }
    if (text === null) return fallback;
    const known = parsed.get(text);
    if (known) return known;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = null;
    }
    const value = decode(raw && typeof raw === "object" ? raw as Record<string, unknown> : {});
    parsed.set(text, value);
    return value;
  }

  // Removing the entry lets future defaults apply. A tool reset can still keep the chosen style in memory.
  function write(key: string, value: T | null, onFailure = value) {
    try {
      const storage = browserStorage();
      if (!storage) throw new Error("no storage");
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify(value));
      inPage.delete(key);
    } catch {
      if (onFailure === null) inPage.delete(key);
      else inPage.set(key, onFailure);
    }
    notify();
  }
  return { key, read, write, subscribe };
}
