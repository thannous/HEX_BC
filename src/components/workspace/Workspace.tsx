"use client";

import * as React from "react";

import { useDashboardAssistant } from "@/components/assistant/dock-context";
import { usePageAlone } from "@/components/shell/page-alone";
import { useIsNarrowViewport } from "@/hooks/useIsTablet";
import { cn } from "@/lib/utils";

import { useWorkspaceKeptHosts, WorkspaceKeptPanels, workspaceKeptParts } from "./WorkspaceKeptPanels";
import { usePlanOnlyKey, WorkspacePlanOnlyToggle } from "./WorkspacePlanOnly";
import { WorkspaceResizeGrip } from "./WorkspaceResizeGrip";
import { useWorkspaceStoredSize } from "./useWorkspaceSizes";
import { WorkspaceWindowLinkScope } from "./WorkspaceWindowLink";
import styles from "./workspace.module.css";

/** Marks an element F6 and Shift+F6 cycle through: the canvas, each panel, the tabs and the toolbar. Custom slot
 *  content joins the cycle with this attribute (and tabIndex={-1} when it holds nothing focusable). */
export const WORKSPACE_PANE_ATTRIBUTE = "data-workspace-pane";

// Where the side panels become bottom sheets: the workspace's own width, as the container queries of
// workspace.module.css, so an open shell sidebar counts.
const NARROW_WORKSPACE_REM = 64;
// Except a workspace with rails, wide enough for a column of windows and too short for sheets (a phone held sideways):
// stacked sheets would leave a list less than a row and cover the plan, so it keeps its rails and windows. A workspace
// without rails has its toolbar at the bottom and nowhere to fold its columns: it keeps its sheets. The comments of
// this folder say « from 64rem » and « under 64rem » for the two layouts: that workspace is in the first.
const SIDEWAYS_WORKSPACE_REM = { minWidth: 40, maxHeight: 30 };

/** A bottom sheet under 64rem: how the frame folds it and opens it again, when the member last used it and whether a
 *  screen holds it as it is. */
type WorkspaceSheet = {
  fold: () => void; unfold: () => void; usedAt: () => number; held: () => boolean;
  /** Marks the sheet used now (a hold that ends). */
  touch?: () => void;
};
/** The sheets of a Workspace: those open, by the identity of their panel, and those the frame folded, with the sheet it
 *  folded each one for. The frame alone knows its folds: a sheet is never asked. */
type WorkspaceSheets = {
  open: Map<object, WorkspaceSheet>;
  folded: Map<object, { sheet: WorkspaceSheet; for: object }>;
};

/** A sheet's order of use, when its screen keeps it (see WorkspacePanelControl): it outlives a frame mounted again. */
export type WorkspaceSheetOrder = { usedAt: () => number; use: () => void };

// When a panel was last opened or touched, across every Workspace of the page: only the order counts.
let sheetUses = 0;
/** A new mark of use, later than every one before it. */
export function nextSheetUse(): number {
  sheetUses += 1;
  return sheetUses;
}
const WorkspaceContext = React.createContext<{
  narrow: boolean; sheets: WorkspaceSheets | null; assistantSheet: boolean;
  /** From 64rem, with an end rail: the end column holds windows the rail opens and closes. */
  windowed: boolean;
  /** « Plan seul » is on: the plan has the whole screen. */
  planOnly: boolean;
}>({ narrow: false, sheets: null, assistantSheet: false, windowed: false, planOnly: false });

/** « Plan seul » as a rail shows it: the frame keeps the state, the rail draws the toggle. */
export type WorkspaceRailPlanOnly = { on: boolean; toggle: () => void; buttonRef: React.RefObject<HTMLButtonElement | null> };

/** Which rail a WorkspaceRail stands in: its tooltips open towards the canvas, and the start rail ends with « Plan seul ». */
export const WorkspaceRailContext = React.createContext<{ side: "start" | "end"; planOnly: WorkspaceRailPlanOnly | null } | null>(null);

/** Marks a part of the `notice` slot that warns: « Plan seul » keeps it, as it keeps an alert (workspace.module.css). */
export const WORKSPACE_WARNS_ATTRIBUTE = "data-workspace-warns";

/** On the Workspace's root while it is narrower than 64rem and keeps no rails (WORKSPACE_SIDEWAYS_ATTRIBUTE), from its
 *  first measured render: its side slots are then bottom sheets, not columns. What measures the free canvas (and a journey) reads this, never where a box sits. */
export const WORKSPACE_NARROW_ATTRIBUTE = "data-workspace-narrow";

/** On the root of a Workspace with rails that keeps its rails and windows under 64rem: at least 40rem wide and under
 *  30rem tall (a phone held sideways). The stylesheet's rules for that layout, and what places a bar in it, read this. */
export const WORKSPACE_SIDEWAYS_ATTRIBUTE = "data-workspace-sideways";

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

/** Whether the surrounding Workspace lays its side slots as bottom sheets: narrower than 64rem, unless it keeps its
 *  rails (WORKSPACE_SIDEWAYS_ATTRIBUTE); false outside a Workspace and before it is measured. */
export function useWorkspaceNarrow(): boolean {
  return React.useContext(WorkspaceContext).narrow;
}

/**
 * Whether the surrounding Workspace shows its end column as windows: from 64rem, with an `endRail`. A panel there is
 * closed whole (no folded heading left over the plan) and carries a close button; its rail button opens it again.
 */
export function useWorkspaceWindowed(): boolean {
  return React.useContext(WorkspaceContext).windowed;
}

/** Whether the surrounding Workspace is in « Plan seul »: a part of `topEnd` that stands only there reads it. */
export function useWorkspacePlanOnly(): boolean {
  return React.useContext(WorkspaceContext).planOnly;
}

/**
 * Whether a folded sheet gives way to the assistant: under 64rem the open assistant is the sheet in use, so the frame's
 * sheets folded to their headings leave it their room, and come back once it folds. A sheet a screen holds stays.
 */
export function useWorkspaceSheetGivesWay(): boolean {
  const { narrow, assistantSheet } = React.useContext(WorkspaceContext);
  return narrow && assistantSheet;
}

/**
 * Under 64rem, one sheet at a time, so the plan keeps the screen and the sheet shown its height: the sheet used last
 * stays open and the others fold. A sheet the member or the screen opens is the one used last; one that mounts open (with
 * its frame, or later, once what it shows has loaded) keeps the order kept for it, since mounting is never a use: with
 * several open, the one opened or touched last stays (tree order only among sheets never used). A sheet a screen
 * holds as it is (`locked`) neither folds nor is folded: its task needs it, and it shows beside the other; once the hold
 * ends, the rule applies again.
 * The frame keeps which sheets it folded, and for which: once the workspace turns wide it opens them again, and when the
 * sheet that took a place is folded or leaves the page (by the member or the screen), the sheet it folded last comes
 * back, so opening a sheet and folding it leaves the plan as it was. A sheet that opens again by any other way (the
 * member, the screen, a hold) is no longer the frame's fold. Called by WorkspacePanel and useWorkspaceToolSheet.
 */
export function useWorkspaceSheet(open: boolean, sheet: WorkspaceSheet) {
  const { narrow, sheets } = React.useContext(WorkspaceContext);
  const [id] = React.useState(() => ({}));
  const held = sheet.held();
  const latest = React.useRef({ sheet, open, narrow, mounted: true });
  React.useLayoutEffect(() => { latest.current = { ...latest.current, sheet, open, narrow }; });
  // Mounted again too (StrictMode's second mount, a Suspense boundary shown again): dev and production alike. Before
  // the passive cleanups below: a sheet that leaves the page counts as folded.
  React.useLayoutEffect(() => {
    latest.current.mounted = true;
    return () => { latest.current.mounted = false; };
  }, []);
  // A hold that ends leaves its sheet the one used last: its task just ended there (a trace drawn, a symbol found).
  const heldBefore = React.useRef(held);
  React.useEffect(() => {
    if (heldBefore.current && !held) latest.current.sheet.touch?.();
    heldBefore.current = held;
  }, [held]);
  React.useEffect(() => {
    if (!narrow || !open || !sheets) return;
    const self: WorkspaceSheet = {
      fold: () => latest.current.sheet.fold(), unfold: () => latest.current.sheet.unfold(),
      usedAt: () => latest.current.sheet.usedAt(), held: () => latest.current.sheet.held(),
    };
    // Open again by another way than the frame's: no longer its fold, and the screen is told so.
    if (sheets.folded.delete(id)) self.unfold();
    // Held sheets stay whatever happens and decide nothing: among the others, the one used last stays.
    const others = [...sheets.open].filter(([, other]) => !other.held());
    if (!held) {
      const later = others.find(([, other]) => other.usedAt() > self.usedAt());
      if (later) {
        sheets.folded.set(id, { sheet: self, for: later[0] });
        self.fold();
      } else for (const [otherId, other] of others) {
        sheets.folded.set(otherId, { sheet: other, for: id });
        other.fold();
      }
    }
    sheets.open.set(id, self);
    return () => {
      sheets.open.delete(id);
      // Still open on the page (a hold that ends, the workspace turning wide): nothing to give back here.
      const now = latest.current;
      if ((now.mounted && now.open) || (now.mounted && !now.narrow) || sheets.folded.has(id)) return;
      // Folded by the member or the screen, or gone from the page: the sheet it folded last comes back.
      const mine = [...sheets.folded].filter(([, fold]) => fold.for === id)
        .sort(([, a], [, b]) => b.sheet.usedAt() - a.sheet.usedAt());
      const back = mine[0];
      if (!back) return;
      sheets.folded.delete(back[0]);
      back[1].sheet.unfold();
    };
  }, [narrow, open, sheets, held, id]);
  // The workspace turned wide: what the frame folded opens again.
  React.useEffect(() => {
    if (narrow || !sheets?.folded.delete(id)) return;
    latest.current.sheet.unfold();
  }, [narrow, sheets, id]);
  // Gone from the page while the frame had folded it: its fold ends with it, and the screen is told, so a fold of the
  // frame never outlives what it was made for.
  React.useEffect(() => () => {
    if (sheets?.folded.delete(id)) latest.current.sheet.unfold();
  }, [sheets, id]);
}

/**
 * The same rule for a tool's own panel laid in a side slot without a WorkspacePanel (it opens from the toolbar and has
 * no folded state): open under 64rem, it is the one sheet, the others fold; when another sheet opens, `close` closes
 * it, and nothing comes back (the frame knows its own folds); closed by the member, the sheet it folded comes back.
 * `held` while a task of the panel waits for a gesture on the plan (its
 * instruction is in the panel): held like a `locked` WorkspacePanel, it neither folds nor is folded, and shows beside
 * the other sheet. `order`: the screen's state that keeps whether the tool is open keeps when it was used too, so a frame
 * mounted again keeps the sheet used last open; without it, the order lives here.
 */
export function useWorkspaceToolSheet(open: boolean, close: () => void, held = false, order?: WorkspaceSheetOrder) {
  const used = React.useRef(0);
  const use = () => {
    if (order) order.use();
    else used.current = nextSheetUse();
  };
  // Before the sheet below registers: opened now, it is the one used last. Mounted open, it keeps the order kept for it:
  // mounting is never a use.
  const wasOpen = React.useRef(open);
  React.useEffect(() => {
    if (open && !wasOpen.current) use();
    wasOpen.current = open;
  });
  useWorkspaceSheet(open, {
    fold: close, unfold: () => {}, usedAt: () => order ? order.usedAt() : used.current, held: () => held, touch: use,
  });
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
  /** One task alone beside the plan: the other side's column leaves the screen, mounted, and comes back as it was. Under
   *  64rem this side's sheet then spans the width. */
  onlySide?: "start" | "end";
  /** Bottom centre: the WorkspaceToolbar. */
  bottom?: React.ReactNode;
  /** The bars and cards a tool lays over the plan: above the toolbar and, under 64rem, above the bottom sheets, so that
   *  they come and go without moving a sheet under the member's finger. */
  aboveSheets?: React.ReactNode;
  /** Top edge: the WorkspaceTabs of the open documents. */
  top?: React.ReactNode;
  /** Top end, opposite the tabs: a WorkspaceStrip with the screen's name and its main action. */
  topEnd?: React.ReactNode;
  /** Top start, right after the tabs: a control of the document itself (a search field over the plan), which stays in
   *  « Plan seul » where the tabs leave. Its pointer and keys are the document's, as the canvas's are. */
  topTools?: React.ReactNode;
  /** Top centre of the canvas, under the top row: a WorkspaceNote about the document (loading, unavailable). Several
   *  notes stack. In « Plan seul » only what warns stays: a toned note, a strip given `warns`, an alert, or what holds
   *  one of them. */
  notice?: React.ReactNode;
  /** From 64rem, makes the end column as wide as the screen keeps it, for results that need more than the token's
   *  width, with a separator along its start edge (pointer, arrows, Home and End). The column never grows so wide
   *  that the canvas between the columns keeps less than a third of the workspace. A column of windows (`endRail`)
   *  has its separator without it, its width kept by the frame. */
  endResize?: WorkspaceEndResize;
  /**
   * From 64rem, a column of windows (`endRail`) laid in zones: the column takes the workspace's height and its parts
   * share it, each by its `--workspace-zone-share` (1 by default), never below its `--workspace-zone-min-block-size`
   * (its heading by default); when their minimums do not fit, the column scrolls rather than squeezing them, and a
   * rail button brings the window it opens into view. A part a grip sized keeps its height. Groups of windows
   * (WorkspaceWindowDock, WorkspaceWindowTabs) are parts of their own. Without it, the column is as tall as its windows.
   */
  endZones?: boolean;
  /** Names the screen for the sizes the member gives its windows (the column's width), kept in this browser:
   *  « detail-poste ». Without it they last as long as the frame. Each window's height is kept under its own id. */
  sizesKey?: string;
  /** False when the canvas holds no plan to give the screen to (a sentence): no « Plan seul » then. */
  planOnly?: boolean;
  /** From 64rem, a bar of icons along the start edge, as tall as the workspace: the plan's tools, in a WorkspaceRail.
   *  « Plan seul » joins its end, and the bar stays in « Plan seul ». Under 64rem it is not shown: the screen keeps its
   *  tools in `bottom`. A screen that has rails gives them on every render (null content aside), so the frame keeps
   *  its structure. */
  startRail?: React.ReactNode;
  /** From 64rem, a bar of icons along the end edge: one WorkspaceRailWindow per window of `end`, which then opens
   *  against it as a single column of windows (WorkspacePanel closes whole there). It leaves in « Plan seul ». */
  endRail?: React.ReactNode;
  /** Told whether the workspace is narrower than 64rem, in the same update as the frame's own: a screen that lays its
   *  slots out differently on each side (rails from 64rem) keeps it in a state. */
  onNarrowChange?: (narrow: boolean) => void;
  /** Keeps the panels of `start` and `end` mounted when the screen lays them in the other slot (by width, on each side
   *  of 64rem): each keyed element of the two slots, in an array or a fragment, is one panel wherever it is given, never
   *  mounted again as it moves, and keeps its state, its elements (what is typed in them), its scroll offsets and,
   *  where the browser moves an element whole (Element.moveBefore), the focus. The slots show the same panels in the
   *  given order; each one stands in a box of its own that lays out as nothing (display: contents), which the frame's
   *  rules and what reads a slot's parts (workspaceSlotParts) see through. Their effects run in the order they would in
   *  the slots. Given on every render; without it the slots hold what they are given, as given. On the server and while
   *  the page hydrates the slots hold their panels as without it (the same HTML); once hydrated the frame lays them in
   *  their boxes at once, which mounts each one a second time, once, before any gesture (useWorkspaceKeptHosts). */
  keepPanels?: boolean;
  className?: string;
};

/**
 * A tool screen where the drawing fills the area and the tools float over it (docs/design/workspace.md).
 * F6 moves the focus to the next pane (canvas, tabs, top strip, start panels, end panels, toolbar) and Shift+F6
 * to the previous one, as desktop applications cycle their panes; each pane gets back the element it last focused.
 * With rails (from 64rem) the order is the one read across the screen: canvas, start rail, tabs, top strip, the open
 * windows in the order of the end rail, end rail.
 *
 * « Plan seul » (the toggle beside the toolbar, or M) gives the plan the whole screen: the panels, the tabs, the notices
 * that do not warn and the shell around the page leave; the strip, the toolbar, the warnings and the assistant stay. Everything
 * left keeps its state, so coming back is exact. It starts off on every mount: only the member's gesture turns it on.
 */
export function Workspace({
  canvasLabel, canvas, start, end, onlySide, bottom, aboveSheets, top, topEnd, topTools, notice, endResize, endZones = false, sizesKey, planOnly: offersPlanOnly = true,
  startRail, endRail, onNarrowChange, keepPanels = false, className,
}: Readonly<WorkspaceProps>) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const keptHosts = useWorkspaceKeptHosts(keepPanels);
  const startSlotRef = React.useRef<HTMLDivElement>(null);
  const endSlotRef = React.useRef<HTMLDivElement>(null);
  usePaneCycling(rootRef);
  // The rails exist from 64rem, or on a phone held sideways; the frame around them stays whatever the width, so
  // nothing inside is mounted again.
  const railed = startRail !== undefined || endRail !== undefined;
  const [layout, measureLayout] = useLayoutWidths(rootRef, onNarrowChange, Boolean(startRail) || Boolean(endRail));
  const narrow = layout.narrow;
  const showsStartRail = !narrow && Boolean(startRail);
  const showsEndRail = !narrow && Boolean(endRail);
  // The rails take their room once they show: the end column's cap counts them.
  React.useLayoutEffect(() => measureLayout(), [measureLayout, showsStartRail, showsEndRail]);
  const [planOnlyChosen, setPlanOnly] = React.useState(false);
  // A screen that stops offering « Plan seul » (its plan gone) drops the choice: it never comes back by itself.
  if (!offersPlanOnly && planOnlyChosen) setPlanOnly(false);
  const planOnly = offersPlanOnly && planOnlyChosen;
  const toggleRef = React.useRef<HTMLButtonElement>(null);
  const togglePlanOnly = React.useCallback(() => setPlanOnly((current) => !current), []);
  usePlanOnlyKey(rootRef, offersPlanOnly ? togglePlanOnly : null);
  usePageAlone(planOnly);
  useFocusLeavesHiddenParts(planOnly, toggleRef);
  const [sheets] = React.useState<WorkspaceSheets>(() => ({ open: new Map(), folded: new Map() }));
  // The frame leaves (a viewer mounted again, another frame in its place): its folds end with it, every one told to its
  // screen, before its sheets' own cleanups run (a deleted tree's cleanups run parent first).
  React.useEffect(() => () => {
    const folds = [...sheets.folded.values()];
    sheets.folded.clear();
    for (const fold of folds) fold.sheet.unfold();
  }, [sheets]);
  // Under 64rem, while the assistant is open as this frame's sheet in use (AssistantSheet).
  const [assistantSheet, setAssistantSheet] = React.useState(false);
  const context = React.useMemo(() => ({ narrow, sheets, assistantSheet, windowed: showsEndRail, planOnly }),
    [narrow, sheets, assistantSheet, showsEndRail, planOnly]);
  // « Plan seul » stands at the end of the start rail when there is one, else beside the toolbar.
  const railPlanOnly = showsStartRail && offersPlanOnly;
  const startRailContext = React.useMemo(() => ({ side: "start" as const,
    planOnly: railPlanOnly ? { on: planOnly, toggle: togglePlanOnly, buttonRef: toggleRef } : null }),
  [railPlanOnly, planOnly, togglePlanOnly]);
  const windowsWidth = useWindowsWidth(rootRef, sizesKey, layout, Boolean(end) && showsEndRail && !endResize, Boolean(endResize));
  const resizable = endResize && end && !narrow ? endResize : null;
  const widest = resizable ? widestEnd(layout, resizable.min) : null;
  const endMax = resizable?.max === undefined ? widest : Math.max(resizable.min, Math.min(resizable.max, widest ?? resizable.max));
  const endWidth = resizable ? Math.max(resizable.min, Math.min(resizable.value, endMax ?? resizable.value))
    : windowsWidth?.chosen ?? null;
  const assistant = useAssistantPlaces();
  const startSlot = start ? (
    <div ref={startSlotRef} className={cn(styles.slot, styles.start)} data-workspace-slot="start" hidden={planOnly || onlySide === "end"}>
      {keptHosts ? null : start}
    </div>
  ) : null;
  // A column laid in zones scrolls: its separator stands beside it, in a room of its own over the same cell, or the
  // scroll would clip it.
  const zones = endZones && showsEndRail;
  const columnGrip = resizable && endWidth !== null ? (
    <WorkspaceResizeGrip axis="inline" grows={-1} label={resizable.label} value={endWidth} min={resizable.min} max={endMax}
      onCommit={resizable.onChange} />
  ) : windowsWidth ? (
    <WorkspaceResizeGrip axis="inline" grows={-1} label="Largeur des fenêtres" value={windowsWidth.value} min={windowsWidth.min}
      max={windowsWidth.max} automatic={windowsWidth.chosen === null} onPreview={windowsWidth.preview}
      onRevert={windowsWidth.revert} onCommit={windowsWidth.commit} onReset={windowsWidth.reset} />
  ) : null;
  const endSlot = end ? (
    <div ref={endSlotRef} className={cn(styles.slot, styles.end)} data-workspace-slot="end" hidden={planOnly || onlySide === "start"}
      data-workspace-zones={zones ? "" : undefined}>
      {zones ? null : columnGrip}
      {keptHosts ? null : end}
    </div>
  ) : null;
  const endGripRoom = end && zones && columnGrip ? (
    <div className={styles.endGripRoom} data-workspace-end-grip="" hidden={planOnly}>{columnGrip}</div>
  ) : null;
  // Kept panels stand where the slots stand in the frame, after them and before the bottom slot and the assistant: their
  // effects run when the slots' own would.
  const keptPanels = keptHosts ? (
    <WorkspaceKeptPanels hosts={keptHosts} start={workspaceKeptParts(start, "start")} end={workspaceKeptParts(end, "end")}
      startShown={Boolean(start)} endShown={Boolean(end)} slots={{ start: startSlotRef, end: endSlotRef }} rootRef={rootRef} />
  ) : null;
  // The assistant's entry beside the toolbar only in « Plan seul »: elsewhere it is in the shell's status bar.
  const assistantEntry = assistant && planOnly;
  const planOnlyCorner = offersPlanOnly && !railPlanOnly;
  // A :has() followed by the universal child selector invalidates large tables on every text edit.
  const hasCorners = assistantEntry || planOnlyCorner;
  // The same slot whatever the width, placed by the stylesheet: a length being typed in a card survives the frame
  // crossing 64rem (a window resized, a tablet turned).
  const aboveSheetsSlot = aboveSheets ? (
    <div key="above-sheets" className={cn(styles.slot, styles.aboveSheets)} data-workspace-slot="above-sheets">{aboveSheets}</div>
  ) : null;
  const bottomSlot = bottom || hasCorners ? (
    <div key="bottom" className={cn(styles.slot, styles.bottom)} data-workspace-slot="bottom"
      data-workspace-corners={hasCorners ? "" : undefined}>
      {planOnlyCorner ? (
        <div className={cn(styles.corner, styles.planOnlyRoom)} data-workspace-corner="">
          <WorkspacePlanOnlyToggle on={planOnly} onToggle={togglePlanOnly} buttonRef={toggleRef} />
        </div>
      ) : null}
      {bottom}
      {assistantEntry ? (
        <div ref={assistant.entry} className={cn(styles.corner, styles.assistantEntry)} data-workspace-corner=""
          data-workspace-assistant-entry="" />
      ) : null}
    </div>
  ) : null;
  const assistantSlot = assistant ? (
    // A slot of its own: under 64rem the room the assistant's sheet holds counts among the floating parts.
    <div key="assistant" ref={assistant.place} className={styles.assistantPlace} data-workspace-assistant="" data-workspace-slot="assistant">
      <div className={styles.assistantRoom} data-workspace-assistant-room="" />
      <AssistantSheet onShown={setAssistantSheet} />
    </div>
  ) : null;
  // The overlay's parts as children of their own, the kept panels among them only once laid: on the server and while
  // the page hydrates the frame's tree is a plain frame's, so React's ids (useId) are the same; the keys of the bottom
  // slot and the assistant keep them mounted when the kept panels come in before them.
  const overlay = React.createElement("div", {
    className: styles.overlay, "data-workspace-overlay": "", "data-workspace-rails": showsStartRail || showsEndRail ? "" : undefined,
  },
  top || topEnd || topTools ? (
    <div className={styles.topRow} hidden={planOnly && !topEnd && !topTools}>
      {top ? <div className={cn(styles.slot, styles.top)} data-workspace-slot="top" hidden={planOnly}>{top}</div> : null}
      {topTools ? <div className={cn(styles.slot, styles.topTools)} data-workspace-slot="top-tools">{topTools}</div> : null}
      {topEnd ? (
        <div className={cn(styles.slot, styles.topEnd)} data-workspace-slot="top-end">{topEnd}</div>
      ) : null}
    </div>
  ) : null,
  notice ? (
    <div className={cn(styles.slot, styles.notice)} data-workspace-slot="notice">
      {notice}
    </div>
  ) : null,
  startSlot, endSlot, endGripRoom, ...(keptPanels ? [keptPanels] : []), aboveSheetsSlot, bottomSlot, assistantSlot);
  return (
    <WorkspaceContext.Provider value={context}>
      <WorkspaceWindowLinkScope>
      <div
        ref={rootRef}
        className={cn(styles.root, className)}
        data-workspace=""
        data-plan-only={planOnly ? "" : undefined}
        {...{ [WORKSPACE_NARROW_ATTRIBUTE]: narrow ? "" : undefined, [WORKSPACE_SIDEWAYS_ATTRIBUTE]: layout.sideways ? "" : undefined }}
        style={endWidth === null ? undefined : ({ "--workspace-end-size": `${endWidth}px` } as React.CSSProperties)}
      >
        <div className={styles.canvas} role="region" aria-label={canvasLabel} tabIndex={-1} {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}>
          {canvas}
        </div>
        {railed ? (
          // The rails stand outside the overlay's grid, on each side of it: its columns and its inset stay as they are.
          <div className={styles.frame} data-workspace-frame="">
            {showsStartRail ? (
              <div className={cn(styles.slot, styles.railSlot)} data-workspace-slot="rail-start">
                <WorkspaceRailContext.Provider value={startRailContext}>{startRail}</WorkspaceRailContext.Provider>
              </div>
            ) : null}
            {overlay}
            {showsEndRail ? (
              <div className={cn(styles.slot, styles.railSlot)} data-workspace-slot="rail-end" hidden={planOnly}>
                <WorkspaceRailContext.Provider value={END_RAIL}>{endRail}</WorkspaceRailContext.Provider>
              </div>
            ) : null}
          </div>
        ) : overlay}
      </div>
      </WorkspaceWindowLinkScope>
    </WorkspaceContext.Provider>
  );
}

/** When « Plan seul » hides the part that holds the focus, the focus goes to the toggle, which stays. */
function useFocusLeavesHiddenParts(planOnly: boolean, toggleRef: React.RefObject<HTMLButtonElement | null>) {
  React.useLayoutEffect(() => {
    const active = document.activeElement;
    if (!planOnly || !(active instanceof HTMLElement) || active === document.body) return;
    const hidden = active.closest("[hidden]") !== null
      || (typeof active.checkVisibility === "function" && !active.checkVisibility());
    if (hidden) toggleRef.current?.focus();
  }, [planOnly, toggleRef]);
}

/**
 * Where the assistant goes on a tool screen, when the dashboard has one: its entry beside the toolbar (in « Plan seul »,
 * where the shell's status bar that holds it steps aside), and its panel's place over the canvas, above the toolbar and between the panels (a sheet under 64rem). The panel lays
 * itself over that place without entering it: the frame's zones never overlap and the canvas never moves. Without an assistant
 * (the hosted site) neither exists and nothing shifts.
 */
function useAssistantPlaces() {
  const assistant = useDashboardAssistant();
  return assistant ? { place: assistant.setWorkspacePlace, entry: assistant.setWorkspaceEntry } : null;
}

const END_RAIL = { side: "end" as const, planOnly: null };

const noOpenChange = () => () => {};
const folded = () => false;

/**
 * Under 64rem the open assistant is one of the frame's sheets, the one in use: it follows their rule, one open at a
 * time. Opening it folds the sheet open, and the sheets' headings give way to it (`useWorkspaceSheetGivesWay`); folding
 * it brings them and that sheet back; opening a panel from another control folds the assistant. From 64rem it floats
 * over the canvas and folds nothing. It renders nothing.
 */
function AssistantSheet({ onShown }: { onShown(shown: boolean): void }) {
  const assistant = useDashboardAssistant();
  const open = React.useSyncExternalStore(assistant?.subscribeOpen ?? noOpenChange, assistant?.isOpen ?? folded, folded);
  const narrowWindow = useIsNarrowViewport();
  const fold = React.useCallback(() => assistant?.fold?.(), [assistant]);
  const shown = open && narrowWindow;
  useWorkspaceToolSheet(shown, fold);
  React.useEffect(() => onShown(shown), [onShown, shown]);
  return null;
}

type LayoutWidths = {
  narrow: boolean;
  /** Under 64rem with its rails kept (WORKSPACE_SIDEWAYS_ATTRIBUTE). */
  sideways: boolean;
  width: number; start: number; inset: number;
  /** The rails' slots, side by side: from 64rem the canvas lies between them. */
  rails: number;
  /** The end column's width by its token at this width (--workspace-panel-width-end, compact under 80rem), in pixels. */
  endToken: number;
};

/** The widest the end column may be: the canvas between the columns (and between the rails) keeps a third of the
 *  workspace. Null until the workspace is laid out. */
function widestEnd(layout: LayoutWidths, min: number): number | null {
  if (layout.width === 0) return null;
  return Math.max(min, Math.floor((layout.width * 2) / 3 - layout.start - layout.rails - 4 * layout.inset));
}

// Where the side columns take their full token width (workspace.module.css), and that width when no token is read.
const WIDE_WORKSPACE_REM = 80;
const END_TOKEN_REM = 20;
const END_TOKEN_COMPACT_REM = 18;

/** The end column's token width at this workspace width, read from the stylesheet (tokens.css), in pixels. */
function endToken(root: HTMLElement, width: number, rem: number): number {
  const wide = width >= WIDE_WORKSPACE_REM * rem;
  const raw = getComputedStyle(root).getPropertyValue(wide ? "--workspace-panel-width-end" : "--workspace-panel-width-end-compact").trim();
  const value = Number.parseFloat(raw);
  if (Number.isFinite(value) && raw.endsWith("rem")) return Math.round(value * rem);
  if (Number.isFinite(value) && raw.endsWith("px")) return Math.round(value);
  return Math.round((wide ? END_TOKEN_REM : END_TOKEN_COMPACT_REM) * rem);
}

/**
 * The width of a column of windows (from 64rem, with an end rail, when the screen keeps no width itself): the token's
 * until the member drags its separator, then the width he chose, kept in this browser under the screen's `sizesKey`.
 * Never under the token, never so wide that the canvas keeps less than a third of the workspace. A drag shows each
 * width on the frame's root (the property the column reads) without rendering the frame again; the width is kept when
 * the drag ends, and a drag cancelled (or cut short: the grip gone under 64rem) puts the width the frame draws back.
 * Null when the frame has no such column; `held` when the screen keeps the column's width itself (`endResize`).
 */
function useWindowsWidth(rootRef: React.RefObject<HTMLDivElement | null>, sizesKey: string | undefined, layout: LayoutWidths,
  on: boolean, held: boolean) {
  const [stored, setStored] = useWorkspaceStoredSize(sizesKey ? `colonne:${sizesKey}` : null);
  const min = layout.endToken;
  const max = widestEnd(layout, min);
  const chosen = stored === null ? null : Math.max(min, Math.min(stored, max ?? stored));
  // What the frame draws now, read when a drag ends without its width: after this render's commit, not during it.
  const drawn = React.useRef({ on, held, chosen });
  React.useLayoutEffect(() => { drawn.current = { on, held, chosen }; });
  const revert = React.useCallback(() => {
    const root = rootRef.current;
    const now = drawn.current;
    if (!root || now.held) return;
    if (now.on && now.chosen !== null) root.style.setProperty("--workspace-end-size", `${now.chosen}px`);
    else root.style.removeProperty("--workspace-end-size");
  }, [rootRef]);
  const preview = React.useCallback((width: number) => {
    rootRef.current?.style.setProperty("--workspace-end-size", `${width}px`);
  }, [rootRef]);
  const commit = React.useCallback((width: number) => setStored(width), [setStored]);
  const reset = React.useCallback(() => {
    rootRef.current?.style.removeProperty("--workspace-end-size");
    setStored(null);
  }, [rootRef, setStored]);
  if (!on) return null;
  return { value: chosen ?? min, chosen, min, max, preview, commit, reset, revert };
}

/** The frame's widths, measured as it resizes; and a way to measure them again (the rails just shown). */
function useLayoutWidths(rootRef: React.RefObject<HTMLDivElement | null>, onNarrowChange: ((narrow: boolean) => void) | undefined,
  railed: boolean): [LayoutWidths, () => void] {
  const [layout, setLayout] = React.useState<LayoutWidths>({
    narrow: false, sideways: false, width: 0, start: 0, inset: 0, rails: 0, endToken: END_TOKEN_REM * 16,
  });
  const again = React.useRef<() => void>(() => {});
  const measureAgain = React.useCallback(() => again.current(), []);
  const tell = React.useRef(onNarrowChange);
  React.useLayoutEffect(() => { tell.current = onNarrowChange; });
  React.useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // What the screen was last told: a frame mounted again tells it anew, in the update that sets its own state, so the
    // screen and the frame never draw two different widths.
    let told: boolean | null = null;
    const say = (narrow: boolean) => {
      if (told === narrow) return;
      told = narrow;
      tell.current?.(narrow);
    };
    const measure = () => {
      const { width, height } = root.getBoundingClientRect();
      // Not laid out (hidden, or no layout engine): the wide default for a frame never measured; one measured before
      // (a frame hidden for a while) says nothing, and the screen keeps the layout it had.
      if (width === 0) {
        if (told === null) say(false);
        return;
      }
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const overlay = root.querySelector<HTMLElement>("[data-workspace-overlay]");
      const startSlot = root.querySelector<HTMLElement>("[data-workspace-slot=start]");
      const rails = [...root.querySelectorAll<HTMLElement>("[data-workspace-slot^=rail-]")]
        .reduce((sum, slot) => sum + slot.getBoundingClientRect().width, 0);
      const sideways = railed && width < NARROW_WORKSPACE_REM * rem && width >= SIDEWAYS_WORKSPACE_REM.minWidth * rem
        && height < SIDEWAYS_WORKSPACE_REM.maxHeight * rem;
      const next = {
        narrow: width < NARROW_WORKSPACE_REM * rem && !sideways,
        sideways,
        width,
        start: startSlot?.getBoundingClientRect().width ?? 0,
        inset: overlay ? Number.parseFloat(getComputedStyle(overlay).paddingInlineStart) || 0 : 0,
        rails: Math.round(rails),
        endToken: endToken(root, width, rem),
      };
      say(next.narrow);
      setLayout((current) => (current.narrow === next.narrow && current.sideways === next.sideways && current.width === next.width && current.start === next.start
        && current.inset === next.inset && current.rails === next.rails && current.endToken === next.endToken ? current : next));
    };
    again.current = measure;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    // The start column narrows between 64rem and 80rem: the end column's cap follows it.
    const startSlot = root.querySelector("[data-workspace-slot=start]");
    if (startSlot) observer.observe(startSlot);
    return () => {
      observer.disconnect();
      again.current = () => {};
    };
  }, [rootRef, railed]);
  return [layout, measureAgain];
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
