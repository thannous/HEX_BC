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
