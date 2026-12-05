"use client";

import * as React from "react";
import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "@ui-sdk/react/toolbar";
import { TooltipShortcut } from "@ui-sdk/react/tooltip";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { WORKSPACE_PANE_ATTRIBUTE } from "./Workspace";
import styles from "./workspace.module.css";

/**
 * The tools of a Workspace, centred along its bottom edge. One tab stop: the arrows move between the tools
 * (roving focus), Home and End reach the ends, Enter or Space presses.
 */
export function WorkspaceToolbar({ label, className, children }: Readonly<{
  /** Names the toolbar: « Outils du plan ». */
  label: string;
  className?: string;
  children: React.ReactNode;
}>) {
  return (
    <Toolbar aria-label={label} className={cn(styles.toolbar, className)} {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}>
      {children}
    </Toolbar>
  );
}

/** The tools of which one is active, like select, measure, count: the active one stays pressed. */
export function WorkspaceToolGroup({ label, value, onValueChange, children }: Readonly<{
  label: string;
  value: string | null;
  onValueChange: (value: string) => void;
  children: React.ReactNode;
}>) {
  return (
    <ToggleGroup
      aria-label={label}
      value={value === null ? [] : [value]}
      deselectable={false}
      onValueChange={(next: string[]) => {
        if (next[0] !== undefined) onValueChange(next[0]);
      }}
      className={styles.toolGroup}
    >
      {children}
    </ToggleGroup>
  );
}

type ToolContentProps = {
  /** Names the tool and shows in its tooltip. */
  label: string;
  icon: React.ReactNode;
  /** The key the screen binds to this tool, like "v" or "mod+z": shown in the tooltip, announced, not bound. */
  shortcut?: string;
  disabled?: boolean;
};

function ToolTooltip({ label, shortcut, trigger, icon }: Readonly<{
  label: string;
  shortcut?: string;
  trigger: React.ReactElement;
  icon: React.ReactNode;
}>) {
  return (
    <Tooltip type="label" shortcut={shortcut}>
      <TooltipTrigger render={trigger}>{icon}</TooltipTrigger>
      <TooltipContent>
        {label}
        {shortcut ? <TooltipShortcut /> : null}
      </TooltipContent>
    </Tooltip>
  );
}

/** A tool of a WorkspaceToolGroup: pressed while it is the active tool. */
export function WorkspaceTool({ value, label, icon, shortcut, disabled }: Readonly<ToolContentProps & { value: string }>) {
  return (
    <ToolTooltip
      label={label}
      shortcut={shortcut}
      icon={icon}
      trigger={<Toggle value={value} disabled={disabled} className={styles.tool} />}
    />
  );
}

/** A one-off action of the toolbar: fit to view, undo… With `pressed`, a toggle the screen keeps (the assistant
 *  shown or hidden): announced as pressed and drawn in ink while it is on. */
export function WorkspaceToolButton({ label, icon, shortcut, disabled, pressed, onClick }: Readonly<ToolContentProps & {
  pressed?: boolean;
  onClick: () => void;
}>) {
  return (
    <ToolTooltip
      label={label}
      shortcut={shortcut}
      icon={icon}
      trigger={<ToolbarButton disabled={disabled} onClick={onClick} aria-pressed={pressed} className={styles.tool} />}
    />
  );
}

export function WorkspaceToolbarSeparator() {
  return <ToolbarSeparator className={styles.toolbarSeparator} />;
}
