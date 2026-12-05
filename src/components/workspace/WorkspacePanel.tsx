"use client";

import * as React from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";

import { useWorkspaceNarrow, useWorkspaceSheet, WORKSPACE_PANE_ATTRIBUTE } from "./Workspace";
import styles from "./workspace.module.css";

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
  onCollapsedChange?: (collapsed: boolean) => void;
  /** Keeps the panel as it is, open or collapsed, and says why, e.g. while a task on the plan needs it so: its
   *  heading button stays reachable, announced disabled, with this reason as its description and tooltip. */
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
  const isCollapsed = collapsed ?? choice ?? (narrow || defaultCollapsed);
  const Heading = headingLevel === 2 ? "h2" : "h3";
  // Zero is a count worth showing.
  const hasCount = count !== undefined && count !== null && count !== false && count !== "";
  const describedBy = [hasCount ? countId : null, locked ? lockId : null].filter(Boolean).join(" ") || undefined;

  const onOpenChange = (open: boolean) => {
    const next = !open;
    if (collapsed === undefined) {
      if (persistKey) setLocalChoice(writeStored(persistKey, next) ? null : next);
      else setLocalChoice(next);
    }
    onCollapsedChange?.(next);
  };
  // Under 64rem another sheet opening folds this one, for this visit only (a saved choice stays as the member left it).
  useWorkspaceSheet(!isCollapsed, () => {
    if (locked) return;
    if (collapsed === undefined) setLocalChoice(true);
    onCollapsedChange?.(true);
  });

  return (
    <Collapsible
      open={!isCollapsed}
      onOpenChange={onOpenChange}
      disabled={Boolean(locked)}
      render={landmark === "complementary" ? <aside /> : <section />}
      aria-labelledby={headingId}
      tabIndex={-1}
      className={cn(styles.panel, className)}
      {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}
    >
      <div className={styles.panelHeader}>
        <Heading id={headingId} className={styles.panelHeading}>
          <CollapsibleTrigger className={styles.panelToggle} aria-describedby={describedBy} title={locked || undefined}>
            <span className={styles.panelTitle}>{title}</span>
            <ChevronDown aria-hidden="true" className={cn(styles.panelChevron, "size-4")} />
          </CollapsibleTrigger>
        </Heading>
        {hasCount ? <span id={countId} className={styles.panelCount}>{count}</span> : null}
        {locked ? <span id={lockId} hidden>{locked}</span> : null}
        {actions ? <div className={styles.panelActions}>{actions}</div> : null}
      </div>
      <CollapsiblePanel keepMounted className={cn(styles.panelBody, bodyClassName)}>
        {children}
      </CollapsiblePanel>
      {footer ? <div className={styles.panelFooter} hidden={isCollapsed}>{footer}</div> : null}
    </Collapsible>
  );
}
