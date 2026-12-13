"use client";

import * as React from "react";
import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle";
import { Toolbar, ToolbarButton, ToolbarGroup, ToolbarLink, ToolbarSeparator } from "@ui-sdk/react/toolbar";
import { TooltipShortcut } from "@ui-sdk/react/tooltip";

import { DropdownMenu, DropdownMenuContextTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { WORKSPACE_PANE_ATTRIBUTE, WorkspaceRailContext } from "./Workspace";
import { useToolbarWords } from "./useToolbarWords";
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
  // Where the toolbar lacks room, the worded tools show their icon alone (useToolbarWords).
  const probe = React.useRef<HTMLSpanElement>(null);
  useToolbarWords(probe);
  return (
    <Toolbar aria-label={label} className={cn(styles.toolbar, className)} {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}>
      <span ref={probe} hidden />
      {children}
    </Toolbar>
  );
}

/**
 * Rows stacked in the `bottom` slot, centred: a status line over the toolbar, a row of tools folded out of it. Only the
 * rows take the pointer: a drag or a pinch in the gaps between them, or beside a narrower row, reaches the plan.
 */
export function WorkspaceToolbarStack({ className, children }: Readonly<{ className?: string; children: React.ReactNode }>) {
  return <div className={cn(styles.stack, className)}>{children}</div>;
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

/** A tool's name and key in its tooltip. In a rail the tooltip opens towards the canvas, never over the next tool. */
export function ToolTooltip({ label, shortcut, trigger, icon, text }: Readonly<{
  label: string;
  shortcut?: string;
  trigger: React.ReactElement;
  icon: React.ReactNode;
  text?: string;
}>) {
  const rail = React.useContext(WorkspaceRailContext);
  return (
    <Tooltip type="label" shortcut={shortcut}>
      <TooltipTrigger render={trigger}>{icon}{text ? <span className={styles.toolText} aria-hidden="true" data-tool-text="">{text}</span> : null}</TooltipTrigger>
      <TooltipContent side={rail ? (rail.side === "start" ? "right" : "left") : undefined}>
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

/**
 * A tool that opens a menu (« Actions »): the trigger of the DropdownMenu it stands in, its content beside it. One item
 * of the toolbar or the rail as any tool, named by its tooltip; Entrée, Espace (and ↓ in a horizontal bar) open it.
 */
export function WorkspaceToolMenuTrigger({ label, icon }: Readonly<{ label: string; icon: React.ReactNode }>) {
  return <ToolTooltip label={label} icon={icon} trigger={<ToolbarButton render={<DropdownMenuTrigger />} className={styles.tool} />} />;
}

/** A one-off action of the toolbar: fit to view, undo… With `pressed`, a toggle the screen keeps (the assistant
 *  shown or hidden): announced as pressed and drawn in ink while it is on. With `expanded`, the tool opens a panel
 *  (`controls` names it): announced as a disclosure, expanded or not, never as pressed, and drawn in ink while open.
 *  With `contextMenu`, a right-click, a long press, Shift+F10 or the context-menu key opens that menu on the tool (its
 *  options, as a drawing application's pen), dimmed or not; a press still runs the tool, and the long press that
 *  opened the menu runs nothing. With `primary`, the screen's one ink action (« Aperçu de l’envoi »): drawn in ink at
 *  rest. */
const recentDisabledKeyActivation = new WeakMap<EventTarget, { key: "enter" | "space"; at: number }>();

export function WorkspaceToolButton({ label, icon, shortcut, disabled, pressed, expanded, controls, text, primary, onClick, onDisabledPress,
  contextMenu, description }: Readonly<
  ToolContentProps & {
    pressed?: boolean;
    primary?: boolean;
    expanded?: boolean;
    /** The id of the panel an `expanded` tool opens. */
    controls?: string;
    /** A short word shown beside the icon where the frame is 40rem wide or more (« Tracer »): the start of `label`,
     *  which stays the tool's name. Under 40rem the icon alone shows, as for any tool. */
    text?: string;
    onClick: () => void;
    /** Called when the user clicks, taps, or activates a disabled tool with Enter/Space. */
    onDisabledPress?: () => void;
    /** The content of the tool's context menu (a DropdownMenuContent). */
    contextMenu?: React.ReactNode;
    /** Read after the tool's name by assistive tech, never shown: how to reach its context menu. */
    description?: string;
  }>) {
  const disclosure = expanded !== undefined;
  const button = (
    <ToolbarButton disabled={disabled} onClick={onClick} aria-description={description}
      onPointerDownCapture={disabled && onDisabledPress ? (event) => {
        recentDisabledKeyActivation.delete(event.currentTarget);
      } : undefined}
      onBlurCapture={disabled && onDisabledPress ? (event) => {
        recentDisabledKeyActivation.delete(event.currentTarget);
      } : undefined}
      onKeyDownCapture={disabled && onDisabledPress ? (event) => {
        if ((event.key === "Enter" || event.key === " ") && !event.repeat) {
          const target = event.currentTarget;
          recentDisabledKeyActivation.set(target, { key: event.key === " " ? "space" : "enter", at: performance.now() });
          onDisabledPress();
        }
      } : undefined}
      onKeyUpCapture={disabled && onDisabledPress ? (event) => {
        if (event.key === " ") {
          const target = event.currentTarget;
          queueMicrotask(() => recentDisabledKeyActivation.delete(target));
        }
      } : undefined}
      onClickCapture={disabled && onDisabledPress ? (event) => {
        const target = event.currentTarget;
        const entry = recentDisabledKeyActivation.get(target);
        recentDisabledKeyActivation.delete(target);
        if (event.detail === 0 && entry && performance.now() - entry.at < 250) {
          return;
        }
        onDisabledPress();
      } : undefined}
      aria-pressed={disclosure ? undefined : pressed}
      aria-label={text ? label : undefined} aria-expanded={expanded} aria-controls={disclosure ? controls : undefined}
      className={styles.tool} data-worded={text ? "" : undefined} data-primary={primary ? "" : undefined} />
  );
  const tool = (
    <ToolTooltip
      label={label}
      shortcut={disabled ? undefined : shortcut}
      icon={icon}
      text={text}
      trigger={contextMenu ? <DropdownMenuContextTrigger render={button} /> : button}
    />
  );
  if (!contextMenu) return tool;
  return <DropdownMenu>{tool}{contextMenu}</DropdownMenu>;
}

/**
 * A named set of tools of the toolbar that reads as one instrument, apart from the others (the measures beside the
 * zoom): its tools on one ground, named for assistive tech. Arrow keys go on through it as through the toolbar.
 */
export function WorkspaceToolSet({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return <ToolbarGroup aria-label={label} className={styles.toolSet}>{children}</ToolbarGroup>;
}

/** A tool that opens a page, like the document in a new tab: a link in the toolbar's arrow order. */
export function WorkspaceToolLink({ label, icon, href, newTab = false, render }: Readonly<{
  label: string;
  icon: React.ReactNode;
  href: string;
  /** Opens the page in a new tab, without handing it this window. */
  newTab?: boolean;
  /** The application's own link to draw the tool with (a router link), given the same `href`. */
  render?: React.ReactElement;
}>) {
  return (
    <ToolTooltip
      label={label}
      icon={icon}
      trigger={(
        <ToolbarLink
          render={render}
          href={href}
          target={newTab ? "_blank" : undefined}
          rel={newTab ? "noreferrer" : undefined}
          className={styles.tool}
        />
      )}
    />
  );
}

/**
 * A worded action of the toolbar, its key shown as a mono hint: the decisions of a review screen (« Passer »,
 * « Bon »). `primary` draws the screen's main action in ink; keep one per screen. The key is announced, not bound:
 * the screen binds it. With `pressed`, a tool the member engages and leaves (announced as pressed, drawn in ink while
 * on); `compactLabel` keeps its words for wide screens, the icon alone on narrow ones and wherever the toolbar lacks the
 * room for its words (useToolbarWords: they give way with the worded tools'); the words stay its name.
 */
export function WorkspaceToolAction({ children, icon, shortcut, primary = false, pressed, compactLabel = false, disabled, onClick }: Readonly<{
  children: React.ReactNode;
  icon?: React.ReactNode;
  /** The key as shown, like "B" or "Échap". */
  shortcut?: string;
  primary?: boolean;
  pressed?: boolean;
  compactLabel?: boolean;
  disabled?: boolean;
  onClick: () => void;
}>) {
  return (
    <ToolbarButton
      disabled={disabled}
      onClick={onClick}
      aria-keyshortcuts={shortcut ? KEY_NAMES[shortcut] ?? shortcut : undefined}
      aria-pressed={pressed}
      data-primary={primary ? "" : undefined}
      data-compact-label={compactLabel ? "" : undefined}
      className={styles.toolAction}
    >
      {icon}
      {compactLabel ? <span className={styles.toolActionLabel} data-tool-text="">{children}</span> : children}
      {shortcut ? <kbd className={styles.toolKey} data-tool-text={compactLabel ? "" : undefined}>{shortcut}</kbd> : null}
    </ToolbarButton>
  );
}

// aria-keyshortcuts names keys as KeyboardEvent.key does.
const KEY_NAMES: Record<string, string> = { "Échap": "Escape", "Entrée": "Enter", "Suppr": "Delete" };

/** A reading between the tools, in mono figures: « Page 2 / 5 ». */
export function WorkspaceToolbarText({ children }: Readonly<{ children: React.ReactNode }>) {
  return <span className={styles.toolbarText}>{children}</span>;
}

export function WorkspaceToolbarSeparator() {
  return <ToolbarSeparator className={styles.toolbarSeparator} />;
}
