"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import styles from "./workspace.module.css";

/**
 * A floating bar over the canvas, at the bottom centre of the part the panels leave free: the state of a viewing aid
 * laid on the drawing (« 9 symboles identiques sur cette feuille ») and its few actions. Its status is a polite live
 * region, announced as it changes; keep the bar mounted while the aid lives. It keeps its presses: the drawing under it
 * neither pans nor hears a tap. Lay it in a frame positioned over the drawing, `area` saying where it centres in that
 * frame's pixels; or in a slot the toolbar lends it (its stack at the bottom), without `area`.
 */
export function WorkspaceCanvasBar({ label, status, area, announce = true, children, className }: Readonly<{
  /** Names the bar: « Symboles identiques ». */
  label: string;
  /** What the aid shows now, read aloud when it changes. Empty, the bar is not drawn. */
  status: React.ReactNode;
  /**
   * The free part of the frame it floats in: the bar's bottom edge rests a little above this area's bottom edge. Without
   * it, the bar sits in its container's flow (a slot of the workspace lent to it, as the toolbar's stack).
   */
  area?: { x: number; y: number; width: number; height: number };
  /**
   * Whether the bar's status is its own live region (default). False when the screen keeps one live region mounted
   * beside it, for an aid whose bar comes and goes (a region inserted with its text is not always read).
   */
  announce?: boolean;
  /** The actions: WorkspaceCanvasBarButton, WorkspaceToolbarText. */
  children?: React.ReactNode;
  className?: string;
}>) {
  const keep = (event: React.SyntheticEvent) => event.stopPropagation();
  // A bar says what the aid shows: with nothing to say, it is not drawn (an empty strip over the drawing).
  if (status === null || status === undefined || status === false || (typeof status === "string" && !status.trim())) return null;
  return (
    <div role="group" aria-label={label} className={cn(styles.canvasBar, className)} data-in-flow={area ? undefined : ""}
      style={area ? { left: area.x + area.width / 2, top: area.y + area.height } : undefined}
      onPointerDown={keep} onClick={keep} onDoubleClick={keep}>
      <p role={announce ? "status" : undefined} aria-live={announce ? "polite" : undefined} className={styles.canvasBarStatus}>{status}</p>
      {children}
    </div>
  );
}

/** An action of the canvas bar: a word, or an icon named by `label`. A touch-sized target on a coarse pointer. */
export function WorkspaceCanvasBarButton({ label, children, disabled, onClick }: Readonly<{
  /** The accessible name of an icon-only action (« Fermer »). */
  label?: string;
  children: React.ReactNode;
  disabled?: boolean;
  onClick: () => void;
}>) {
  return (
    <Button variant="ghost" size={label ? "icon" : "md"} aria-label={label} disabled={disabled} onClick={onClick}
      className={styles.canvasBarButton}>
      {children}
    </Button>
  );
}
