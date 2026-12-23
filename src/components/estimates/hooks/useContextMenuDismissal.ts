"use client";

import { useEffect } from "react";

/** Closes an open context menu on a press outside `selector`, a resize, a scroll or Escape. */
export function useContextMenuDismissal(menu: object | null, selector: string, close: () => void) {
  useEffect(() => {
    if (!menu) return;

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest(selector)) return;
      close();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      close();
    };

    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, { capture: true, passive: true });
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, { capture: true } as EventListenerOptions);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [close, menu, selector]);
}
