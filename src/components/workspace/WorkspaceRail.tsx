"use client";

import * as React from "react";
import { Toolbar, ToolbarButton, ToolbarGroup } from "@ui-sdk/react/toolbar";
import { Expand, Shrink, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { WORKSPACE_PANE_ATTRIBUTE, WorkspaceRailContext, type WorkspaceRailPlanOnly } from "./Workspace";
import { PLAN_ONLY_KEY } from "./WorkspacePlanOnly";
import { ToolTooltip, WorkspaceToolbarSeparator } from "./WorkspaceToolbar";
import { useWorkspaceRailWindowLink, windowButton } from "./WorkspaceWindowLink";
import { revealWorkspaceWindow, WorkspaceWindowTabsContext } from "./workspaceWindowTabs";
import styles from "./workspace.module.css";

/**
 * A bar of icons along one side of a Workspace, from 64rem (`startRail`: the plan's tools; `endRail`: its windows). A
 * vertical toolbar, one tab stop: Up and Down move between its tools, Home and End reach the ends. Each tool is an icon;
 * its name and its key show in a tooltip opened towards the canvas. `foot` stands at the bottom of the bar (the zoom);
 * in the start rail « Plan seul » comes last, after it. The kit's toolbar parts go inside: WorkspaceToolButton,
 * WorkspaceToolLink, WorkspaceToolbarSeparator, and WorkspaceRailGroup, WorkspaceRailWindow.
 */
export function WorkspaceRail({ label, foot, className, children }: Readonly<{
  /** Names the bar: « Outils du plan », « Fenêtres ». */
  label: string;
  /** What stands at the bottom of the bar, apart from the tools above. */
  foot?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}>) {
  const rail = React.useContext(WorkspaceRailContext);
  const planOnly = rail?.side === "start" ? rail.planOnly : null;
  return (
    <Toolbar orientation="vertical" aria-label={label} className={cn(styles.rail, className)} {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}>
      {children}
      {foot || planOnly ? (
        <div className={styles.railFoot}>
          {foot}
          {foot && planOnly ? <WorkspaceToolbarSeparator /> : null}
          {planOnly ? <RailPlanOnly planOnly={planOnly} /> : null}
        </div>
      ) : null}
    </Toolbar>
  );
}

/**
 * Tools of a rail that go together. A line parts a group from the group before it; a group left empty (none of its
 * tools offered for what is shown) takes no room and draws no line, so the screen lists its groups without counting.
 */
export function WorkspaceRailGroup({ label, children }: Readonly<{ label?: string; children?: React.ReactNode }>) {
  return <ToolbarGroup aria-label={label} className={styles.railGroup}>{children}</ToolbarGroup>;
}

/** « Plan seul » as the last tool of the start rail: the same toggle as beside a toolbar, its key in the tooltip. */
function RailPlanOnly({ planOnly }: Readonly<{ planOnly: WorkspaceRailPlanOnly }>) {
  const Icon = planOnly.on ? Shrink : Expand;
  return (
    <ToolTooltip
      label={planOnly.on ? "Afficher l’interface" : "Plan seul"}
      shortcut={PLAN_ONLY_KEY.toLowerCase()}
      icon={<Icon aria-hidden="true" />}
      trigger={<ToolbarButton ref={planOnly.buttonRef} onClick={planOnly.toggle} className={styles.tool}
        data-pressed={planOnly.on ? "" : undefined} />}
    />
  );
}

/**
 * The button of a window in the end rail: it opens the window against the rail and closes it (a disclosure:
 * `aria-expanded`, `aria-controls`). `badge` is a count drawn on the icon and `dot` a mark that something waits there;
 * `detail` says either in words (« 3 à décider »), read as the button's description without renaming it. `locked` keeps
 * the window as it is while a task needs it so, as a WorkspacePanel's `locked` does: the button stays reachable,
 * announced disabled and described by this reason (the window shows it under its heading). Hovered, or focused from
 * the keyboard, it is linked to its open window (WorkspaceWindowLink): the window is drawn round, the button's mark
 * thickens. `icon` is the window's own: its heading shows the same (WorkspacePanel `icon`, WorkspaceWindowIcon).
 * A window shown as a tab of a zone (WorkspaceWindowTabs) is open, for its button, while its tab is shown: the button
 * shows that tab, or closes the zone when it is shown. In a column laid in zones (Workspace `endZones`), the window
 * the button opens is brought into view.
 */
export function WorkspaceRailWindow({ label, icon, open, controls, onToggle, badge, dot = false, attention = false, detail, disabled, locked }: Readonly<{
  /** The window's title: it names the button. */
  label: string;
  icon: React.ReactNode;
  open: boolean;
  /** The id of the window (WorkspacePanel `id`), or of an element inside it. */
  controls: string;
  onToggle: () => void;
  badge?: React.ReactNode;
  dot?: boolean;
  /** The badge counts what waits for the member: drawn in the warning tone. */
  attention?: boolean;
  detail?: string;
  disabled?: boolean;
  /** Why the window stays as it is, open or closed, for now. */
  locked?: string;
}>) {
  const detailId = React.useId();
  const lockId = React.useId();
  const hasBadge = badge !== undefined && badge !== null && badge !== false && badge !== "";
  const link = useWorkspaceRailWindowLink();
  const zone = React.useContext(WorkspaceWindowTabsContext);
  const tab = zone?.tabs.some((each) => each.id === controls) ? zone : null;
  const shown = tab ? tab.shown === controls : open;
  // In a zone, the window shown held by a task: the other windows' buttons say why they cannot be shown.
  const holder = tab?.tabs.find((each) => each.id === tab.shown && each.held);
  const held = tab && !shown ? holder?.held ?? undefined : locked;
  const describedBy = [detail ? detailId : null, held ? lockId : null].filter(Boolean).join(" ") || undefined;
  return (
    <ToolTooltip
      label={label}
      icon={<>
        {icon}
        {hasBadge ? <span className={styles.railBadge} data-attention={attention ? "" : undefined} aria-hidden="true">{badge}</span>
          : dot ? <span className={styles.railDot} aria-hidden="true" /> : null}
        {detail ? <span id={detailId} className="sr-only">{detail}</span> : null}
        {held ? <span id={lockId} className="sr-only">{held}</span> : null}
      </>}
      trigger={<ToolbarButton disabled={disabled || Boolean(held)} aria-expanded={shown} aria-controls={controls}
        onClick={() => {
          if (tab) tab.toggle(controls);
          else onToggle();
          if (!shown) revealWorkspaceWindow(controls);
        }}
        aria-describedby={describedBy} className={styles.tool} data-window="" {...link} />}
    />
  );
}

/**
 * A window's icon before its title: the very icon of its button in the end rail, on the same sand, so the eye pairs the
 * window with its button. Said by the title, never read.
 */
export function WorkspaceWindowIcon({ icon }: Readonly<{ icon: React.ReactNode }>) {
  return <span className={styles.windowIcon} aria-hidden="true">{icon}</span>;
}

/** Gives the focus to the rail button of the window `from` stands in, when the window closes under the focus. */
export function focusWindowButton(from: Element | null) {
  if (from) windowButton(from)?.focus({ preventScroll: true });
}

/**
 * The cross that closes a window from its heading, for a window drawn outside WorkspacePanel (which has its own). The
 * focus goes to the window's button in the rail, where the window opens again.
 */
export function WorkspaceWindowClose({ title, onClose, disabled, describedBy }: Readonly<{
  /** The window's title: « Fermer Postes ». */
  title: string;
  onClose: () => void;
  /** The window is held open (a task needs it): the cross stays reachable, and `describedBy` says why. */
  disabled?: boolean;
  describedBy?: string;
}>) {
  return (
    <Button type="button" variant="ghost" size="icon" className={styles.windowClose} aria-label={`Fermer ${title}`}
      aria-disabled={disabled || undefined} aria-describedby={describedBy}
      onClick={(event) => {
        if (disabled) return;
        const button = windowButton(event.currentTarget);
        onClose();
        button?.focus({ preventScroll: true });
      }}>
      <X aria-hidden="true" />
    </Button>
  );
}
