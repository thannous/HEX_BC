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
  /** Called after the selection moved away from a closed selected tab; the screen removes it from `tabs`. */
  onClose: (value: string) => void;
  /** Accessible text of a close button, « Fermer » + the tab by default. */
  closeLabel?: (tab: WorkspaceDocumentTab) => string;
  className?: string;
};

const defaultCloseLabel = (tab: WorkspaceDocumentTab) => `Fermer « ${tab.label} »`;

/**
 * The open documents of a Workspace, along its top edge. A tab list that switches the canvas in place:
 * the arrows move between tabs, Enter or Space shows the focused one (opening a plan takes time), Delete
 * or the tab's close button closes it, and the focus moves to its neighbour. Too many tabs scroll sideways.
 */
export function WorkspaceTabs({
  label,
  tabs,
  value,
  onValueChange,
  onClose,
  closeLabel = defaultCloseLabel,
  className,
}: Readonly<WorkspaceTabsProps>) {
  const tabRefs = React.useRef(new Map<string, HTMLElement>());
  const pendingFocus = React.useRef<string | null>(null);

  React.useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    pendingFocus.current = null;
    tabRefs.current.get(target)?.focus();
  }, [tabs]);

  const close = (tab: WorkspaceDocumentTab) => {
    if (tab.closable === false) return;
    const index = tabs.findIndex((candidate) => candidate.value === tab.value);
    const neighbour = tabs[index + 1] ?? tabs[index - 1] ?? null;
    const active = document.activeElement;
    // The focus leaves a closed tab for its neighbour; anywhere else (another tab, the canvas) it stays put.
    const loses = active === null || active === document.body || tabRefs.current.get(tab.value)?.contains(active);
    if (neighbour && loses) pendingFocus.current = neighbour.value;
    if (tab.value === value && neighbour) onValueChange(neighbour.value);
    onClose(tab.value);
  };

  return (
    <div className={cn(styles.tabs, className)} {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}>
      <Tabs
        value={value}
        activation="manual"
        onValueChange={(next) => {
          if (next !== null) onValueChange(next);
        }}
        className="contents"
      >
        <TabsList aria-label={label} className={styles.tabList}>
          {tabs.map((tab) => {
            const closable = tab.closable !== false;
            return (
              <div key={tab.value} role="presentation" className={styles.tabItem}>
                <TabsTab
                  value={tab.value}
                  ref={(node: HTMLElement | null) => {
                    if (node) tabRefs.current.set(tab.value, node);
                    else tabRefs.current.delete(tab.value);
                  }}
                  className={styles.tab}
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
    </div>
  );
}
