"use client";

import { useEffect, useRef } from "react";

/**
 * Calls `refresh` every `intervalMs` while the tab is visible, never while it is hidden, and at once when the tab
 * becomes visible again after a full interval without refresh.
 */
export function useRefreshWhileVisible(refresh: () => void, intervalMs: number) {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  }, [refresh]);

  useEffect(() => {
    let last = Date.now();
    let timer: ReturnType<typeof setInterval> | undefined;
    const run = () => {
      last = Date.now();
      latest.current();
    };
    const start = () => {
      clearInterval(timer);
      timer = setInterval(run, intervalMs);
    };
    function onVisibilityChange() {
      clearInterval(timer);
      if (document.visibilityState !== "visible") return;
      if (Date.now() - last >= intervalMs) run();
      start();
    }
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [intervalMs]);
}
