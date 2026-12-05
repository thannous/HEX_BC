"use client";

import * as React from "react";

import { useDashboardAssistant } from "@/components/assistant/dock-context";
import { cn } from "@/lib/utils";

import styles from "./workspace.module.css";

/** Marks an element F6 and Shift+F6 cycle through: the canvas, each panel, the tabs and the toolbar. Custom slot
 *  content joins the cycle with this attribute (and tabIndex={-1} when it holds nothing focusable). */
export const WORKSPACE_PANE_ATTRIBUTE = "data-workspace-pane";

// Where the side panels become bottom sheets: the workspace's own width, as the container queries of
// workspace.module.css, so an open shell sidebar counts.
const NARROW_WORKSPACE_REM = 64;

/** The panels open as bottom sheets, under 64rem: each registers how to fold it. */
type WorkspaceSheets = Map<object, () => void>;
const WorkspaceContext = React.createContext<{ narrow: boolean; sheets: WorkspaceSheets | null }>({ narrow: false, sheets: null });

/** The resizable end column of a Workspace: its width in pixels, kept by the screen. */
export type WorkspaceEndResize = {
  /** Names the separator: « Largeur des résultats ». */
  label: string;
  /** The width the screen keeps, in pixels. Shown capped, so the canvas keeps a third of the workspace. */
  value: number;
  /** The narrowest the column may be, in pixels. */
  min: number;
  /** The widest the column may be, in pixels, below the canvas's third. */
  max?: number;
  /** A new width, already within bounds. */
  onChange: (value: number) => void;
};

// One arrow press moves the separator this far.
const RESIZE_STEP = 40;

/** Whether the surrounding Workspace is narrower than 64rem; false outside a Workspace and before it is measured. */
export function useWorkspaceNarrow(): boolean {
  return React.useContext(WorkspaceContext).narrow;
}

/**
 * Under 64rem, one sheet at a time: a panel that opens folds the others (a panel a screen holds open, `locked`, stays),
 * so the plan keeps the screen and the sheet shown its height. Called by WorkspacePanel with its open state and how
 * to fold it.
 */
export function useWorkspaceSheet(open: boolean, fold: () => void) {
  const { narrow, sheets } = React.useContext(WorkspaceContext);
  const folder = React.useRef(fold);
  React.useLayoutEffect(() => { folder.current = fold; });
  React.useEffect(() => {
    if (!narrow || !open || !sheets) return;
    const self = {};
    for (const [, other] of sheets) other();
    sheets.set(self, () => folder.current());
    return () => { sheets.delete(self); };
  }, [narrow, open, sheets]);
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
  /** Top centre of the canvas, under the top row: a WorkspaceNote about the document (loading, unavailable). Several
   *  notes stack. */
  notice?: React.ReactNode;
  /** From 64rem, makes the end column as wide as the screen keeps it, for results that need more than the token's
   *  width, with a separator along its start edge (pointer, arrows, Home and End). The column never grows so wide
   *  that the canvas between the columns keeps less than a third of the workspace. */
  endResize?: WorkspaceEndResize;
  className?: string;
};

/**
 * A tool screen where the drawing fills the area and the tools float over it (docs/design/workspace.md).
 * F6 moves the focus to the next pane (canvas, tabs, top strip, start panels, end panels, toolbar) and Shift+F6
 * to the previous one, as desktop applications cycle their panes; each pane gets back the element it last focused.
 */
export function Workspace({
  canvasLabel, canvas, start, end, bottom, top, topEnd, notice, endResize, className,
}: Readonly<WorkspaceProps>) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  usePaneCycling(rootRef);
  const layout = useLayoutWidths(rootRef);
  const narrow = layout.narrow;
  const [sheets] = React.useState<WorkspaceSheets>(() => new Map());
  const context = React.useMemo(() => ({ narrow, sheets }), [narrow, sheets]);
  const resizable = endResize && end && !narrow ? endResize : null;
  const widest = resizable ? widestEnd(layout, resizable.min) : null;
  const endMax = resizable?.max === undefined ? widest : Math.max(resizable.min, Math.min(resizable.max, widest ?? resizable.max));
  const endWidth = resizable ? Math.max(resizable.min, Math.min(resizable.value, endMax ?? resizable.value)) : null;
  const assistant = useAssistantPlaces();
  return (
    <WorkspaceContext.Provider value={context}>
      <div
        ref={rootRef}
        className={cn(styles.root, className)}
        data-workspace=""
        style={endWidth === null ? undefined : ({ "--workspace-end-size": `${endWidth}px` } as React.CSSProperties)}
      >
        <div className={styles.canvas} role="region" aria-label={canvasLabel} tabIndex={-1} {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}>
          {canvas}
        </div>
        <div className={styles.overlay} data-workspace-overlay="">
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
          {end ? (
            <div className={cn(styles.slot, styles.end)} data-workspace-slot="end">
              {resizable && endWidth !== null ? <EndSeparator resize={resizable} width={endWidth} max={endMax} /> : null}
              {end}
            </div>
          ) : null}
          {bottom || assistant ? (
            <div className={cn(styles.slot, styles.bottom)} data-workspace-slot="bottom">
              {bottom}
              {assistant ? <div ref={assistant.entry} className={styles.assistantEntry} data-workspace-assistant-entry="" /> : null}
            </div>
          ) : null}
          {assistant ? <div ref={assistant.place} className={styles.assistantPlace} data-workspace-assistant="" /> : null}
        </div>
      </div>
    </WorkspaceContext.Provider>
  );
}

/**
 * Where the assistant goes on a tool screen, when the dashboard has one: its entry beside the toolbar, and its
 * chatbox's place over the canvas, above the toolbar and between the panels (from 64rem). The chatbox lays itself over
 * that place without entering it: the frame's zones never overlap and the canvas never moves. Without an assistant
 * (the hosted site) neither exists and nothing shifts.
 */
function useAssistantPlaces() {
  const assistant = useDashboardAssistant();
  const place = assistant?.setWorkspacePlace;
  const entry = assistant?.setWorkspaceEntry;
  return place && entry ? { place, entry } : null;
}

type LayoutWidths = { narrow: boolean; width: number; start: number; inset: number };

/** The widest the end column may be: the canvas between the columns keeps a third of the workspace. Null until
 *  the workspace is laid out. */
function widestEnd(layout: LayoutWidths, min: number): number | null {
  if (layout.width === 0) return null;
  return Math.max(min, Math.floor((layout.width * 2) / 3 - layout.start - 4 * layout.inset));
}

function useLayoutWidths(rootRef: React.RefObject<HTMLDivElement | null>): LayoutWidths {
  const [layout, setLayout] = React.useState<LayoutWidths>({ narrow: false, width: 0, start: 0, inset: 0 });
  React.useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const width = root.getBoundingClientRect().width;
      // Not laid out (hidden, or no layout engine): keep the wide default.
      if (width === 0) return;
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const overlay = root.querySelector<HTMLElement>("[data-workspace-overlay]");
      const startSlot = root.querySelector<HTMLElement>("[data-workspace-slot=start]");
      const next = {
        narrow: width < NARROW_WORKSPACE_REM * rem,
        width,
        start: startSlot?.getBoundingClientRect().width ?? 0,
        inset: overlay ? Number.parseFloat(getComputedStyle(overlay).paddingInlineStart) || 0 : 0,
      };
      setLayout((current) => (current.narrow === next.narrow && current.width === next.width
        && current.start === next.start && current.inset === next.inset ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    // The start column narrows between 64rem and 80rem: the end column's cap follows it.
    const startSlot = root.querySelector("[data-workspace-slot=start]");
    if (startSlot) observer.observe(startSlot);
    return () => observer.disconnect();
  }, [rootRef]);
  return layout;
}

/** The separator along the end column's start edge: drag it, or use the arrows (Left widens, Right narrows),
 *  Home (narrowest) and End (widest). */
function EndSeparator({ resize, width, max }: Readonly<{ resize: WorkspaceEndResize; width: number; max: number | null }>) {
  const drag = React.useRef<{ x: number; width: number } | null>(null);
  const clamp = (value: number) => Math.max(resize.min, Math.min(max ?? value, Math.round(value)));
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={resize.label}
      aria-valuenow={width}
      aria-valuemin={resize.min}
      aria-valuemax={max ?? undefined}
      tabIndex={0}
      className={styles.endSeparator}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width };
      }}
      onPointerMove={(event) => {
        if (drag.current) resize.onChange(clamp(drag.current.width - (event.clientX - drag.current.x)));
      }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onKeyDown={(event) => {
        const next = event.key === "ArrowLeft" ? width + RESIZE_STEP
          : event.key === "ArrowRight" ? width - RESIZE_STEP
          : event.key === "Home" ? resize.min
          : event.key === "End" && max !== null ? max
          : null;
        if (next === null) return;
        event.preventDefault();
        resize.onChange(clamp(next));
      }}
    />
  );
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
