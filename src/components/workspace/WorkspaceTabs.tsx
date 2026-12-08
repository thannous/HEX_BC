"use client";

import * as React from "react";
import { Tabs, TabsList, TabsTab } from "@ui-sdk/react/tabs";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { WORKSPACE_PANE_ATTRIBUTE } from "./Workspace";
import styles from "./workspace.module.css";

export type WorkspaceDocumentTab = {
  value: string;
  label: string;
  /** Accessible name, when the label alone does not tell two tabs apart (two pages of one plan). */
  name?: string;
  /** Shown before the label (an icon, a page number), hidden from assistive technologies. */
  icon?: React.ReactNode;
  /** False keeps the tab open: no close button, Delete does nothing. */
  closable?: boolean;
};

export type WorkspaceTabsProps = {
  /** Names the tab list: « Documents ouverts ». */
  label: string;
  tabs: readonly WorkspaceDocumentTab[];
  /** The document the canvas shows. */
  value: string | null;
  onValueChange: (value: string) => void;
  /** Delete or the close button asks to close a tab. The screen removes it from `tabs`, or keeps it (unsaved
   *  work, a confirmation): nothing moves until the tab is gone. A selected tab that leaves `tabs` hands the
   *  selection to its neighbour through `onValueChange`. Without it, no tab closes. */
  onClose?: (value: string) => void;
  /** Accessible text of a close button, « Fermer » + the tab by default. */
  closeLabel?: (tab: WorkspaceDocumentTab) => string;
  /** Beside the tabs, inside their strip: a control about them (« Changer de plan »), never a tab. Drawn like a tab and
   *  as tall as one; it leaves with the tabs in « Plan seul ». */
  after?: React.ReactNode;
  className?: string;
};

const defaultCloseLabel = (tab: WorkspaceDocumentTab) => `Fermer « ${tab.label} »`;

/**
 * The open documents of a Workspace, along its top edge. A tab list that switches the canvas in place:
 * the arrows move between tabs, Enter or Space shows the focused one (opening a plan takes time), Delete
 * or the tab's close button asks to close it, and the focus moves to its neighbour (the canvas after the last
 * one). Too many tabs scroll sideways. The close button is for the pointer only (see below): a screen used
 * with a touch screen reader also offers closing in its own menu.
 */
export function WorkspaceTabs({
  label,
  tabs,
  value,
  onValueChange,
  onClose,
  closeLabel = defaultCloseLabel,
  after,
  className,
}: Readonly<WorkspaceTabsProps>) {
  const tabRefs = React.useRef(new Map<string, HTMLElement>());
  const stripRef = React.useRef<HTMLDivElement>(null);
  const previousTabs = React.useRef(tabs);
  // The tab whose close was asked while it held the focus.
  const pendingFocus = React.useRef<string | null>(null);

  React.useLayoutEffect(() => {
    const before = previousTabs.current;
    previousTabs.current = tabs;
    const present = (candidate: string) => tabs.some((tab) => tab.value === candidate);
    const neighbourOf = (gone: string) => {
      const index = before.findIndex((tab) => tab.value === gone);
      const after = before.slice(index + 1).find((tab) => present(tab.value));
      const prior = before.slice(0, Math.max(index, 0)).reverse().find((tab) => present(tab.value));
      return after ?? prior ?? null;
    };
    if (value !== null && !present(value)) {
      const neighbour = neighbourOf(value);
      if (neighbour) onValueChange(neighbour.value);
    }
    const closed = pendingFocus.current;
    pendingFocus.current = null;
    // A refused close leaves the tab, and the focus, where they are.
    if (closed === null || present(closed)) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const neighbour = neighbourOf(closed);
    const fallback = stripRef.current?.closest("[data-workspace]")?.querySelector<HTMLElement>(`[${WORKSPACE_PANE_ATTRIBUTE}]`);
    (neighbour ? tabRefs.current.get(neighbour.value) : fallback)?.focus();
    // Selection follows `tabs` only: onValueChange is the screen's setter, value is read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs]);

  const close = (tab: WorkspaceDocumentTab) => {
    if (tab.closable === false || !onClose) return;
    const active = document.activeElement;
    // The focus leaves a closed tab for its neighbour; anywhere else (another tab, the canvas) it stays put.
    const holdsFocus = active === null || active === document.body || tabRefs.current.get(tab.value)?.contains(active);
    pendingFocus.current = holdsFocus ? tab.value : null;
    onClose(tab.value);
  };

  return (
    <div ref={stripRef} className={cn(styles.tabs, className)} {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}>
      <Tabs
        value={value}
        activation="manual"
        onValueChange={(next, details) => {
          // A removed selected tab is followed by its neighbour above, not by the list's own pick.
          if (next !== null && details.reason !== "item-removed") onValueChange(next);
        }}
        className="contents"
      >
        <TabsList aria-label={label} className={styles.tabList}>
          {tabs.map((tab) => {
            const closable = tab.closable !== false && onClose !== undefined;
            return (
              <div key={tab.value} role="presentation" className={styles.tabItem}>
                <TabsTab
                  value={tab.value}
                  ref={(node: HTMLElement | null) => {
                    if (node) tabRefs.current.set(tab.value, node);
                    else tabRefs.current.delete(tab.value);
                  }}
                  className={styles.tab}
                  aria-label={tab.name}
                  title={tab.name ?? tab.label}
                  aria-keyshortcuts={closable ? "Delete" : undefined}
                  onKeyDown={(event: React.KeyboardEvent) => {
                    if (closable && event.key === "Delete" && !event.altKey && !event.ctrlKey && !event.metaKey) {
                      event.preventDefault();
                      close(tab);
                    }
                  }}
                >
                  {tab.icon ? <span aria-hidden="true" className="flex shrink-0 [&_svg]:size-4">{tab.icon}</span> : null}
                  <span className={styles.tabLabel}>{tab.label}</span>
                </TabsTab>
                {closable ? (
                  // Out of the tab order and of the accessibility tree: a tab list holds only tabs, and the
                  // keyboard closes with Delete (announced by aria-keyshortcuts). The pointer keeps the button.
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    tabIndex={-1}
                    aria-hidden="true"
                    title={closeLabel(tab)}
                    className={styles.tabClose}
                    onMouseDown={(event: React.MouseEvent) => event.preventDefault()}
                    onClick={() => close(tab)}
                  >
                    <X aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            );
          })}
        </TabsList>
      </Tabs>
      {after ? <div className={styles.tabsAfter}>{after}</div> : null}
    </div>
  );
}
