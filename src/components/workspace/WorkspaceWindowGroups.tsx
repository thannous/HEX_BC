"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

import { useWorkspaceWindowed, WORKSPACE_PANE_ATTRIBUTE } from "./Workspace";
import { WORKSPACE_GROUP_BODY_ATTRIBUTE } from "./WorkspaceKeptPanels";
import { WorkspaceWindowClose, WorkspaceWindowIcon } from "./WorkspaceRail";
import { WorkspaceWindowGrip } from "./WorkspaceResizeGrip";
import { useWorkspaceWindowLink } from "./WorkspaceWindowLink";
import { WorkspaceWindowTabsContext, workspaceWindowTabId } from "./workspaceWindowTabs";
import styles from "./workspace.module.css";

/**
 * Windows of the end column drawn as one, from 64rem (Workspace `endZones`): a list and the detail of its row, docked
 * under it in a single frame, as a mail client shows a message under its list. Each window keeps its rail button, its
 * heading and its state; a window docked under another shown one has a slim heading (its title read, not shown) after
 * a hairline. The frame's grip, along its foot, gives the whole its height; a window inside keeps its own grip only
 * where the screen leaves it (WorkspacePanel `resizable`). `hidden` while none of its windows is open. Give its windows
 * as its children, each keyed: with Workspace `keepPanels`, each one stays mounted as it moves between the group and a
 * slot across 64rem. `after`: what the frame draws over its windows (a decorative line between them).
 */
export function WorkspaceWindowDock({ id, label, hidden = false, after, className, children }: Readonly<{
  /** The frame's id: its height is kept under it. */
  id: string;
  /** Names its grip: « Hauteur de la fenêtre « Postes » ». */
  label: string;
  hidden?: boolean;
  after?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}>) {
  const windowed = useWorkspaceWindowed();
  return (
    <div id={id} className={cn(styles.windowDock, className)} data-workspace-group="dock" hidden={hidden}>
      <div className={styles.windowGroupBody} {...{ [WORKSPACE_GROUP_BODY_ATTRIBUTE]: "" }}>{children}</div>
      {after}
      {windowed ? <WorkspaceWindowGrip sizeKey={id} title={label} /> : null}
    </div>
  );
}
WorkspaceWindowDock.workspaceWindowGroup = true;

/**
 * One zone of the end column for several windows, from 64rem: the window shown under a row of tabs (its icon, a short
 * name, its count), the others hidden, still mounted. The tabs follow the tablist pattern (← → Début Fin, the tab chosen
 * shown at once); the cross closes the zone, named after the window shown, and gives the focus to its rail button. The
 * state is the screen's (useWorkspaceWindowTabs, given by WorkspaceWindowTabsContext): each window's rail button shows
 * its tab, or closes the zone when its tab is shown; a window not offered has no tab. Hidden while no window is open.
 * Give its windows as its children, each keyed (see WorkspaceWindowDock); each one reads its tab (useWorkspaceWindowTab)
 * and becomes its tab panel: no frame, no heading row of its own, no grip.
 */
export function WorkspaceWindowTabs({ id, label, className, children }: Readonly<{
  id: string;
  /** Names the zone and its tab list: « Fenêtres du poste ». */
  label: string;
  className?: string;
  children?: React.ReactNode;
}>) {
  const zone = React.useContext(WorkspaceWindowTabsContext);
  const windowed = useWorkspaceWindowed();
  const link = useWorkspaceWindowLink();
  const heldId = React.useId();
  const tabs = zone?.tabs ?? [];
  const shown = tabs.find((tab) => tab.id === zone?.shown) ?? null;
  const list = React.useRef<HTMLDivElement>(null);
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!zone || event.altKey || event.ctrlKey || event.metaKey) return;
    const at = tabs.findIndex((tab) => tab.id === zone.shown);
    const next = event.key === "ArrowRight" ? (at + 1) % tabs.length : event.key === "ArrowLeft" ? (at - 1 + tabs.length) % tabs.length
      : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
    if (next < 0 || !tabs[next]) return;
    event.preventDefault();
    // While the window shown is held, the focus stays on its tab: the others are refused.
    if (shown?.held) return;
    zone.select(tabs[next].id);
    list.current?.querySelector<HTMLElement>(`#${CSS.escape(workspaceWindowTabId(tabs[next].id))}`)?.focus();
  };
  return (
    <section id={id} aria-label={label} hidden={!shown} tabIndex={-1} className={cn(styles.panel, styles.windowTabs, className)}
      data-workspace-group="tabs" data-workspace-window={windowed ? "" : undefined} {...(windowed ? link : null)}
      {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}>
      <div className={styles.panelClip}>
        <div className={styles.windowTabsHeader}>
          <div ref={list} role="tablist" aria-label={label} className={styles.windowTabList} onKeyDown={onKeyDown}>
            {tabs.map((tab) => {
              const selected = tab.id === shown?.id;
              // While the window shown is held, the others' tabs say why they cannot be shown.
              const refused = !selected && Boolean(shown?.held);
              const hasBadge = tab.badge !== undefined && tab.badge !== null && tab.badge !== false && tab.badge !== "";
              return (
                // eslint-disable-next-line mergeone/no-raw-primitive -- a tab whose panel is a window laid elsewhere: the house Tabs own their panels and their aria-controls.
                <button key={tab.id} type="button" role="tab" id={workspaceWindowTabId(tab.id)} aria-selected={selected}
                  aria-controls={tab.id} aria-label={tab.label} title={refused ? `${tab.label} · ${shown?.held}` : tab.label}
                  tabIndex={selected ? 0 : -1}
                  aria-disabled={refused || undefined} aria-describedby={refused ? heldId : undefined}
                  className={styles.windowTab} onClick={() => zone?.select(tab.id)}>
                  <WorkspaceWindowIcon icon={tab.icon} />
                  <span className={styles.windowTabLabel}>{tab.short}</span>
                  {hasBadge ? <span className={styles.windowTabBadge} data-attention={tab.attention ? "" : undefined}
                    aria-hidden="true">{tab.badge}</span> : null}
                </button>
              );
            })}
          </div>
          {shown ? <WorkspaceWindowClose title={shown.label} onClose={() => zone?.close()} disabled={Boolean(shown.held)}
            describedBy={shown.held ? heldId : undefined} /> : null}
          {shown?.held ? <span id={heldId} className="sr-only">{shown.held}</span> : null}
        </div>
        <div className={styles.windowGroupBody} {...{ [WORKSPACE_GROUP_BODY_ATTRIBUTE]: "" }}>{children}</div>
      </div>
    </section>
  );
}
WorkspaceWindowTabs.workspaceWindowGroup = true;
