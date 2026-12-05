"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

import styles from "./workspace.module.css";

/** Marks an element F6 and Shift+F6 cycle through: the canvas, each panel, the tabs and the toolbar. Custom slot
 *  content joins the cycle with this attribute (and tabIndex={-1} when it holds nothing focusable). */
export const WORKSPACE_PANE_ATTRIBUTE = "data-workspace-pane";

// Where the side panels become bottom sheets: the workspace's own width, as the container queries of
// workspace.module.css, so an open shell sidebar counts.
const NARROW_WORKSPACE_REM = 64;

const WorkspaceContext = React.createContext({ narrow: false });

/** Whether the surrounding Workspace is narrower than 64rem; false outside a Workspace and before it is measured. */
export function useWorkspaceNarrow(): boolean {
  return React.useContext(WorkspaceContext).narrow;
}

export type WorkspaceProps = {
  /** Names the canvas region, as the screen calls the document: « Plan », « Page 3 »… */
  canvasLabel: string;
  /** The drawing or document. It fills the workspace, under every floating part, and keeps its own pointer,
   *  scroll and zoom. */
  canvas: React.ReactNode;
  /** Left column: layers, tree, list. One or more WorkspacePanel, placed directly: every direct child of a
   *  slot takes the pointer, so a full-height wrapper would hide the canvas. */
  start?: React.ReactNode;
  /** Right column: properties, details of the selection. */
  end?: React.ReactNode;
  /** Bottom centre: the WorkspaceToolbar. */
  bottom?: React.ReactNode;
  /** Top edge: the WorkspaceTabs of the open documents. */
  top?: React.ReactNode;
  /** Top end, opposite the tabs: a WorkspaceStrip with the screen's name and its main action. */
  topEnd?: React.ReactNode;
  /** Top centre of the canvas, under the top row: a WorkspaceNote about the document (loading, unavailable). */
  notice?: React.ReactNode;
  className?: string;
};

/**
 * A tool screen where the drawing fills the area and the tools float over it (docs/design/workspace.md).
 * F6 moves the focus to the next pane (canvas, tabs, top strip, start panels, end panels, toolbar) and Shift+F6
 * to the previous one, as desktop applications cycle their panes; each pane gets back the element it last focused.
 */
export function Workspace({
  canvasLabel, canvas, start, end, bottom, top, topEnd, notice, className,
}: Readonly<WorkspaceProps>) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  usePaneCycling(rootRef);
  const narrow = useNarrowWidth(rootRef);
  const context = React.useMemo(() => ({ narrow }), [narrow]);
  return (
    <WorkspaceContext.Provider value={context}>
      <div ref={rootRef} className={cn(styles.root, className)} data-workspace="">
        <div className={styles.canvas} role="region" aria-label={canvasLabel} tabIndex={-1} {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}>
          {canvas}
        </div>
        <div className={styles.overlay}>
          {top || topEnd ? (
            <div className={styles.topRow}>
              {top ? <div className={cn(styles.slot, styles.top)} data-workspace-slot="top">{top}</div> : null}
              {topEnd ? (
                <div className={cn(styles.slot, styles.topEnd)} data-workspace-slot="top-end">{topEnd}</div>
              ) : null}
            </div>
          ) : null}
          {notice ? <div className={cn(styles.slot, styles.notice)} data-workspace-slot="notice">{notice}</div> : null}
          {start ? <div className={cn(styles.slot, styles.start)} data-workspace-slot="start">{start}</div> : null}
          {end ? <div className={cn(styles.slot, styles.end)} data-workspace-slot="end">{end}</div> : null}
          {bottom ? <div className={cn(styles.slot, styles.bottom)} data-workspace-slot="bottom">{bottom}</div> : null}
        </div>
      </div>
    </WorkspaceContext.Provider>
  );
}

function useNarrowWidth(rootRef: React.RefObject<HTMLDivElement | null>): boolean {
  const [narrow, setNarrow] = React.useState(false);
  React.useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const width = root.getBoundingClientRect().width;
      // Not laid out (hidden, or no layout engine): keep the wide default.
      if (width === 0) return;
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setNarrow(width < NARROW_WORKSPACE_REM * rem);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [rootRef]);
  return narrow;
}

const TABBABLE = [
  "a[href]", "button:not([disabled])", "input:not([disabled]):not([type=hidden])", "select:not([disabled])",
  "textarea:not([disabled])", "[tabindex]", "[contenteditable=true]",
].join(",");

function isAvailable(element: Element, root: Element): boolean {
  const hidden = element.closest("[hidden], [inert], [aria-hidden=true]");
  if (hidden !== null && root.contains(hidden)) return false;
  // A pane a stylesheet hides (display: none) cannot take the focus either.
  return typeof element.checkVisibility !== "function" || element.checkVisibility();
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
      // A pane that takes no focus (an empty tab strip) is skipped for the next one.
      for (let tried = 1; tried <= panes.length; tried++) {
        const next = current === -1
          ? (step > 0 ? tried - 1 : panes.length - tried)
          : (current + step * tried + panes.length * panes.length) % panes.length;
        const pane = panes[next];
        const remembered = lastFocused.get(pane);
        // The control last used there first; if it no longer takes the focus (disabled since), the pane's first
        // control, then the pane itself.
        const targets = [
          remembered && remembered.isConnected && pane.contains(remembered) && isAvailable(remembered, pane) ? remembered : null,
          firstTabbable(pane),
          pane,
        ];
        for (const target of targets) {
          target?.focus();
          if (pane.contains(document.activeElement)) return;
        }
      }
    };

    root.addEventListener("focusin", onFocusIn);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      root.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [rootRef]);
}
