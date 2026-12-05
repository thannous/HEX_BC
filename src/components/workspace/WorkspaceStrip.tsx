"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

import { WORKSPACE_PANE_ATTRIBUTE, WORKSPACE_WARNS_ATTRIBUTE } from "./Workspace";
import styles from "./workspace.module.css";

/**
 * The floating strip of the `topEnd` slot: what the screen is (« Résidence des Tilleuls · Métré ») and its main
 * action. A pane of the F6 cycle; with a label, a group named by it. In the `notice` slot (the facts of a page), it
 * leaves with the interface in « Plan seul », unless it carries a warning (`warns`) or an alert.
 */
export function WorkspaceStrip({ label, warns = false, children, className }: Readonly<{
  /** Muted line before the actions. It may hold the page heading: <h1>…</h1>. */
  label?: React.ReactNode;
  /** The strip shows a warning among its facts (an unverified scale, a cut geometry): it stays in « Plan seul ». Set
   *  by the screen from what the strip shows. */
  warns?: boolean;
  children?: React.ReactNode;
  className?: string;
}>) {
  const labelId = React.useId();
  return (
    <div
      {...{ [WORKSPACE_WARNS_ATTRIBUTE]: warns ? "" : undefined }}
      role={label ? "group" : undefined}
      aria-labelledby={label ? labelId : undefined}
      tabIndex={-1}
      className={cn(styles.strip, className)}
      {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}
    >
      {label ? <div id={labelId} className={styles.stripLabel}>{label}</div> : null}
      {children}
    </div>
  );
}

/**
 * A small floating note about the document, for the `notice` slot: loading, unavailable, a notice with one
 * button. A status by default; « alert » for what interrupts the work. Keep the note mounted and change its
 * text, so assistive technologies announce the change. A neutral note leaves with the interface in « Plan seul »; a
 * warning, a refusal, an alert, or a note that holds an alert stays.
 */
export function WorkspaceNote({ tone = "neutral", role = "status", id, children, className }: Readonly<{
  tone?: "neutral" | "warning" | "danger";
  role?: "status" | "alert";
  /** For a control the note describes (aria-describedby). */
  id?: string;
  children: React.ReactNode;
  className?: string;
}>) {
  return (
    <div id={id} role={role} data-tone={tone} {...{ [WORKSPACE_WARNS_ATTRIBUTE]: tone === "neutral" ? undefined : "" }}
      className={cn(styles.note, className)}>
      {children}
    </div>
  );
}
