"use client";

import * as React from "react";

/**
 * A window of the end column shown as a tab of a shared zone (WorkspaceWindowTabs), from 64rem: the zone shows one window
 * at a time, under a row of tabs, and the window's own open state (its control, kept by its screen or its scope) says
 * whether it is open. The one opened or touched last among those open is the tab shown; opening one closes the others,
 * but a window a task holds open (`held`) stays open. While a task holds a window, it is the tab shown and the others
 * are refused, their tabs and rail buttons saying why (its `held`): what the task asks (a gesture on the plan, its
 * instruction and « Annuler ») is never left behind another tab.
 */
export type WorkspaceWindowTab = {
  /** The window's id in the page: its tab names it (`aria-controls`), its rail button too. */
  id: string;
  /** The window's title: the tab's accessible name and tooltip, the zone's cross (« Fermer Repères du poste »). */
  label: string;
  /** What the tab shows beside its icon: « Repères ». */
  short: string;
  /** The window's icon, the one of its rail button. */
  icon: React.ReactNode;
  /** A count on the tab, as on its rail button. */
  badge?: React.ReactNode;
  /** The badge counts what waits for the member. */
  attention?: boolean;
  /** Offered for what the screen shows: a window not offered has no tab, and stays hidden. */
  offered: boolean;
  open: boolean;
  set: (open: boolean) => void;
  /** When the window was last opened or touched (WorkspacePanelControl `usedAt`). */
  usedAt: () => number;
  /** Why a task holds the window open now: neither its tab's cross nor its rail button closes it then, and no other
   *  window of the zone is shown before the task ends. */
  held?: string | null;
};

export type WorkspaceWindowTabsState = {
  /** The tabs offered, in the zone's order. */
  tabs: readonly WorkspaceWindowTab[];
  /** Every window the zone holds, offered or not. */
  members: readonly string[];
  /** The window shown, null while the zone is closed. */
  shown: string | null;
  /** Shows a window: it opens, the others close (those not held). Refused while another window is held. */
  select: (id: string) => void;
  /** Its rail button: shows the window, or closes the zone when it is the one shown. */
  toggle: (id: string) => void;
  /** Closes the zone: every window open in it closes, except those held. */
  close: () => void;
};

export const WorkspaceWindowTabsContext = React.createContext<WorkspaceWindowTabsState | null>(null);

/** The id of a window's tab in its zone. */
export const workspaceWindowTabId = (windowId: string) => `${windowId}-onglet`;

/**
 * The state of a zone of tabbed windows, for the screen that lays them (`on` from 64rem, where the end column holds
 * windows; null otherwise: each window is then itself). Give it to WorkspaceWindowTabsContext around the Workspace: the
 * zone, the windows and their rail buttons read it there.
 */
export function useWorkspaceWindowTabs(windows: readonly WorkspaceWindowTab[], on: boolean): WorkspaceWindowTabsState | null {
  // A window already open, shown again from its tab, is marked used: the zone must draw it, though nothing else changed.
  const [, redraw] = React.useReducer((count: number) => count + 1, 0);
  const tabs = windows.filter((tab) => tab.offered);
  // A window held stands in front of the others.
  const open = tabs.filter((tab) => tab.open);
  const held = open.filter((tab) => tab.held);
  const shownTab = on ? (held.length ? held : open)
    .reduce<WorkspaceWindowTab | null>((last, tab) => (last === null || tab.usedAt() > last.usedAt() ? tab : last), null) : null;
  const shown = shownTab?.id ?? null;
  const latest = React.useRef(windows);
  React.useLayoutEffect(() => { latest.current = windows; });
  const openKey = windows.filter((tab) => tab.open).map((tab) => tab.id).join(" ");
  // One window at a time: the one shown closes the others, those held aside.
  React.useEffect(() => {
    if (!shown) return;
    for (const tab of latest.current) if (tab.id !== shown && tab.open && !tab.held) tab.set(false);
  }, [shown, openKey]);
  const select = React.useCallback((id: string) => {
    const tab = latest.current.find((each) => each.id === id);
    // Held among the windows offered, as the tabs and the rail buttons read it: one no longer offered refuses nothing.
    if (!tab || (!tab.held && latest.current.some((each) => each.offered && each.open && each.held))) return;
    tab.set(true);
    redraw();
  }, []);
  const close = React.useCallback(() => {
    for (const tab of latest.current) if (tab.open && !tab.held) tab.set(false);
  }, []);
  if (!on) return null;
  return {
    tabs, members: windows.map((tab) => tab.id), shown, select, close,
    toggle: (id) => (id === shown ? close() : select(id)),
  };
}

/** Within a zone of tabs, the tab of the window `id`: its id, and whether it is the one shown; null outside a zone. */
export function useWorkspaceWindowTab(id: string | undefined): { tabId: string; shown: boolean } | null {
  const zone = React.useContext(WorkspaceWindowTabsContext);
  if (!zone || !id || !zone.members.includes(id)) return null;
  return { tabId: workspaceWindowTabId(id), shown: zone.shown === id };
}

/**
 * Brings the window that holds the element `id` into view where its column scrolls (Workspace `endZones`): once it is
 * drawn, smoothly unless the member asks for less motion. Elsewhere nothing moves.
 */
export function revealWorkspaceWindow(id: string) {
  if (typeof window === "undefined") return;
  window.requestAnimationFrame(() => {
    const element = document.getElementById(id);
    const zone = element?.closest<HTMLElement>("[data-workspace-window], [data-workspace-group]");
    if (!element || !zone || zone.hidden || !zone.closest("[data-workspace-zones]")) return;
    const still = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    zone.scrollIntoView?.({ block: "nearest", behavior: still ? "auto" : "smooth" });
  });
}
