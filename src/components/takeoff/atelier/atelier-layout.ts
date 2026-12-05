"use client";

import { useCallback, useLayoutEffect, useState, type RefObject } from "react";

import type { WorkspacePanelChange } from "@/components/workspace";

/**
 * The metering workshop's panels follow the Workspace frame (src/components/workspace): from 80rem of workspace width
 * both columns at their full width (`wide`), from 64rem narrowed (`columns`), under 64rem bottom sheets (`overlay`).
 * The frame's stylesheet draws them; this reads the same widths so that a panel's first state follows them.
 */
export type AtelierLayout = "wide" | "columns" | "overlay";
export type AtelierPanelName = "posts" | "networks" | "settings" | "poste";
export const ATELIER_PANEL_NAMES: readonly AtelierPanelName[] = ["posts", "networks", "settings", "poste"];

/** What is open before the member chooses: what the board draws on a wide screen, the posts alone where the columns
 *  narrow, nothing over the plan of a small screen. */
export const ATELIER_PANEL_DEFAULTS: Record<AtelierLayout, Record<AtelierPanelName, boolean>> = {
  wide: { posts: true, networks: true, settings: false, poste: true },
  columns: { posts: true, networks: false, settings: false, poste: false },
  overlay: { posts: false, networks: false, settings: false, poste: false },
};

/** The member's choices, panel by panel; a panel without one follows the layout. */
export type AtelierPanelChoices = Partial<Record<AtelierPanelName, boolean>>;

export type AtelierPanels = {
  layout: AtelierLayout;
  open: Record<AtelierPanelName, boolean>;
  /** The member's or the screen's change, or the frame's (`change.byFrame`): see useFrameFolds. */
  set: (panel: AtelierPanelName, open: boolean, change?: WorkspacePanelChange) => void;
};

/**
 * The panels the Workspace folded under 64rem to keep one sheet open, kept apart from the member's choices so that they
 * never outlive the layout's defaults: the frame opens them again itself, and any opening by the member or the screen
 * clears its fold (a real change, though the panel was open before the frame folded it). `note` records a change and
 * says whether it was the frame's, which the choices then skip.
 */
export function useFrameFolds<Name extends string>() {
  const [folds, setFolds] = useState<ReadonlySet<Name>>(() => new Set());
  const note = useCallback((panel: Name, open: boolean, change?: WorkspacePanelChange) => {
    const byFrame = Boolean(change?.byFrame);
    const folded = byFrame && !open;
    setFolds((current) => {
      if (current.has(panel) === folded) return current;
      const next = new Set(current);
      if (folded) next.add(panel);
      else next.delete(panel);
      return next;
    });
    return byFrame;
  }, []);
  return [folds, note] as const;
}

// The Workspace frame's widths (workspace.module.css): its columns narrow under 80rem and become sheets under 64rem.
const COLUMNS_REM = 80;
const SHEETS_REM = 64;

function readLayout(element: HTMLElement): AtelierLayout | null {
  const width = element.getBoundingClientRect().width;
  // Not laid out (hidden, or no layout engine): keep what was read.
  if (width === 0) return null;
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return width < SHEETS_REM * rem ? "overlay" : width < COLUMNS_REM * rem ? "columns" : "wide";
}

/** The layout of the workspace that fills `frame`, read again when it changes size. */
export function useAtelierLayout(frame: RefObject<HTMLElement | null>, mounted: boolean): AtelierLayout {
  const [layout, setLayout] = useState<AtelierLayout>("wide");
  useLayoutEffect(() => {
    const element = frame.current;
    if (!mounted || !element) return;
    const read = () => {
      const next = readLayout(element);
      if (next) setLayout(next);
    };
    read();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [frame, mounted]);
  return layout;
}

/** The panels' state: the member's choices over the layout's defaults. `reset` forgets the choices (a new visit). */
export function useAtelierPanels(layout: AtelierLayout) {
  const [choices, setChoices] = useState<AtelierPanelChoices>({});
  const [folds, note] = useFrameFolds<AtelierPanelName>();
  const set = useCallback((panel: AtelierPanelName, open: boolean, change?: WorkspacePanelChange) => {
    if (note(panel, open, change)) return;
    setChoices(current => current[panel] === open ? current : { ...current, [panel]: open });
  }, [note]);
  const reset = useCallback(() => setChoices(current => Object.keys(current).length ? {} : current), []);
  const defaults = ATELIER_PANEL_DEFAULTS[layout];
  const open = Object.fromEntries(ATELIER_PANEL_NAMES.map(name => [name, !folds.has(name) && (choices[name] ?? defaults[name])])) as
    Record<AtelierPanelName, boolean>;
  return { panels: { layout, open, set } satisfies AtelierPanels, reset };
}
