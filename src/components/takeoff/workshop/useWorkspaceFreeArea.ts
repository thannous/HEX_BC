"use client";

import { useCallback, useRef, useState } from "react";

import {
  WORKSPACE_KEPT_ATTRIBUTE, WORKSPACE_NARROW_ATTRIBUTE, WORKSPACE_RESIZING_ATTRIBUTE, workspaceSlotParts,
} from "@/components/workspace";

/** What the floating parts of a workspace cover on each edge of its canvas, in pixels. */
export type WorkspaceInsets = { top: number; right: number; bottom: number; left: number };

const NONE: WorkspaceInsets = { top: 0, right: 0, bottom: 0, left: 0 };
/** The breathing room kept between the drawing fitted in the free area and the parts around it. */
const GAP = 8;

const same = (left: WorkspaceInsets, right: WorkspaceInsets) =>
  left.top === right.top && left.right === right.right && left.bottom === right.bottom && left.left === right.left;

function measure(root: HTMLElement): WorkspaceInsets {
  const box = root.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return NONE;
  const insets = { ...NONE };
  const narrow = root.hasAttribute(WORKSPACE_NARROW_ATTRIBUTE);
  for (const slot of root.querySelectorAll<HTMLElement>("[data-workspace-slot]")) {
    const name = slot.dataset.workspaceSlot ?? "";
    // A note sits on the drawing on purpose: it never pushes the drawing away.
    if (name === "notice") continue;
    // A side slot is a column beside the drawing, or under 64rem a band of sheets above the toolbar: the frame says
    // which (where a box sits or how tall it is says nothing).
    const column = !narrow;
    // A panel the frame keeps across its side slots counts, not its box (which lays out as nothing).
    for (const part of workspaceSlotParts(slot)) {
      // A column's separator lies in the gap beside it, which GAP already keeps.
      if (part.getAttribute("role") === "separator") continue;
      const rect = part.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      // A rail (from 64rem) is a bar along its side, whatever else the frame holds.
      if (name === "rail-start") insets.left = Math.max(insets.left, rect.right - box.left + GAP);
      else if (name === "rail-end") insets.right = Math.max(insets.right, box.right - rect.left + GAP);
      else if (name.startsWith("top")) insets.top = Math.max(insets.top, rect.bottom - box.top + GAP);
      else if (name === "bottom" || name === "above-sheets" || !column) insets.bottom = Math.max(insets.bottom, box.bottom - rect.top + GAP);
      else if (name === "start") insets.left = Math.max(insets.left, rect.right - box.left + GAP);
      else if (name === "end") insets.right = Math.max(insets.right, box.right - rect.left + GAP);
    }
  }
  return insets;
}

/**
 * The part of a workspace's canvas its floating parts leave free (the tabs and strip at the top, the rails and the side
 * panels, the toolbar, the bottom sheets under 64rem), followed as panels open, close, appear or go: a drawing fitted there is
 * never under a panel. The returned ref goes on an element of the canvas; the workspace around it is measured, and a
 * workspace mounted again is measured again.
 */
export function useWorkspaceFreeArea(): [(node: HTMLElement | null) => (() => void) | undefined, WorkspaceInsets] {
  const [insets, setInsets] = useState(NONE);
  // The last measure, compared outside React: an unchanged one schedules nothing. Given as an updater, React would still
  // render the whole screen to learn it changed nothing (right after another update it cannot tell beforehand), at each
  // signal of the observers while the plan moves; and React's development check for update loops names that call.
  const latest = useRef(NONE);
  const ref = useCallback((node: HTMLElement | null) => {
    const root = node?.closest<HTMLElement>("[data-workspace]");
    if (!root || typeof ResizeObserver === "undefined") return undefined;
    // While a grip is dragged the drawing stays as it is: it is fitted once, when the drag ends.
    const update = () => {
      if (root.hasAttribute(WORKSPACE_RESIZING_ATTRIBUTE)) return;
      const next = measure(root);
      if (same(latest.current, next)) return;
      latest.current = next;
      setInsets(next);
    };
    // A part hidden or collapsed changes size, which the size observer reports.
    const sizes = new ResizeObserver(update);
    // A slot or a part appears or leaves (a panel shown only for some items): its size is watched from then on.
    const parts = new MutationObserver(() => watch());
    // The frame may say its side slots turned into sheets (or back) after the boxes moved, or a drag of a grip ended.
    const layout = new MutationObserver(update);
    layout.observe(root, { attributes: true, attributeFilter: [WORKSPACE_NARROW_ATTRIBUTE, WORKSPACE_RESIZING_ATTRIBUTE] });
    const watch = () => {
      sizes.disconnect();
      parts.disconnect();
      sizes.observe(root);
      const slots = root.querySelectorAll<HTMLElement>("[data-workspace-slot]");
      // The slots' parents (the overlay, the top row, the frame that holds the rails) gain or lose a slot as its content
      // comes and goes.
      for (const parent of new Set([root.lastElementChild, root.querySelector("[data-workspace-overlay]"),
        ...[...slots].map((slot) => slot.parentElement)])) {
        if (parent) parts.observe(parent, { childList: true });
      }
      for (const slot of slots) {
        parts.observe(slot, { childList: true });
        // A kept panel's box gains or loses its panel as the slot would.
        for (const box of slot.querySelectorAll(`:scope > [${WORKSPACE_KEPT_ATTRIBUTE}]`)) parts.observe(box, { childList: true });
        for (const part of workspaceSlotParts(slot)) sizes.observe(part);
      }
      update();
    };
    watch();
    return () => {
      sizes.disconnect();
      parts.disconnect();
      layout.disconnect();
    };
  }, []);
  return [ref, insets];
}
