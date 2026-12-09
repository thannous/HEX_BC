"use client";

import { useEffect, useRef } from "react";

/** The reader a search reads (`data-plan-search-scope`) and the search's own panel (`data-plan-search`). */
const PLAN_SEARCH_SCOPE = "[data-plan-search-scope], [data-plan-search]";

const insidePlan = (node: EventTarget | null) => node instanceof Element && node.closest(PLAN_SEARCH_SCOPE) !== null;

/**
 * Whether Ctrl+F / ⌘+F, pressed on `target`, is meant for the plan: the focus is in the reader or in the search's panel,
 * or nothing holds the focus (the plan's canvas takes none) and the member's last press was on the plan. Anywhere
 * else (the list of postes, a form, the page's header) the browser's own search stays the member's.
 */
export function planSearchShortcutTarget(target: EventTarget | null, lastPress: EventTarget | null) {
  if (insidePlan(target)) return true;
  const nothingFocused = !(target instanceof Element) || target === document.body || target === document.documentElement;
  return nothingFocused && insidePlan(lastPress);
}

const isFindShortcut = (event: KeyboardEvent) =>
  (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f";

/** Ctrl+F / ⌘+F opens the plan's search instead of the browser's, only where the plan is the member's (above). */
export function usePlanSearchShortcut(enabled: boolean, onShortcut: () => void) {
  const latest = useRef(onShortcut);
  useEffect(() => { latest.current = onShortcut; });
  useEffect(() => {
    if (!enabled) return;
    let lastPress: EventTarget | null = null;
    const onPress = (event: PointerEvent) => { lastPress = event.target; };
    const onKey = (event: KeyboardEvent) => {
      if (!isFindShortcut(event) || !planSearchShortcutTarget(event.target, lastPress)) return;
      event.preventDefault();
      latest.current();
    };
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [enabled]);
}
