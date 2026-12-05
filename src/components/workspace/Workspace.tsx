"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

import styles from "./workspace.module.css";

/** Marks an element F6 and Shift+F6 cycle through: the canvas, each panel, the tabs and the toolbar. */
export const WORKSPACE_PANE_ATTRIBUTE = "data-workspace-pane";

export type WorkspaceProps = {
  /** Names the canvas region, as the screen calls the document: « Plan », « Page 3 »… */
  canvasLabel: string;
  /** The drawing or document. It fills the workspace, under every floating part, and keeps its own pointer,
   *  scroll and zoom. */
  canvas: React.ReactNode;
  /** Left column: layers, tree, list. Usually one or more WorkspacePanel. */
  start?: React.ReactNode;
  /** Right column: properties, details of the selection. */
  end?: React.ReactNode;
  /** Bottom centre: the WorkspaceToolbar. */
  bottom?: React.ReactNode;
  /** Top edge: the WorkspaceTabs of the open documents. */
  top?: React.ReactNode;
  className?: string;
};

/**
 * A tool screen where the drawing fills the area and the tools float over it (docs/design/workspace.md).
 * F6 moves the focus to the next pane (canvas, tabs, start panels, end panels, toolbar) and Shift+F6 to the
 * previous one, as desktop applications cycle their panes; each pane gets back the element it last focused.
 */
export function Workspace({ canvasLabel, canvas, start, end, bottom, top, className }: Readonly<WorkspaceProps>) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  usePaneCycling(rootRef);
  return (
    <div ref={rootRef} className={cn(styles.root, className)} data-workspace="">
      <div className={styles.canvas} role="region" aria-label={canvasLabel} tabIndex={-1} {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}>
        {canvas}
      </div>
      <div className={styles.overlay}>
        {top ? <div className={cn(styles.slot, styles.top)} data-workspace-slot="top">{top}</div> : null}
        {start ? <div className={cn(styles.slot, styles.start)} data-workspace-slot="start">{start}</div> : null}
        {end ? <div className={cn(styles.slot, styles.end)} data-workspace-slot="end">{end}</div> : null}
        {bottom ? <div className={cn(styles.slot, styles.bottom)} data-workspace-slot="bottom">{bottom}</div> : null}
      </div>
    </div>
  );
}

const TABBABLE = [
  "a[href]", "button:not([disabled])", "input:not([disabled]):not([type=hidden])", "select:not([disabled])",
  "textarea:not([disabled])", "[tabindex]", "[contenteditable=true]",
].join(",");

function isAvailable(element: Element, root: Element): boolean {
  const hidden = element.closest("[hidden], [inert], [aria-hidden=true]");
  return hidden === null || !root.contains(hidden);
}

function firstTabbable(pane: HTMLElement): HTMLElement | null {
  for (const candidate of pane.querySelectorAll<HTMLElement>(TABBABLE)) {
    if (candidate.tabIndex >= 0 && isAvailable(candidate, pane)) return candidate;
  }
  return null;
}

function usePaneCycling(rootRef: React.RefObject<HTMLDivElement | null>) {
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const lastFocused = new WeakMap<HTMLElement, HTMLElement>();
    const paneOf = (node: Element | null) => node?.closest<HTMLElement>(`[${WORKSPACE_PANE_ATTRIBUTE}]`) ?? null;

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      const pane = paneOf(target);
      if (pane && root.contains(pane)) lastFocused.set(pane, target);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "F6" || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      const active = document.activeElement;
      // The workspace answers from inside, or when nothing holds the focus (a fresh page).
      if (active && active !== document.body && !root.contains(active)) return;
      const panes = [...root.querySelectorAll<HTMLElement>(`[${WORKSPACE_PANE_ATTRIBUTE}]`)]
        .filter((pane) => isAvailable(pane, root));
      if (panes.length === 0) return;
      event.preventDefault();
      const current = panes.findIndex((pane) => pane.contains(active));
      const step = event.shiftKey ? -1 : 1;
      const next = current === -1
        ? (step > 0 ? 0 : panes.length - 1)
        : (current + step + panes.length) % panes.length;
      const pane = panes[next];
      const remembered = lastFocused.get(pane);
      const target = remembered && remembered.isConnected && pane.contains(remembered) && isAvailable(remembered, pane)
        ? remembered
        : firstTabbable(pane) ?? pane;
      target.focus();
    };

    root.addEventListener("focusin", onFocusIn);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      root.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [rootRef]);
}
