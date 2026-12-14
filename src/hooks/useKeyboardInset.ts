"use client";

import { useSyncExternalStore } from "react";

/**
 * How much of the window's bottom the visual viewport leaves out, in pixels: the on-screen keyboard of a phone or a
 * tablet (or a pinch zoom panned away from the bottom). Zero without the Visual Viewport API.
 */
export function keyboardInset(): number {
  const viewport = window.visualViewport;
  if (!viewport) return 0;
  return Math.max(0, Math.round(window.innerHeight - viewport.offsetTop - viewport.height));
}

function subscribe(onChange: () => void) {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  viewport.addEventListener("resize", onChange);
  viewport.addEventListener("scroll", onChange);
  return () => {
    viewport.removeEventListener("resize", onChange);
    viewport.removeEventListener("scroll", onChange);
  };
}

/** Height still visible when the browser also pans to keep the focused input in view. */
export function useVisibleViewportHeight(): number {
  return useSyncExternalStore(subscribe, () => Math.floor(window.visualViewport?.height ?? window.innerHeight), () => 0);
}

/** The on-screen keyboard's height, followed as it opens and closes: what a part fixed to the bottom must rise by. */
export function useKeyboardInset(): number {
  return useSyncExternalStore(subscribe, keyboardInset, () => 0);
}
