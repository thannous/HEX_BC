"use client";

import * as React from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";

import {
  nextSheetUse, useWorkspaceNarrow, useWorkspaceSheet, useWorkspaceSheetGivesWay, useWorkspaceWindowed, WORKSPACE_PANE_ATTRIBUTE,
} from "./Workspace";
import { workspaceGivesFocusBack } from "./WorkspaceKeptPanels";
import { focusWindowButton, WorkspaceWindowClose, WorkspaceWindowIcon } from "./WorkspaceRail";
import { useWorkspaceWindowLink } from "./WorkspaceWindowLink";
import { WorkspaceWindowGrip } from "./WorkspaceResizeGrip";
import type { WorkspacePanelControl } from "./useWorkspacePanels";
import { useWorkspaceWindowTab } from "./workspaceWindowTabs";
import styles from "./workspace.module.css";

export type WorkspacePanelProps = {
  /** The heading: it names the panel's region and its collapse button. */
  title: string;
  /** As a window, the start of the title its narrow heading shows (« Poste » of « Poste sélectionné »), still read whole. */
  shownTitle?: string;
  /** As a window (from 64rem), the icon of its button in the end rail, shown before its title (WorkspaceWindowIcon).
   *  Under 64rem the heading keeps its title alone. */
  icon?: React.ReactNode;
  /** The panel's id in the page: what the rail button of a window names (`aria-controls`). */
  id?: string;
  /** Stable identifier for keyboard navigation, independent of the displayed heading. */
  panelKey?: string;
  /** Escape folds this panel and returns focus to its heading. */
  closeOnEscape?: boolean;
  /** Saves the member's collapse choice in this browser under this key, e.g. "takeoff-review.layers".
   *  Ignored while `control` controls the panel: the screen then keeps the state. */
  persistKey?: string;
  /** Collapsed when nothing was chosen yet. In a Workspace narrower than 64rem, a panel without a choice
   *  (saved, or made since the page opened) starts collapsed. */
  defaultCollapsed?: boolean;
  /** The screen controls the panel (to open the properties when something is selected): the control useWorkspacePanels
   *  or useWorkspacePanel makes, the only way, so the frame's folds under 64rem stay apart from the member's choices and
   *  the screen still knows the one open state the panel shows. Without it, the panel keeps its own state. */
  control?: WorkspacePanelControl;
  /** Keeps the panel as it is, open or collapsed, and says why, e.g. while a task on the plan needs it so: its
   *  heading button stays reachable, announced disabled and described by this reason, which shows whole under the
   *  heading, folded or open. */
  locked?: string;
  /** The heading is a title, not a button: the screen folds the panel by a button of its own, among the `actions`. */
  plainHeading?: boolean;
  /** Buttons beside the heading (filter, add…). They stay visible while the panel is collapsed. */
  actions?: React.ReactNode;
  /** A count beside the title, « 2 / 4 »: it describes the collapse button without renaming it. When the count
   *  is part of what the title says, put it in `title` instead. */
  count?: React.ReactNode;
  /** As a window, a grip along its foot sizes it; false for a window whose height its group gives (WorkspaceWindowDock). */
  resizable?: boolean;
  /** Pinned under the scrolling body and shown only while the panel is open: a decision bar, previous / next. */
  footer?: React.ReactNode;
  headingLevel?: 2 | 3;
  /** « complementary » makes the panel an aside, for a detail beside the work (the picked element); a named
   *  region by default. */
  landmark?: "region" | "complementary";
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
};

const STORAGE_PREFIX = "workspace-panel-collapsed:";
// When each saved panel was last used, for this page's life: its choice outlives a frame mounted again, so does its order.
const persistedUses = new Map<string, number>();
const STORAGE_EVENT = "workspace-panel-storage";

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(STORAGE_PREFIX + key);
  } catch {
    return null;
  }
}

/** Saves the choice; false when the browser refuses it (blocked storage, full quota). */
function writeStored(key: string, collapsed: boolean): boolean {
  let saved = true;
  try {
    window.localStorage.setItem(STORAGE_PREFIX + key, collapsed ? "true" : "false");
  } catch {
    saved = false;
  }
  window.dispatchEvent(new Event(STORAGE_EVENT));
  return saved;
}

function subscribeStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(STORAGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(STORAGE_EVENT, onChange);
  };
}

const serverNull = () => null;

/** The collapse choice saved for this key: true, false, or null when none (or no key). */
function useStoredCollapsed(key: string | undefined): boolean | null {
  const raw = React.useSyncExternalStore(
    subscribeStorage,
    () => (key ? readStored(key) : null),
    serverNull,
  );
  return raw === null ? null : raw === "true";
}

/**
 * A floating panel of a Workspace: a named region whose heading button collapses it to that heading
 * (disclosure pattern: aria-expanded, aria-controls). Its body scrolls on its own and stays mounted while
 * collapsed, so a tree keeps what was expanded and a field what was typed.
 *
 * In a workspace that shows its end column as windows (an `endRail`, from 64rem), the panel is a window: its heading is
 * a title with a cross, its rail button (WorkspaceRailWindow) is its disclosure, and closed it leaves the screen whole,
 * no heading kept over the plan; still mounted, as when collapsed. A grip along its foot gives it the height the member
 * drags, kept in this browser under its `id`. Hovered, a window is linked to its rail button (WorkspaceWindowLink).
 * In a zone of tabs (WorkspaceWindowTabs, from 64rem), the window is its tab's panel: shown while its tab is, without
 * frame, grip or cross (the zone's), its heading read, not shown, and its `actions` in a slim row.
 */
export function WorkspacePanel({
  title,
  shownTitle,
  icon,
  id,
  panelKey,
  closeOnEscape,
  persistKey,
  defaultCollapsed = false,
  control,
  locked,
  plainHeading = false,
  actions,
  count,
  footer,
  resizable = true,
  headingLevel = 2,
  landmark = "region",
  className,
  bodyClassName,
  children,
}: Readonly<WorkspacePanelProps>) {
  const headingId = React.useId();
  const countId = React.useId();
  const lockId = React.useId();
  const stored = useStoredCollapsed(persistKey);
  const narrow = useWorkspaceNarrow();
  const windowed = useWorkspaceWindowed();
  const [localChoice, setLocalChoice] = React.useState<boolean | null>(null);
  // A choice the browser would not save still holds in memory until the page reloads.
  const choice = persistKey ? localChoice ?? stored : localChoice;
  // Without a screen controlling it, the frame's fold stays here, apart from the member's choice: never saved.
  const [ownFrameFold, setOwnFrameFold] = React.useState(false);
  const frameFolded = control ? control.frameFolded : ownFrameFold;
  const screenChoice = control?.choice;
  const chosenOpen = control ? screenChoice : choice === null ? undefined : !choice;
  const isCollapsed = frameFolded || (chosenOpen === undefined ? narrow || defaultCollapsed : !chosenOpen);
  // Folded to its heading under 64rem, it gives the assistant in use its room; a held sheet keeps its place.
  const givesWay = useWorkspaceSheetGivesWay() && isCollapsed && !locked;
  const panelRef = React.useRef<HTMLDivElement>(null);
  const toggleRef = React.useRef<HTMLButtonElement>(null);
  // When the member last opened or touched the panel, or the screen asked it open: the sheet used last is the one kept.
  // Kept by the screen's control, or for a saved panel by its key, so a frame mounted again elects the sheet used last;
  // otherwise here (such a panel's choice does not outlive it either).
  const used = React.useRef(0);
  const touch = () => {
    if (control) control.use();
    else if (persistKey) persistedUses.set(persistKey, nextSheetUse());
    else used.current = nextSheetUse();
  };
  const usedAt = () => control ? control.usedAt() : persistKey ? persistedUses.get(persistKey) ?? 0 : used.current;
  // A focus the frame moves itself (a fold under the member's focus, the focus a kept panel's move gave back) is no use
  // of the panel.
  const frameMovesFocus = React.useRef(false);
  const focusTouch = () => {
    if (!frameMovesFocus.current && !workspaceGivesFocusBack()) touch();
  };
  const Heading = headingLevel === 2 ? "h2" : "h3";
  // Zero is a count worth showing.
  const hasCount = count !== undefined && count !== null && count !== false && count !== "";
  const describedBy = [hasCount ? countId : null, locked ? lockId : null].filter(Boolean).join(" ") || undefined;

  const onOpenChange = (open: boolean) => {
    if (open) touch();
    if (control) {
      control.set(open);
      return;
    }
    setOwnFrameFold(false);
    const next = !open;
    if (persistKey) setLocalChoice(writeStored(persistKey, next) ? null : next);
    else setLocalChoice(next);
  };
  useWorkspaceSheet(!isCollapsed, {
    fold: () => {
      if (locked) return;
      // Folded under the member's focus: the focus goes to the heading's button, still shown, never to the page.
      const holdsFocus = panelRef.current?.contains(document.activeElement) ?? false;
      if (control) control.frame(true);
      else setOwnFrameFold(true);
      if (!holdsFocus) return;
      frameMovesFocus.current = true;
      try {
        toggleRef.current?.focus({ preventScroll: true });
      } finally {
        frameMovesFocus.current = false;
      }
    },
    unfold: () => {
      if (control) control.frame(false);
      else setOwnFrameFold(false);
    },
    usedAt,
    held: () => Boolean(locked),
    touch,
  });
  // A window closed under the focus (by the screen, or a key): the focus goes to its button in the rail, never to a
  // part no longer shown.
  const tab = useWorkspaceWindowTab(id);
  const tabbed = windowed && tab !== null;
  const closedWindow = windowed && (tabbed ? !tab.shown : isCollapsed);
  const link = useWorkspaceWindowLink();
  React.useLayoutEffect(() => {
    const panel = panelRef.current;
    if (closedWindow && panel?.contains(document.activeElement)) focusWindowButton(panel);
  }, [closedWindow]);

  return (
    <Collapsible
      open={!isCollapsed}
      onOpenChange={onOpenChange}
      disabled={Boolean(locked)}
      render={tabbed ? <section role="tabpanel" /> : landmark === "complementary" ? <aside /> : <section />}
      ref={panelRef}
      id={id}
      aria-labelledby={tabbed ? tab.tabId : headingId}
      data-workspace-panel={panelKey}
      data-workspace-window={windowed && !tabbed ? "" : undefined}
      data-workspace-tabbed={tabbed ? "" : undefined}
      onKeyDown={closeOnEscape ? (event) => {
        if (event.key !== "Escape" || event.defaultPrevented || document.fullscreenElement || locked || isCollapsed) return;
        event.stopPropagation();
        onOpenChange(false);
        toggleRef.current?.focus({ preventScroll: true });
      } : undefined}
      hidden={givesWay || closedWindow || undefined}
      tabIndex={-1}
      onPointerDownCapture={touch}
      onFocusCapture={focusTouch}
      {...(windowed && !tabbed ? link : null)}
      className={cn(styles.panel, className)}
      {...(tabbed ? null : { [WORKSPACE_PANE_ATTRIBUTE]: "" })}
    >
      <div className={styles.panelClip}>
        <div className={styles.panelHeader} data-actions={actions ? "" : undefined}>
          {windowed && icon && !tabbed ? <WorkspaceWindowIcon icon={icon} /> : null}
          <Heading id={headingId} className={styles.panelHeading}>
            {windowed || plainHeading ? <span className={cn(styles.panelTitle, styles.windowTitle)}>
              {shownTitle ? <>{shownTitle}{" "}<span className="sr-only">{title.slice(shownTitle.length).trim()}</span></> : title}
            </span> : (
              <CollapsibleTrigger ref={toggleRef} className={styles.panelToggle} aria-describedby={describedBy}>
                <span className={styles.panelTitle}>{title}</span>
                <ChevronDown aria-hidden="true" className={cn(styles.panelChevron, "size-4")} />
              </CollapsibleTrigger>
            )}
          </Heading>
          {hasCount ? <span id={countId} className={styles.panelCount}>{count}</span> : null}
          {actions ? <div className={styles.panelActions}>{actions}</div> : null}
          {windowed && !tabbed ? <WorkspaceWindowClose title={title} onClose={() => onOpenChange(false)} disabled={Boolean(locked)}
            describedBy={locked ? lockId : undefined} /> : null}
        </div>
        {/* Why the panel stays as it is, read under its heading, folded or open: a pen has no hover to find it. */}
        {locked ? <p id={lockId} className={styles.panelLocked}>{locked}</p> : null}
        <CollapsiblePanel keepMounted className={cn(styles.panelBody, bodyClassName)}>
          {children}
        </CollapsiblePanel>
        {footer ? <div className={styles.panelFooter} hidden={isCollapsed}>{footer}</div> : null}
      </div>
      {windowed && !tabbed && resizable ? <WorkspaceWindowGrip sizeKey={id ?? panelKey ?? title} title={title} /> : null}
    </Collapsible>
  );
}
