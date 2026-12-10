"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import {
  COUNT_MARKS_HOLD, COUNT_MARKS_PANEL_ID, COUNT_MARKS_WINDOW_ICON, useCountMarksWaiting,
} from "@/components/takeoff/count-marks/CountMarksTools";
import { HAND_MEASURES_PANEL_ID, useHandMeasures } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { HAND_MEASURES_WINDOW_ICON } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import {
  useWorkspaceWindowTabs, WorkspaceWindowDock, WorkspaceWindowTabs, WorkspaceWindowTabsContext, type WorkspacePanels,
  type WorkspaceWindowTab,
} from "@/components/workspace";

import { ITEM_DETAIL_WINDOW_ICONS as ICONS } from "./itemDetailWindowIcons";
import type { ItemDetailWindow } from "./ItemDetailWorkspaceParts";
import styles from "./item-detail.module.css";

/**
 * The end column of the poste detail, from 64rem (layout of 2026-12-10): « Liste des postes » with the poste selected
 * docked under it, one block, then one zone of tabs for every other window of the column. The column shares its height
 * between them (about 40 / 60 of the block for the list and the poste, three quarters of the column for the block, a
 * quarter for the tabs), each part above its minimum, and scrolls when the minimums do not fit (item-detail.module.css,
 * Workspace `endZones`). Under 64rem nothing here applies: the windows are the sheets they were.
 */

/** The detail's panels the screen keeps the open state of: the queue of posts, the post itself, and what frames them
 *  (the review's ouvrages repérés and its frame, the quote's contribution). The tools' own panels are kept by their scopes. */
export const DETAIL_PANELS = ["postes", "poste", "findings", "recherche", "calques", "cadre", "apport"] as const;
type DetailPanel = (typeof DETAIL_PANELS)[number];

/** The windows' ids in the page, which their rail buttons name. */
export const WINDOW_IDS = { postes: "poste-detail-fenetre-postes", poste: "poste-detail-fenetre-poste", findings: "poste-detail-fenetre-ouvrages",
  recherche: "poste-detail-fenetre-recherche", calques: "poste-detail-fenetre-calques", cadre: "poste-detail-fenetre-cadre", apport: "poste-detail-fenetre-apport" } as const;

/** The ids of the block and of the zone of tabs. */
export const ITEM_DETAIL_ZONE_IDS = { block: "poste-detail-bloc-postes", tabs: "poste-detail-fenetres-onglets" } as const;

/** A window of the screen's own panels (useWorkspacePanels) as a tab of the zone. */
export function itemDetailPanelTab<Name extends string>(panels: WorkspacePanels<Name>, name: Name,
  tab: Pick<WorkspaceWindowTab, "id" | "label" | "short" | "icon" | "badge" | "attention" | "offered">): WorkspaceWindowTab {
  return {
    ...tab, open: panels.open[name] === true, set: (open) => panels.set(name, open), usedAt: panels.control(name).usedAt,
  };
}

/**
 * The screen's windows as the end rail and the zone of tabs show them, each one only while its window exists for the item
 * shown (`has`): the rail's first group (`main`: the list, the poste, the ouvrages repérés, the search), « Calques du
 * plan », what frames the reading (`context`), and the zone's tabs, in its order.
 */
export function itemDetailWindows(panels: WorkspacePanels<DetailPanel>, { has, toDecide, posteWarning, findings, searchCount }: {
  has: Record<DetailPanel, boolean>;
  /** The postes left to decide in the list. */
  toDecide: number;
  /** What the poste's tag warns of, if it does. */
  posteWarning: string | null;
  /** The ouvrages repérés. */
  findings: number;
  searchCount: number | undefined;
}) {
  const toggles = (name: DetailPanel) => ({ id: WINDOW_IDS[name], open: panels.open[name] === true,
    onToggle: () => panels.set(name, panels.open[name] !== true) });
  const main: ItemDetailWindow[] = [
    ...(has.postes ? [{ ...toggles("postes"), label: "Liste des postes", icon: ICONS.postes, badge: toDecide > 0 ? toDecide : undefined,
      attention: toDecide > 0, detail: toDecide > 0 ? `${toDecide} à décider` : undefined }] : []),
    ...(has.poste ? [{ ...toggles("poste"), label: "Poste sélectionné", icon: ICONS.poste, dot: posteWarning !== null,
      detail: posteWarning ?? undefined }] : []),
    ...(has.findings ? [{ ...toggles("findings"), label: "Autres ouvrages repérés", icon: ICONS.findings,
      badge: findings > 0 ? findings : undefined, detail: findings > 0 ? String(findings) : undefined }] : []),
    ...(has.recherche ? [{ ...toggles("recherche"), label: "Rechercher dans le plan", icon: ICONS.recherche, badge: searchCount }] : []),
  ];
  const context: ItemDetailWindow[] = [
    ...(has.cadre ? [{ ...toggles("cadre"), label: "Cadre de cette analyse", icon: ICONS.cadre }] : []),
    ...(has.apport ? [{ ...toggles("apport"), label: "Apport au devis", icon: ICONS.apport }] : []),
  ];
  const tab = (name: DetailPanel, label: string, short: string, badge?: number) => itemDetailPanelTab(panels, name,
    { id: WINDOW_IDS[name], label, short, icon: ICONS[name], badge, offered: has[name] });
  const tabs = [
    tab("findings", "Autres ouvrages repérés", "Ouvrages", findings > 0 ? findings : undefined),
    tab("recherche", "Rechercher dans le plan", "Recherche", searchCount),
    tab("calques", "Calques du plan", "Calques"),
    tab("cadre", "Cadre de cette analyse", "Cadre"),
    tab("apport", "Apport au devis", "Apport"),
  ];
  return { main, context, tabs, calques: has.calques ? toggles("calques") : null };
}

/**
 * The zone's state for what it holds: the screen's windows (`windows`, in the zone's order, « Mesures à la main » and
 * « Repères du poste » taken from their scopes after the first, where the item's tools are offered: `tools`), given to
 * the Workspace inside it, so the zone, the windows and their rail buttons read it. `on` from 64rem.
 */
export function ItemDetailWindowTabsScope({ on, tools, windows, children }: {
  on: boolean;
  tools: boolean;
  windows: readonly WorkspaceWindowTab[];
  children: ReactNode;
}) {
  const hand = useHandMeasures();
  const marks = useCountMarks();
  const waiting = useCountMarksWaiting();
  const [first, ...rest] = windows;
  const handTab: WorkspaceWindowTab[] = hand ? [{
    id: HAND_MEASURES_PANEL_ID, label: "Mesures à la main", short: "Mesures", icon: HAND_MEASURES_WINDOW_ICON,
    offered: tools && hand.status !== "refused", open: hand.panel.open, set: hand.panel.set, usedAt: hand.panel.usedAt,
  }] : [];
  const marksTab: WorkspaceWindowTab[] = marks ? [{
    id: COUNT_MARKS_PANEL_ID, label: "Repères du poste", short: "Repères", icon: COUNT_MARKS_WINDOW_ICON,
    offered: tools && marks.status !== "none" && marks.status !== "refused" && marks.status !== "sent-changed",
    open: marks.panel.open, set: marks.panel.set, usedAt: marks.panel.usedAt, held: waiting && marks.panel.open ? COUNT_MARKS_HOLD : null,
  }] : [];
  const zone = useWorkspaceWindowTabs([...(first ? [first] : []), ...handTab, ...marksTab, ...rest], on);
  return <WorkspaceWindowTabsContext.Provider value={zone}>{children}</WorkspaceWindowTabsContext.Provider>;
}

/**
 * The column from 64rem: the block of the list and the poste (hidden while both are closed), then the zone of tabs.
 * Null when it holds no window.
 */
export function itemDetailEndZones({ postes, poste, shown, tabs }: {
  postes: ReactNode; poste: ReactNode;
  /** Whether the list or the poste is open. */
  shown: boolean;
  tabs: readonly ReactNode[];
}) {
  if (!postes && !poste && !tabs.some(Boolean)) return null;
  return [
    <WorkspaceWindowDock key="bloc-postes" id={ITEM_DETAIL_ZONE_IDS.block} label="Postes" hidden={!shown} className={styles.posteDock}
      after={postes && poste ? <PosteConnector /> : null}>{postes}{poste}</WorkspaceWindowDock>,
    <WorkspaceWindowTabs key="onglets" id={ITEM_DETAIL_ZONE_IDS.tabs} label="Fenêtres du poste" className={styles.tabsZone}>
      {tabs}
    </WorkspaceWindowTabs>,
  ];
}

/** Where the line starts and stops, and where it stands, in the block's own box. */
function connectorPlace(block: HTMLElement) {
  const list = block.querySelector<HTMLElement>(`.${styles.postesWindow}`);
  const poste = block.querySelector<HTMLElement>(`.${styles.posteWindow}`);
  const row = list?.querySelector<HTMLElement>("[role=option][aria-selected=true]");
  if (!list || !poste || !row || list.hidden || poste.hidden) return null;
  let viewport: HTMLElement | null = row.parentElement;
  while (viewport && viewport !== list && !/(auto|scroll)/.test(getComputedStyle(viewport).overflowY)) viewport = viewport.parentElement;
  const box = block.getBoundingClientRect();
  const shown = (viewport ?? list).getBoundingClientRect();
  const at = row.getBoundingClientRect();
  // The detail's heading row: the line stops beside it.
  const heading = poste.querySelector<HTMLElement>("[data-actions]") ?? poste;
  const stop = heading.getBoundingClientRect().bottom;
  // Scrolled out of the list's view, the row is reached from the list's edge on its side.
  const start = Math.min(Math.max(at.top, shown.top), shown.bottom);
  if (stop <= start) return null;
  return { top: start - box.top - block.clientTop, height: stop - start, left: at.left - box.left - block.clientLeft };
}

/**
 * The ink line that ties the row chosen in « Liste des postes » to « Poste sélectionné » docked under it: it starts at
 * the row (its ink bar), or at the list's edge on the row's side when the row is scrolled out of view, and runs down the
 * block's start edge to the detail's heading. It follows the list's scroll, the block's size and the selection, read
 * once a frame at most. Decorative.
 */
function PosteConnector() {
  const line = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = line.current;
    const block = element?.parentElement;
    if (!element || !block) return;
    let frame = 0;
    const draw = () => {
      frame = 0;
      const place = connectorPlace(block);
      element.hidden = place === null;
      if (!place) return;
      element.style.setProperty("--poste-connector-top", `${Math.round(place.top)}px`);
      element.style.setProperty("--poste-connector-height", `${Math.round(place.height)}px`);
      element.style.setProperty("--poste-connector-left", `${Math.round(place.left)}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const sizes = new ResizeObserver(schedule);
    sizes.observe(block);
    const changes = new MutationObserver(schedule);
    changes.observe(block, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-selected", "hidden"] });
    // Scroll events do not bubble: caught on their way down to the list.
    block.addEventListener("scroll", schedule, true);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      changes.disconnect();
      block.removeEventListener("scroll", schedule, true);
    };
  }, []);
  return <span ref={line} aria-hidden="true" hidden className={styles.posteConnector} />;
}
