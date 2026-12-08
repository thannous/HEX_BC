"use client";

import { useLayoutEffect, type RefObject } from "react";

/**
 * The words of a toolbar's worded tools (WorkspaceToolButton `text`) give way to their icons when the toolbar lacks the
 * room for them where it sits: its own column of the `bottom` slot, between the corners and the side panels, not the
 * screen's width. Every tool then stays in view. The words come back as soon as the column holds them again.
 *
 * Hidden, the words keep their width (out of the flow, invisible), so the width the words need is always known; the
 * toolbar is measured again when it, its slot or its tools change. The attribute set is `data-words-hidden`.
 */

const ATTRIBUTE = "data-words-hidden";

/** The width the toolbar may take in its slot: the slot's, less the corners shown beside it and the gaps. */
function roomOf(toolbar: HTMLElement) {
  const slot = toolbar.closest<HTMLElement>("[data-workspace-slot]") ?? toolbar.parentElement;
  if (!slot) return Number.POSITIVE_INFINITY;
  const style = getComputedStyle(slot);
  const inner = slot.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  if (style.display !== "grid") return inner;
  // Three columns: a corner, the toolbar, a corner; a corner keeps its least width while it shows.
  const gap = parseFloat(style.columnGap) || 0;
  const corners = [...slot.children].filter((child): child is HTMLElement => child instanceof HTMLElement
    && child.hasAttribute("data-workspace-corner") && child.offsetWidth > 0);
  const kept = corners.reduce((sum, corner) => sum + Math.max(0, ...[...corner.children].map((child) => (child as HTMLElement).offsetWidth ?? 0)), 0);
  return inner - 2 * gap - kept;
}

function fit(toolbar: HTMLElement) {
  const words = [...toolbar.querySelectorAll<HTMLElement>("[data-tool-text]")];
  if (!words.length) {
    toolbar.removeAttribute(ATTRIBUTE);
    return;
  }
  const hidden = toolbar.hasAttribute(ATTRIBUTE);
  // Shown, the words are in the toolbar's width; hidden, each is added back with the gap that sets it off its icon.
  const added = hidden ? words.reduce((sum, word) => {
    const tool = word.parentElement;
    const gap = tool ? parseFloat(getComputedStyle(tool).columnGap) || 0 : 0;
    return sum + word.offsetWidth + gap;
  }, 0) : 0;
  const needed = toolbar.scrollWidth + added;
  const fits = needed <= roomOf(toolbar) + 0.5;
  if (fits === hidden) toolbar.toggleAttribute(ATTRIBUTE, !fits);
}

export function useToolbarWords(probe: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const toolbar = probe.current?.parentElement;
    if (!toolbar || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        fit(toolbar);
      });
    };
    fit(toolbar);
    const resized = new ResizeObserver(schedule);
    resized.observe(toolbar);
    const slot = toolbar.closest("[data-workspace-slot]") ?? toolbar.parentElement;
    if (slot) resized.observe(slot);
    // A tool that appears or leaves (a right granted, a set shown) changes the width needed.
    const changed = new MutationObserver(schedule);
    changed.observe(toolbar, { childList: true, subtree: true });
    return () => {
      resized.disconnect();
      changed.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [probe]);
}
