"use client";

import { useEffect, type RefObject } from "react";

/**
 * The header gives its height back to the work: scrolling the page down hides it, scrolling up brings it back.
 * It also returns at the top of the page, on a new page and when the keyboard reaches it, and it stays while it
 * is in use: the keyboard's focus inside, or one of its menus open. A click leaves its button focused without
 * anyone being there, and the sidebar's or the assistant's button is expanded for as long as its panel stands:
 * neither holds the header. The page must travel half the header's height one way for that to count: a trembling
 * wheel is not a decision. A tool screen never scrolls the page, so it keeps its header.
 *
 * The scroll writes `data-header="hidden"` on the shell itself: the styles follow it (tokens.css, the shell's
 * module), and nothing renders again for a header that comes and goes.
 */
export function useHeaderHiddenOnScroll(shell: RefObject<HTMLElement | null>, header: RefObject<HTMLElement | null>, page: string): void {
  useEffect(() => {
    const root = shell.current;
    const bar = header.current;
    if (!root || !bar) return;
    const show = () => root.removeAttribute("data-header");
    let last = Math.max(0, window.scrollY);
    // Where the scroll last changed direction: the travel is counted from there.
    let turned = last;
    let down = false;
    const inUse = () => bar.querySelector(":focus-visible, [aria-haspopup][aria-expanded='true']") !== null;
    const follow = () => {
      // Under zero is the rubber band of a touch screen, not a way up.
      const y = Math.max(0, window.scrollY);
      if (y === last) return;
      if (y > last !== down) {
        down = y > last;
        turned = last;
      }
      last = y;
      const size = bar.offsetHeight;
      // The header's own place at the top of the page is on screen: empty, it would be a hole.
      if (y <= size) show();
      else if (Math.abs(y - turned) < size / 2) return;
      else if (!down) show();
      else if (!inUse()) root.setAttribute("data-header", "hidden");
    };
    window.addEventListener("scroll", follow, { passive: true });
    bar.addEventListener("focusin", show);
    return () => {
      window.removeEventListener("scroll", follow);
      bar.removeEventListener("focusin", show);
      // The page changes: the next one starts with its header, and so does this one when the member comes back.
      show();
    };
  }, [shell, header, page]);
}
