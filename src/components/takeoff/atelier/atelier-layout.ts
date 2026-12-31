"use client";

import { useLayoutEffect, useState, type RefObject } from "react";

import { useWorkspacePanels, type WorkspacePanelControl } from "@/components/workspace";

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

export type AtelierPanels = {
  layout: AtelierLayout;
  /** Whether each panel shows open now (a fold of the frame included). */
  open: Record<AtelierPanelName, boolean>;
  /** The member's or the screen's choice: it opens a panel the frame folded. */
  set: (panel: AtelierPanelName, open: boolean) => void;
  /** The control to give the panel's WorkspacePanel; `held`: a task holds it so. */
  control: (panel: AtelierPanelName, held?: boolean) => WorkspacePanelControl;
};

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

/** The panels' state: the member's choices over the layout's defaults, the frame's folds apart (the kit's
 *  useWorkspacePanels). `reset` forgets both (a new visit). */
export function useAtelierPanels(layout: AtelierLayout, register = false) {
  // The register starts with the plan and the posts. Keep the other hosts' defaults.
  const defaults = register && layout === "wide" ? ATELIER_PANEL_DEFAULTS.columns : ATELIER_PANEL_DEFAULTS[layout];
  const { open, set, reset, control } = useWorkspacePanels(ATELIER_PANEL_NAMES, defaults);
  return { panels: { layout, open: open as Record<AtelierPanelName, boolean>, set, control } satisfies AtelierPanels, reset };
}
