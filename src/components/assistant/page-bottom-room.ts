"use client";

import { useEffect, type RefObject } from "react";

/** Marks what a page keeps stuck to its bottom edge (a sticky action bar, the estimate's totals): the assistant floats above it. */
export const PAGE_BOTTOM_BAND_ATTRIBUTE = "data-page-bottom-band";

const GAP = 8;

/**
 * How far above the window's bottom edge the assistant must float to clear the page's bottom band: the band's top while
 * it is stuck to the bottom, or still near it at the end of the page; zero without one.
 */
export function bottomBandTop(root: ParentNode = document): number {
  const bottom = window.innerHeight;
  let top = 0;
  for (const band of root.querySelectorAll<HTMLElement>(`[${PAGE_BOTTOM_BAND_ATTRIBUTE}]`)) {
    const box = band.getBoundingClientRect();
    if (box.height === 0 || box.top >= bottom || box.bottom <= bottom - 2 * box.height) continue;
    top = Math.max(top, Math.ceil(bottom - box.top));
  }
  return top;
}

/**
 * Where the assistant floats over a page (everywhere but a tool screen's canvas), the page keeps it clear: the room for
 * it under the page's last line is constant (`--assistant-page-end-room`, laid by the stylesheet), so opening or folding
 * moves nothing. Here, on the root, two lengths follow the page as it scrolls:
 * - `--assistant-band-top`: the top of the page's bottom band, which the pill and the panel float above;
 * - `--assistant-scroll-room`: what the pill or the open panel covers, so that what the browser brings into view (a line
 *   the assistant shows, a field reached by the keyboard) stops above it.
 */
export function usePageBottomRoom(floating: boolean, open: boolean, pill: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>, pathname: string) {
  useEffect(() => {
    if (!floating) return;
    const root = document.documentElement;
    let frame = 0;
    const measure = () => {
      frame = 0;
      root.style.setProperty("--assistant-band-top", `${bottomBandTop()}px`);
      const shown = open ? panel.current : pill.current;
      const height = shown && !shown.closest("[hidden]") ? shown.getBoundingClientRect().height : 0;
      root.style.setProperty("--assistant-scroll-room", height > 0 ? `${Math.ceil(height) + GAP}px` : "0px");
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    const sizes = new ResizeObserver(schedule);
    for (const element of [pill.current, panel.current, document.getElementById("dashboard-main-content")]) {
      if (element) sizes.observe(element);
    }
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      root.style.removeProperty("--assistant-band-top");
      root.style.removeProperty("--assistant-scroll-room");
    };
  }, [floating, open, pill, panel, pathname]);
}
