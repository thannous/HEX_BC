"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

import { useWorkspaceNarrow, WORKSPACE_SIDEWAYS_ATTRIBUTE } from "./Workspace";
import styles from "./workspace.module.css";

/** Finds, in the start rail, the button of the tool a bar belongs to; null while the rail shows none. */
export type WorkspaceToolFlyoutAnchor = (rail: HTMLElement) => HTMLElement | null;

/** The gap between the button and the flyout, where its pointer stands, and the least room kept from the edges. */
const GAP = 12;
const EDGE = 8;
/** The pointer keeps clear of the flyout's rounded corners. */
const POINTER_CLEARANCE = 14;

/** The boxes laid beside a flyout where the screen lays them: a flyout left in place is its children's boxes. */
function inFlow(box: Element): DOMRect[] {
  const boxes = (part: Element): DOMRect[] => {
    const bar = part.getBoundingClientRect();
    if (bar.width > 0 && bar.height > 0) return [bar];
    return part.hasAttribute("data-workspace-flyout") ? [...part.children].flatMap(boxes) : [];
  };
  return [...box.parentElement?.children ?? []].filter((part) => part !== box && !part.hasAttribute("data-placed")).flatMap(boxes);
}

/**
 * A tool's bar beside the button of its tool, from 64rem: laid where the screen lays it (the toolbar's stack at the
 * bottom of the canvas), it is shown just right of the tool's button in the start rail (`anchor`), its middle level with
 * the button, a small pointer toward it. It shifts up or down to stay inside the workspace, its width at most what is
 * left beside the rail. Where the rails are kept on a phone held sideways (WORKSPACE_SIDEWAYS_ATTRIBUTE) it also keeps
 * clear of the top row, of the bars left at the bottom, of the flyouts placed before it, of a control a screen lays on
 * the canvas (data-workspace-canvas-control) and of the column of windows, and scrolls when it is taller than what
 * they leave. Under 64rem, with no rail, while `on` is false, while no button matches, or while it shows
 * nothing, it stays in place and lays out as its children alone: the same elements, never mounted again.
 *
 * Only the placement changes: its children keep their roles, names and keys. The bars a tool opens wrap themselves in it
 * (WorkspaceCanvasBar, a card of the tool); what no tool opens stays at the bottom.
 */
export function WorkspaceToolFlyout({ anchor, on = true, avoid, className, children }: Readonly<{
  anchor: WorkspaceToolFlyoutAnchor;
  /** Selector within the workspace of a selection to keep clear of the tool's bar. */
  avoid?: string;
  /** Whether the bar belongs to its tool now (a slot it shares with a bar no tool opens: false while that one holds it). */
  on?: boolean;
  className?: string;
  children: React.ReactNode;
}>) {
  const narrow = useWorkspaceNarrow();
  const ref = React.useRef<HTMLDivElement>(null);
  const latest = React.useRef(anchor);
  const reflow = React.useRef<(() => void) | null>(null);
  React.useLayoutEffect(() => { latest.current = anchor; });
  React.useLayoutEffect(() => { if (avoid) reflow.current?.(); });
  const active = on && !narrow;
  React.useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const clear = () => {
      if (!box.hasAttribute("data-placed")) return;
      box.removeAttribute("data-placed");
      box.removeAttribute("data-shifted");
      for (const property of ["left", "top", "max-inline-size", "max-block-size", "overflow-y", "--workspace-flyout-pointer"]) box.style.removeProperty(property);
    };
    const root = box.closest<HTMLElement>("[data-workspace]");
    const rail = root?.querySelector<HTMLElement>("[data-workspace-slot=rail-start]");
    if (!active || !root || !rail) {
      clear();
      return;
    }
    let frame = 0;
    const place = () => {
      frame = 0;
      const button = latest.current(rail);
      if (!button || !button.isConnected) {
        clear();
        return;
      }
      box.setAttribute("data-placed", "");
      const host = (box.offsetParent as HTMLElement | null) ?? root;
      const height = box.offsetHeight;
      // Nothing to show: it lays out in place again, where it takes no room either.
      if (height === 0 || box.offsetWidth === 0) {
        clear();
        return;
      }
      const area = host.getBoundingClientRect();
      const target = button.getBoundingClientRect();
      const centre = target.top + target.height / 2;
      let left = target.right + GAP;
      // A workspace that keeps its rails on a phone held sideways has no room to spare: there the flyout keeps clear of
      // what else stands on the canvas. Anywhere else it has the whole frame, as it always had.
      const tight = root.hasAttribute(WORKSPACE_SIDEWAYS_ATTRIBUTE);
      // Whether the flyout, where it stands now, comes within EDGE of a rectangle across the canvas (and, below, down it).
      const overlapsX = (rect: DOMRect) => left < rect.right + EDGE && left + box.offsetWidth > rect.left - EDGE;
      // What stays at the bottom of the canvas (a bar no tool opens) keeps its place: the flyout stands above it.
      const floor = tight ? inFlow(box).reduce((least, bar) => (
        overlapsX(bar) ? Math.min(least, bar.top) : least), area.bottom) : area.bottom;
      // And under the top row: a rail scrolled there brings a tool's button level with the tabs.
      const ceiling = tight ? [...root.querySelectorAll("[data-workspace-slot^=top]")].reduce((most, slot) => {
        const row = slot.getBoundingClientRect();
        return row.width > 0 && row.height > 0 && overlapsX(row) ? Math.max(most, row.bottom) : most;
      }, area.top) : area.top;
      let top = Math.max(ceiling + EDGE, Math.min(centre - height / 2, floor - EDGE - height));
      const overlapsY = (rect: DOMRect) => top < rect.bottom + EDGE && top + height > rect.top - EDGE;
      // Clear of the selection the screen names and, where room is tight, of the bars of other tools placed before this
      // one: above or under what it would cover, whichever is nearer and fits, else after it.
      const others = tight ? [...box.parentElement?.children ?? []].filter((part) => part !== box && part.hasAttribute("data-placed")
        && Boolean(part.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING)).map((part) => part.getBoundingClientRect()) : [];
      const selected = avoid ? root.querySelector(avoid)?.getBoundingClientRect() : null;
      for (const kept of selected ? [selected, ...others] : others) {
        if (!(overlapsX(kept) && overlapsY(kept))) continue;
        const above = kept.top - height - GAP, below = kept.bottom + GAP;
        if (above >= ceiling + EDGE && (below + height > floor - EDGE || top - above < below - top)) top = above;
        else if (below + height <= floor - EDGE) top = below;
        else if (kept.right + GAP + box.offsetWidth <= area.right - EDGE) left = kept.right + GAP;
      }
      // A control a screen lays on the canvas (the plan's layers, marked data-workspace-canvas-control) keeps its place
      // too: level with it, the flyout starts after it.
      for (const control of tight ? root.querySelectorAll("[data-workspace-canvas-control]") : []) {
        const held = control.getBoundingClientRect();
        if (held.width > 0 && overlapsY(held) && overlapsX(held)) left = held.right + GAP;
      }
      // Its width: what is left beside the rail and, where room is tight, before the column of windows. Its height
      // there: what the top row and the bars at the bottom leave, and it scrolls past that.
      const windows = tight ? root.querySelector("[data-workspace-slot=end]")?.getBoundingClientRect() : null;
      const right = windows && windows.width > 0 && windows.left > left ? Math.min(area.right, windows.left) : area.right;
      const room = Math.max(0, floor - ceiling - 2 * EDGE);
      const scrolls = tight && box.scrollHeight > room;
      box.style.maxBlockSize = scrolls ? `${room}px` : "";
      box.style.overflowY = scrolls ? "auto" : "";
      box.toggleAttribute("data-shifted", left !== target.right + GAP || centre < top || centre > top + height);
      box.style.left = `${left - area.left}px`;
      box.style.top = `${top - area.top}px`;
      box.style.maxInlineSize = `${Math.max(0, right - EDGE - left)}px`;
      const pointer = Math.min(Math.max(centre - top, POINTER_CLEARANCE), Math.max(POINTER_CLEARANCE, height - POINTER_CLEARANCE));
      box.style.setProperty("--workspace-flyout-pointer", `${pointer}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    reflow.current = schedule;
    place();
    // The bar's own size, the workspace's and the rail's; a tool pressed or released, a button come or gone; what the
    // bar shows coming and going (it may lay out as nothing meanwhile, and then has no size to observe).
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    sizes?.observe(box);
    sizes?.observe(root);
    sizes?.observe(rail);
    const changes = new MutationObserver(schedule);
    changes.observe(rail, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-pressed", "hidden", "disabled"] });
    changes.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
    // A rail taller than the workspace scrolls: the bar follows its button.
    rail.addEventListener("scroll", schedule, { capture: true, passive: true });
    return () => {
      rail.removeEventListener("scroll", schedule, { capture: true });
      reflow.current = null;
      cancelAnimationFrame(frame);
      sizes?.disconnect();
      changes.disconnect();
      clear();
    };
  }, [active, avoid]);
  return <div ref={ref} className={cn(styles.toolFlyout, className)} data-workspace-flyout="">{children}</div>;
}
