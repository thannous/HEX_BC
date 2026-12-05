"use client";

import * as React from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";

import { nextSheetUse, useWorkspaceNarrow, useWorkspaceSheet, WORKSPACE_PANE_ATTRIBUTE } from "./Workspace";
import styles from "./workspace.module.css";

/** Who changed a panel's open state: the frame (`byFrame`), to keep one sheet open under 64rem, or the member. */
export type WorkspacePanelChange = { byFrame: boolean };
const BY_FRAME: WorkspacePanelChange = { byFrame: true };

export type WorkspacePanelProps = {
  /** The heading: it names the panel's region and its collapse button. */
  title: string;
  /** Saves the member's collapse choice in this browser under this key, e.g. "takeoff-review.layers".
   *  Ignored while `collapsed` controls the panel: the screen then keeps the state. */
  persistKey?: string;
  /** Collapsed when nothing was chosen yet. In a Workspace narrower than 64rem, a panel without a choice
   *  (saved, or made since the page opened) starts collapsed. */
  defaultCollapsed?: boolean;
  /** Controls the collapse from the screen, e.g. to open the properties when something is selected. */
  collapsed?: boolean;
  /** Every change of the panel's open state, the member's and the frame's: under 64rem the frame folds a sheet to keep
   *  one open, and opens it again (`change.byFrame`). The screen's state stays the one truth, so a later « open » from
   *  the screen is a real change. A screen that saves its choices skips the frame's changes; one that keeps them in
   *  memory may keep them apart from the member's, so they never outlive the layout's defaults. */
  onCollapsedChange?: (collapsed: boolean, change?: WorkspacePanelChange) => void;
  /** Keeps the panel as it is, open or collapsed, and says why, e.g. while a task on the plan needs it so: its
   *  heading button stays reachable, announced disabled and described by this reason, which shows whole under the
   *  heading, folded or open. */
  locked?: string;
  /** Buttons beside the heading (filter, add…). They stay visible while the panel is collapsed. */
  actions?: React.ReactNode;
  /** A count beside the title, « 2 / 4 »: it describes the collapse button without renaming it. When the count
   *  is part of what the title says, put it in `title` instead. */
  count?: React.ReactNode;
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
 */
export function WorkspacePanel({
  title,
  persistKey,
  defaultCollapsed = false,
  collapsed,
  onCollapsedChange,
  locked,
  actions,
  count,
  footer,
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
  const [localChoice, setLocalChoice] = React.useState<boolean | null>(null);
  // A choice the browser would not save still holds in memory until the page reloads.
  const choice = persistKey ? localChoice ?? stored : localChoice;
  // Without a screen controlling it, the frame's fold stays here, apart from the member's choice: never saved.
  const [frameFolded, setFrameFolded] = React.useState(false);
  const controlled = collapsed !== undefined;
  const isCollapsed = controlled ? collapsed : frameFolded || (choice ?? (narrow || defaultCollapsed));
  const panelRef = React.useRef<HTMLDivElement>(null);
  const toggleRef = React.useRef<HTMLButtonElement>(null);
  // When the member last opened or touched the panel, or the screen opened it: the sheet used last is the one kept.
  const used = React.useRef(0);
  const touch = () => { used.current = nextSheetUse(); };
  const Heading = headingLevel === 2 ? "h2" : "h3";
  // Zero is a count worth showing.
  const hasCount = count !== undefined && count !== null && count !== false && count !== "";
  const describedBy = [hasCount ? countId : null, locked ? lockId : null].filter(Boolean).join(" ") || undefined;

  const onOpenChange = (open: boolean) => {
    const next = !open;
    if (!controlled) setFrameFolded(false);
    if (open) touch();
    if (collapsed === undefined) {
      if (persistKey) setLocalChoice(writeStored(persistKey, next) ? null : next);
      else setLocalChoice(next);
    }
    onCollapsedChange?.(next);
  };
  React.useEffect(() => {
    if (collapsed === false) used.current = nextSheetUse();
  }, [collapsed]);
  useWorkspaceSheet(!isCollapsed, {
    fold: () => {
      if (locked) return;
      // Folded under the member's focus: the focus goes to the heading's button, still shown, never to the page.
      const holdsFocus = panelRef.current?.contains(document.activeElement) ?? false;
      if (controlled) onCollapsedChange?.(true, BY_FRAME);
      else setFrameFolded(true);
      if (holdsFocus) toggleRef.current?.focus({ preventScroll: true });
    },
    unfold: () => {
      if (controlled) onCollapsedChange?.(false, BY_FRAME);
      else setFrameFolded(false);
    },
    usedAt: () => used.current,
    held: () => Boolean(locked),
  });

  return (
    <Collapsible
      open={!isCollapsed}
      onOpenChange={onOpenChange}
      disabled={Boolean(locked)}
      render={landmark === "complementary" ? <aside /> : <section />}
      ref={panelRef}
      aria-labelledby={headingId}
      tabIndex={-1}
      onPointerDownCapture={touch}
      onFocusCapture={touch}
      className={cn(styles.panel, className)}
      {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}
    >
      <div className={styles.panelHeader}>
        <Heading id={headingId} className={styles.panelHeading}>
          <CollapsibleTrigger ref={toggleRef} className={styles.panelToggle} aria-describedby={describedBy}>
            <span className={styles.panelTitle}>{title}</span>
            <ChevronDown aria-hidden="true" className={cn(styles.panelChevron, "size-4")} />
          </CollapsibleTrigger>
        </Heading>
        {hasCount ? <span id={countId} className={styles.panelCount}>{count}</span> : null}
        {actions ? <div className={styles.panelActions}>{actions}</div> : null}
      </div>
      {/* Why the panel stays as it is, read under its heading, folded or open: a pen has no hover to find it. */}
      {locked ? <p id={lockId} className={styles.panelLocked}>{locked}</p> : null}
      <CollapsiblePanel keepMounted className={cn(styles.panelBody, bodyClassName)}>
        {children}
      </CollapsiblePanel>
      {footer ? <div className={styles.panelFooter} hidden={isCollapsed}>{footer}</div> : null}
    </Collapsible>
  );
}
