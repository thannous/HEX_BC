"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

import { WORKSPACE_NARROW_ATTRIBUTE } from "./Workspace";
import { workspaceSlotParts } from "./WorkspaceKeptPanels";
import { WORKSPACE_GRIP_ATTRIBUTE, WORKSPACE_RESIZING_ATTRIBUTE } from "./WorkspaceResizeGrip";
import styles from "./workspace.module.css";

/** A rectangle in the coordinates of the element it was measured for. */
export type WorkspaceArea = { x: number; y: number; width: number; height: number };

const SLOT = "data-workspace-slot";

function slotBox(root: Element | null, name: string): DOMRect | null {
  const slot = root?.querySelector<HTMLElement>(`[${SLOT}="${name}"]`);
  // An empty slot covers nothing (a kept panel's empty box is nothing), nor one « Plan seul » hides.
  const parts = slot ? workspaceSlotParts(slot) : [];
  if (!slot || parts.length === 0) return null;
  // In a frame that shows rails, a column whose windows are all closed covers nothing either (a closed window leaves no
  // trace, and the column's separator is no window). Without rails the rule is not asked: a hidden child says nothing of
  // its slot there.
  if (root?.querySelector("[data-workspace-rails]") && parts
    .every((part) => (part as HTMLElement).hidden || part.hasAttribute(WORKSPACE_GRIP_ATTRIBUTE))) return null;
  const box = slot.getBoundingClientRect();
  return box.width > 0 && box.height > 0 ? box : null;
}

/** The top of the toolbar's band: what the bottom slot holds less its corners (« Plan seul », the assistant's
 *  entry), which alone cost the plan no band. */
function toolbarTop(root: Element | null): number | null {
  const tops = [...root?.querySelectorAll<HTMLElement>(`[${SLOT}="bottom"] > :not([data-workspace-corner])`) ?? []]
    .map((part) => part.getBoundingClientRect()).filter((box) => box.width > 0 && box.height > 0).map((box) => box.top);
  return tops.length > 0 ? Math.min(...tops) : null;
}

function insetPixels(root: Element | null): number {
  if (!root) return 0;
  // `--workspace-inset` is a length in rem (tokens.css) or in pixels.
  const inset = getComputedStyle(root).getPropertyValue("--workspace-inset").trim();
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return (Number.parseFloat(inset) || 0) * (inset.endsWith("rem") ? rem : 1);
}

/**
 * The part of a Workspace's canvas that no floating part covers, in the coordinates of `element` (an element that
 * fills the canvas): under the top row, above the toolbar, between the rails and the side columns, and above the bottom
 * sheets of a workspace narrower than 64rem. The note is left out where it is a short line over the document; under its
 * sheets, where it spans the width and stacks, the area starts below it, so the plan is not laid under it.
 */
export function workspaceFreeArea(element: HTMLElement): WorkspaceArea {
  const bounds = element.getBoundingClientRect();
  const root = element.closest("[data-workspace]");
  const inset = insetPixels(root);
  let left = bounds.left + inset;
  let top = bounds.top + inset;
  let right = bounds.right - inset;
  let bottom = bounds.bottom - inset;
  for (const name of ["top", "top-end"]) {
    const row = slotBox(root, name);
    if (row) top = Math.max(top, row.bottom + inset);
  }
  const toolbar = toolbarTop(root);
  if (toolbar !== null) bottom = Math.min(bottom, toolbar - inset);
  // The rails, from 64rem: a bar along each side, outside the columns.
  const startRail = slotBox(root, "rail-start");
  if (startRail) left = Math.max(left, startRail.right + inset);
  const endRail = slotBox(root, "rail-end");
  if (endRail) right = Math.min(right, endRail.left - inset);
  // Columns or bottom sheets: the frame says which. Where a box sits says nothing: a sheet at its cap starts above the
  // canvas's middle on a tablet held upright.
  const narrow = root?.hasAttribute(WORKSPACE_NARROW_ATTRIBUTE) ?? false;
  let sheets = false;
  for (const side of ["start", "end"] as const) {
    const column = slotBox(root, side);
    if (!column) continue;
    if (narrow) {
      sheets = true;
      bottom = Math.min(bottom, column.top - inset);
    } else if (side === "start") left = Math.max(left, column.right + inset);
    else right = Math.min(right, column.left - inset);
  }
  const notes = root?.querySelector(`[${SLOT}="notice"]`)?.children ?? [];
  // A persistent document heading also reserves its height beside the columns.
  for (const note of notes) {
    if (!sheets && !note.hasAttribute("data-workspace-heading")) continue;
    const box = note.getBoundingClientRect();
    if (box.height > 0) top = Math.max(top, box.bottom + inset);
  }
  return {
    x: left - bounds.left,
    y: top - bounds.top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export function sameWorkspaceArea(left: WorkspaceArea, right: WorkspaceArea): boolean {
  return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height;
}

/**
 * Calls `onChange` each time the free area of `element`'s Workspace may have changed: the canvas resized, a column
 * resized or taking its width as the workspace turns wide, a panel or a sheet opened, a slot filled. While the member
 * drags a grip (a column's width, a window's height) it waits, and calls once the drag ends. For a drawing that fits
 * itself with `workspaceFreeArea`; returns how to stop.
 */
export function watchWorkspaceFreeArea(element: HTMLElement, onChange: () => void): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  const root = element.closest("[data-workspace]");
  const change = () => {
    if (!root?.hasAttribute(WORKSPACE_RESIZING_ATTRIBUTE)) onChange();
  };
  const observer = new ResizeObserver(change);
  observer.observe(element);
  // A panel or a sheet that opens changes its slot's box; a slot that fills later is watched as well.
  const watch = () => root?.querySelectorAll(`[${SLOT}], [data-workspace-heading]`).forEach((slot) => observer.observe(slot));
  watch();
  const slots = new MutationObserver(watch);
  // The floating parts' layer, not the canvas: a document that redraws itself does not count.
  for (const layer of root?.children ?? []) {
    if (!layer.contains(element)) slots.observe(layer, { childList: true, subtree: true });
  }
  // The frame may say its side slots turned into sheets (or back) after the boxes moved, or a drag of a grip ended:
  // measure again then.
  const layout = new MutationObserver(change);
  if (root) layout.observe(root, { attributes: true, attributeFilter: [WORKSPACE_NARROW_ATTRIBUTE, WORKSPACE_RESIZING_ATTRIBUTE] });
  return () => {
    observer.disconnect();
    slots.disconnect();
    layout.disconnect();
  };
}

/**
 * Lays a document that keeps its own frame (a PDF page with its own zoom) on the free area of the canvas, so no
 * floating part hides it: it follows the panels, the sheets and the toolbar as they open and close. Put it as the
 * Workspace's `canvas`. A drawing that pans and zooms on the whole canvas measures `workspaceFreeArea` instead,
 * to fit itself there once.
 */
export function WorkspaceFreeArea({ className, children }: Readonly<{ className?: string; children: React.ReactNode }>) {
  const boxRef = React.useRef<HTMLDivElement>(null);
  const [area, setArea] = React.useState<WorkspaceArea | null>(null);
  React.useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => {
      const next = workspaceFreeArea(box);
      setArea((current) => (current && sameWorkspaceArea(current, next) ? current : next));
    };
    measure();
    return watchWorkspaceFreeArea(box, measure);
  }, []);
  return (
    <div ref={boxRef} className={styles.freeArea}>
      <div
        data-workspace-free-area=""
        className={cn(styles.freeAreaContent, className)}
        style={area ? { left: area.x, top: area.y, width: area.width, height: area.height } : { visibility: "hidden" }}
      >
        {children}
      </div>
    </div>
  );
}
