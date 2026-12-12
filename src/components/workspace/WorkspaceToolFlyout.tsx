"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

import { useWorkspaceNarrow } from "./Workspace";
import styles from "./workspace.module.css";

/** Finds, in the start rail, the button of the tool a bar belongs to; null while the rail shows none. */
export type WorkspaceToolFlyoutAnchor = (rail: HTMLElement) => HTMLElement | null;

/** The gap between the button and the flyout, where its pointer stands, and the least room kept from the edges. */
const GAP = 12;
const EDGE = 8;
/** The pointer keeps clear of the flyout's rounded corners. */
const POINTER_CLEARANCE = 14;

/**
 * A tool's bar beside the button of its tool, from 64rem: laid where the screen lays it (the toolbar's stack at the
 * bottom of the canvas), it is shown just right of the tool's button in the start rail (`anchor`), its middle level with
 * the button, a small pointer toward it. It shifts up or down to stay inside the workspace, its width at most what is
 * left beside the rail. Under 64rem, with no rail, while `on` is false, while no button matches, or while it shows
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
      for (const property of ["left", "top", "max-inline-size", "--workspace-flyout-pointer"]) box.style.removeProperty(property);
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
      let top = Math.max(area.top + EDGE, Math.min(centre - height / 2, area.bottom - EDGE - height));
      let left = target.right + GAP;
      const selected = avoid ? root.querySelector(avoid)?.getBoundingClientRect() : null;
      if (selected && left < selected.right + EDGE && left + box.offsetWidth > selected.left - EDGE &&
        top < selected.bottom + EDGE && top + height > selected.top - EDGE) {
        const above = selected.top - height - GAP, below = selected.bottom + GAP;
        if (above >= area.top + EDGE && (below + height > area.bottom - EDGE || top - above < below - top)) top = above;
        else if (below + height <= area.bottom - EDGE) top = below;
        else if (selected.right + GAP + box.offsetWidth <= area.right - EDGE) left = selected.right + GAP;
      }
      box.toggleAttribute("data-shifted", left !== target.right + GAP || centre < top || centre > top + height);
      box.style.left = `${left - area.left}px`;
      box.style.top = `${top - area.top}px`;
      box.style.maxInlineSize = `${Math.max(0, area.right - EDGE - left)}px`;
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
    return () => {
      reflow.current = null;
      cancelAnimationFrame(frame);
      sizes?.disconnect();
      changes.disconnect();
      clear();
    };
  }, [active, avoid]);
  return <div ref={ref} className={cn(styles.toolFlyout, className)} data-workspace-flyout="">{children}</div>;
}
