"use client";

import * as React from "react";

import { WORKSPACE_NARROW_ATTRIBUTE } from "./Workspace";
import { WORKSPACE_KEPT_ATTRIBUTE, workspaceSlotOf, workspaceSlotPartSelector } from "./WorkspaceKeptPanels";
import { WORKSPACE_RESIZING_ATTRIBUTE } from "./WorkspaceResizeGrip";

/** How far the uncovered part of the canvas lies from each edge of the measured element, in pixels. */
export type WorkspaceFreeInsets = { top: number; right: number; bottom: number; left: number };

type Box = { left: number; top: number; right: number; bottom: number };

const area = (box: Box) => Math.max(0, box.right - box.left) * Math.max(0, box.bottom - box.top);

/**
 * Cuts `free` around `part` on the side that keeps the most room: a column beside the drawing takes its width, a
 * row along the top (the tabs, a collapsed panel's heading) or along the bottom (the toolbar, the sheets) its height.
 */
function cutAround(free: Box, part: Box, gap: number): Box {
  if (part.right <= free.left || part.left >= free.right || part.bottom <= free.top || part.top >= free.bottom) return free;
  const candidates: Box[] = [
    { ...free, right: Math.min(free.right, part.left - gap) },
    { ...free, left: Math.max(free.left, part.right + gap) },
    { ...free, bottom: Math.min(free.bottom, part.top - gap) },
    { ...free, top: Math.max(free.top, part.bottom + gap) },
  ];
  return candidates.reduce((best, candidate) => (area(candidate) > area(best) ? candidate : best));
}

/** The floating parts of a Workspace: what its slots hold (a kept panel, not its box), not the slots (an empty cell
 *  covers nothing). The corners
 *  beside the toolbar (« Plan seul », the assistant's entry) are left out: with a toolbar they stand in its band, and
 *  without one they would cost the plan a band for two small buttons. */
function floatingParts(root: Element, hiddenToo = false): Element[] {
  return [...root.querySelectorAll(workspaceSlotPartSelector("[data-workspace-slot]"))].filter((part) => (
    part.getAttribute("role") !== "separator" && !part.hasAttribute("data-workspace-corner")
    && (hiddenToo || typeof (part as HTMLElement).checkVisibility !== "function" || (part as HTMLElement).checkVisibility())
  ));
}

export function measureWorkspaceFreeArea(element: HTMLElement): WorkspaceFreeInsets | null {
  const bounds = element.getBoundingClientRect();
  const root = element.closest("[data-workspace]");
  if (!root || bounds.width === 0 || bounds.height === 0) return null;
  const overlay = root.querySelector("[data-workspace-overlay]");
  const gap = overlay ? Number.parseFloat(getComputedStyle(overlay).paddingInlineStart) || 0 : 0;
  let free: Box = { left: bounds.left + gap, top: bounds.top + gap, right: bounds.right - gap, bottom: bounds.bottom - gap };
  // Under 64rem the side slots are bottom sheets (the frame says so): each takes its height from the bottom, whatever its
  // size. A sheet at its cap on a tablet held upright would otherwise keep more room cut as a column, and the plan would
  // be fitted beside it, under the other sheet.
  const narrow = root.hasAttribute(WORKSPACE_NARROW_ATTRIBUTE);
  // Except in a workspace too short for them (a phone held sideways), where the sheet in use stands beside the plan as
  // a column: its slot says so (--workspace-sheet-side, workspace.module.css).
  const isSheet = (part: Element) => {
    const slot = narrow ? workspaceSlotOf(part) : null;
    return slot?.matches("[data-workspace-slot=start], [data-workspace-slot=end]") === true
      && getComputedStyle(slot).getPropertyValue("--workspace-sheet-side").trim() === "";
  };
  // The largest parts first: they decide the shape, the small ones only trim it.
  const parts = floatingParts(root).map((part) => ({ sheet: isSheet(part), box: part.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && box.height > 0)
    .sort((left, right) => area(right.box) - area(left.box));
  for (const { sheet, box } of parts) {
    free = sheet ? { ...free, bottom: Math.min(free.bottom, box.top - gap) } : cutAround(free, box, gap);
  }
  return {
    top: Math.round(free.top - bounds.top),
    right: Math.round(bounds.right - free.right),
    bottom: Math.round(bounds.bottom - free.bottom),
    left: Math.round(free.left - bounds.left),
  };
}

const same = (left: WorkspaceFreeInsets | null, right: WorkspaceFreeInsets | null) => left !== null && right !== null
  && left.top === right.top && left.right === right.right && left.bottom === right.bottom && left.left === right.left;

/**
 * The part of a Workspace's canvas that no floating part covers, as distances from the edges of `ref`'s element
 * (an element filling the canvas): under the top row and its notes, above the toolbar, beside the rails and the open
 * columns.
 * A document laid out in it (fitted, centred) stays in view, and still runs under the tools once panned or zoomed.
 * It follows the parts as they open, collapse, appear and resize; null until measured.
 */
export function useWorkspaceFreeArea(ref: React.RefObject<HTMLElement | null>): WorkspaceFreeInsets | null {
  const [free, setFree] = React.useState<WorkspaceFreeInsets | null>(null);
  // The last measure, compared outside React: an unchanged one schedules nothing (an updater would still have React
  // render the screen to learn it changed nothing).
  const latest = React.useRef<WorkspaceFreeInsets | null>(null);
  React.useLayoutEffect(() => {
    const element = ref.current;
    const root = element?.closest("[data-workspace]");
    if (!element || !root) return;
    const measure = () => {
      // A grip being dragged: once, when the drag ends (below), not at every step.
      if (root.hasAttribute(WORKSPACE_RESIZING_ATTRIBUTE)) return;
      const next = measureWorkspaceFreeArea(element);
      if (next === latest.current || same(latest.current, next)) return;
      latest.current = next;
      setFree(next);
    };
    const resize = new ResizeObserver(measure);
    const observeParts = () => {
      resize.disconnect();
      resize.observe(element);
      // A part hidden now is watched too: shown later (the assistant's room once the window turns narrower than 64rem),
      // it takes a size, which the observer reports.
      for (const part of floatingParts(root, true)) resize.observe(part);
    };
    // A part that appears or leaves (a note, a panel, in its kept box) changes the area without resizing anything observed.
    const mutation = new MutationObserver((records) => {
      if (records.some((record) => record.target instanceof Element && record.target.matches(
        `[data-workspace-slot], [${WORKSPACE_KEPT_ATTRIBUTE}], [data-workspace-overlay], [data-workspace-overlay] > *, [data-workspace-frame]`))) {
        observeParts();
        measure();
      }
    });
    // The frame around the overlay when the screen has rails (they come and go with the width), else the overlay.
    const overlay = root.querySelector("[data-workspace-frame]") ?? root.querySelector("[data-workspace-overlay]");
    if (overlay) mutation.observe(overlay, { childList: true, subtree: true });
    // The frame may say its side slots turned into sheets (or back) after the boxes moved: measure again then.
    const layout = new MutationObserver(measure);
    layout.observe(root, { attributes: true, attributeFilter: [WORKSPACE_NARROW_ATTRIBUTE, WORKSPACE_RESIZING_ATTRIBUTE] });
    observeParts();
    measure();
    return () => {
      resize.disconnect();
      mutation.disconnect();
      layout.disconnect();
    };
  }, [ref]);
  return free;
}
