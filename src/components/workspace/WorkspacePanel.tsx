"use client";

import * as React from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";

import { WORKSPACE_PANE_ATTRIBUTE } from "./Workspace";
import styles from "./workspace.module.css";

export type WorkspacePanelProps = {
  /** The heading: it names the panel's region and its collapse button. */
  title: string;
  /** Saves the member's collapse choice in this browser under this key, e.g. "takeoff-review.layers". */
  persistKey?: string;
  /** Collapsed when nothing was chosen yet. Under 64rem a panel always starts collapsed. */
  defaultCollapsed?: boolean;
  /** Controls the collapse from the screen, e.g. to open the properties when something is selected. */
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  /** Buttons beside the heading (filter, add…). They stay visible while the panel is collapsed. */
  actions?: React.ReactNode;
  headingLevel?: 2 | 3;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
};

const STORAGE_PREFIX = "workspace-panel-collapsed:";
const STORAGE_EVENT = "workspace-panel-storage";
// The breakpoint where the side panels become bottom sheets (workspace.module.css).
const NARROW_QUERY = "(width < 64rem)";

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(STORAGE_PREFIX + key);
  } catch {
    return null;
  }
}

function writeStored(key: string, collapsed: boolean) {
  try {
    window.localStorage.setItem(STORAGE_PREFIX + key, collapsed ? "true" : "false");
  } catch {
    // Optional storage: the choice holds until the page reloads.
  }
  window.dispatchEvent(new Event(STORAGE_EVENT));
}

function subscribeStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(STORAGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(STORAGE_EVENT, onChange);
  };
}

function subscribeNarrow(onChange: () => void) {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

const serverNull = () => null;
const serverFalse = () => false;

/** The collapse choice saved for this key: true, false, or null when none (or no key). */
function useStoredCollapsed(key: string | undefined): boolean | null {
  const raw = React.useSyncExternalStore(
    subscribeStorage,
    () => (key ? readStored(key) : null),
    serverNull,
  );
  return raw === null ? null : raw === "true";
}

function useNarrowWorkspace(): boolean {
  return React.useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW_QUERY).matches, serverFalse);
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
  actions,
  headingLevel = 2,
  className,
  bodyClassName,
  children,
}: Readonly<WorkspacePanelProps>) {
  const headingId = React.useId();
  const stored = useStoredCollapsed(persistKey);
  const narrow = useNarrowWorkspace();
  const [localChoice, setLocalChoice] = React.useState<boolean | null>(null);
  const choice = persistKey ? stored : localChoice;
  const isCollapsed = collapsed ?? choice ?? (narrow || defaultCollapsed);
  const Heading = headingLevel === 2 ? "h2" : "h3";

  const onOpenChange = (open: boolean) => {
    const next = !open;
    if (collapsed === undefined) {
      if (persistKey) writeStored(persistKey, next);
      else setLocalChoice(next);
    }
    onCollapsedChange?.(next);
  };

  return (
    <Collapsible
      open={!isCollapsed}
      onOpenChange={onOpenChange}
      render={<section />}
      aria-labelledby={headingId}
      tabIndex={-1}
      className={cn(styles.panel, className)}
      {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}
    >
      <div className={styles.panelHeader}>
        <Heading id={headingId} className={styles.panelHeading}>
          <CollapsibleTrigger className={styles.panelToggle}>
            <span className={styles.panelTitle}>{title}</span>
            <ChevronDown aria-hidden="true" className={cn(styles.panelChevron, "size-4")} />
          </CollapsibleTrigger>
        </Heading>
        {actions ? <div className={styles.panelActions}>{actions}</div> : null}
      </div>
      <CollapsiblePanel keepMounted className={cn(styles.panelBody, bodyClassName)}>
        {children}
      </CollapsiblePanel>
    </Collapsible>
  );
}
