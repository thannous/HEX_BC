"use client";

import { useSyncExternalStore } from "react";

const MOBILE_VIEWPORT_QUERY = "(max-width: 767px)";
// In rem, like the CSS breakpoints it mirrors (Tailwind xl, the shell sidebar): they agree at any root font size.
const WIDE_VIEWPORT_QUERY = "(width >= 80rem)";

function createMediaQueryStore(query: string) {
  return {
    getSnapshot: () => window.matchMedia(query).matches,
    subscribe: (onStoreChange: () => void) => {
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onStoreChange);
      return () => mql.removeEventListener("change", onStoreChange);
    },
  };
}

function getServerSnapshot(): boolean {
  return false;
}

const mobileViewportStore = createMediaQueryStore(MOBILE_VIEWPORT_QUERY);
// The estimate grid keeps its desktop layout on wide tablets and ordinary laptop windows.
const compactEstimateStore = createMediaQueryStore([
  MOBILE_VIEWPORT_QUERY,
  "(max-width: 1023px) and (pointer: coarse)",
  "(max-width: 1023px) and (orientation: portrait)",
  "(max-width: 1023px) and (max-height: 520px)",
].join(", "));

export function useCompactEstimateViewport(): boolean {
  return useSyncExternalStore(compactEstimateStore.subscribe, compactEstimateStore.getSnapshot, getServerSnapshot);
}

const wideViewportStore = createMediaQueryStore(WIDE_VIEWPORT_QUERY);

export function useIsMobileViewport(): boolean {
  return useSyncExternalStore(
    mobileViewportStore.subscribe,
    mobileViewportStore.getSnapshot,
    getServerSnapshot,
  );
}

export function useIsWideViewport(): boolean {
  return useSyncExternalStore(
    wideViewportStore.subscribe,
    wideViewportStore.getSnapshot,
    getServerSnapshot,
  );
}

// Where the shell and the tool frame turn their side parts into sheets and bars (the shell's 64rem).
const NARROW_VIEWPORT_QUERY = "(width < 64rem)";
const narrowViewportStore = createMediaQueryStore(NARROW_VIEWPORT_QUERY);

/** Whether the window is narrower than 64rem; false on the server. */
export function useIsNarrowViewport(): boolean {
  return useSyncExternalStore(
    narrowViewportStore.subscribe,
    narrowViewportStore.getSnapshot,
    getServerSnapshot,
  );
}
