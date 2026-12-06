"use client";

import { useEffect, type RefObject } from "react";

/** Marks what a page keeps stuck to its bottom edge (a sticky action bar, the estimate's totals): the assistant floats above it. */
export const PAGE_BOTTOM_BAND_ATTRIBUTE = "data-page-bottom-band";

const GAP = 8;

/** The bands of the page that stick to its bottom: shown (none kept mounted under `hidden`), and sticky now. */
export function stickyBottomBands(root: ParentNode = document): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(`[${PAGE_BOTTOM_BAND_ATTRIBUTE}]`)]
    .filter((band) => band.closest("[hidden]") === null && getComputedStyle(band).position === "sticky");
}

/**
 * How far above the window's bottom edge the assistant must float to clear the page's bottom band: the band's top while
 * it is stuck to the bottom, or still near it at the end of the page; zero without one.
 */
export function bottomBandTop(bands: readonly HTMLElement[]): number {
  const bottom = window.innerHeight;
  let top = 0;
  for (const band of bands) {
    const box = band.getBoundingClientRect();
    if (box.height === 0 || box.top >= bottom || box.bottom <= bottom - 2 * box.height) continue;
    top = Math.max(top, Math.ceil(bottom - box.top));
  }
  return top;
}

/** What the assistant covers at the page's bottom, as the page keeps room for it: never more than `cap`. */
export function assistantRoom({ open, wide, panel, pill, cap }: {
  open: boolean; wide: boolean; panel: number; pill: number; cap: number;
}): number {
  const covered = open ? panel : wide ? pill : 0;
  return covered > 0 ? Math.min(Math.ceil(covered) + GAP, cap) : 0;
}

/** A length of a custom property in pixels (`17rem`, `272px`). */
function pixels(element: Element, property: string) {
  const value = getComputedStyle(element).getPropertyValue(property).trim();
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return (Number.parseFloat(value) || 0) * (value.endsWith("rem") ? rem : 1);
}

/**
 * Where the assistant floats over a page, the page keeps room for it under its last line (assistant.css): what it
 * covers now, the pill folded or the panel open, never more than the panel opened on one question, so an unfolded
 * conversation covers the page and pushes nothing. That one length, `--assistant-room` on the root, is the page end's
 * padding (or the room before its bottom band) and the scroll padding's share of the assistant. It is written only when
 * it changes. From 64rem the pill and the panel also float above a band stuck to the page's bottom: only while the page
 * holds one is the scroll followed, and the band's top is written on the floating parts (`anchors`) alone.
 */
export function usePageBottomRoom({ enabled, open, wide, pill, panel, anchors, pathname }: {
  enabled: boolean; open: boolean;
  /** From 64rem: the pill shows, and a band can be floated above. */
  wide: boolean;
  pill: RefObject<HTMLElement | null>; panel: RefObject<HTMLElement | null>;
  anchors: readonly RefObject<HTMLElement | null>[];
  pathname: string;
}) {
  useEffect(() => {
    const root = document.documentElement;
    if (!enabled) return;
    let written = "";
    const measure = () => {
      const height = (element: HTMLElement | null) => element && !element.closest("[hidden]") ? element.getBoundingClientRect().height : 0;
      const room = `${assistantRoom({ open, wide, panel: height(panel.current), pill: height(pill.current), cap: pixels(root, "--assistant-room-max") })}px`;
      if (room === written) return;
      written = room;
      root.style.setProperty("--assistant-room", room);
    };
    measure();
    const sizes = new ResizeObserver(measure);
    for (const element of [pill.current, panel.current]) if (element) sizes.observe(element);
    return () => {
      sizes.disconnect();
      root.style.removeProperty("--assistant-room");
    };
  }, [enabled, open, wide, pill, panel]);

  useEffect(() => {
    const main = document.getElementById("dashboard-main-content");
    if (!enabled || !wide || !main) return;
    let bands: HTMLElement[] = [];
    let frame = 0;
    let written = -1;
    const write = (top: number) => {
      if (top === written) return;
      written = top;
      for (const anchor of anchors) anchor.current?.style.setProperty("--assistant-band-top", `${top}px`);
    };
    const follow = () => {
      frame = 0;
      write(bottomBandTop(bands));
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(follow); };
    // The page's bands, read again when its content changes size (a page shown, a band mounted): the scroll is followed
    // only while there is one.
    const findBands = () => {
      const next = stickyBottomBands(main);
      if (next.length && !bands.length) window.addEventListener("scroll", onScroll, { passive: true });
      if (!next.length && bands.length) window.removeEventListener("scroll", onScroll);
      bands = next;
      follow();
    };
    const sizes = new ResizeObserver(findBands);
    sizes.observe(main);
    window.addEventListener("resize", onScroll);
    findBands();
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      for (const anchor of anchors) anchor.current?.style.removeProperty("--assistant-band-top");
    };
  }, [enabled, wide, anchors, pathname]);
}
