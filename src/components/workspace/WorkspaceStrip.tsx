"use client";

import * as React from "react";
import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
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
 * warning, a refusal, an alert, or a note that holds an alert stays. A screen that may have several to say gives them to
 * `WorkspaceNotes`.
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

/** The most important first: what failed, what the member is asked for, what stops the work, then the rest. */
const NOTE_KINDS = ["error", "contribution", "blocker", "info"] as const;
const NOTE_TONES = { error: "danger", contribution: "neutral", blocker: "warning", info: "neutral" } as const;

export type WorkspaceNotesEntry = {
  /** Stable, so what the note holds (a running button) survives a change of order. */
  key: string;
  kind: (typeof NOTE_KINDS)[number];
  /** When the kind's own does not fit: danger for an error, warning for a blocker, neutral for the others. */
  tone?: "neutral" | "warning" | "danger";
  /** For a control the note describes (aria-describedby); it answers while the note is folded too. */
  id?: string;
  /** One sentence, and its link or button. */
  content: React.ReactNode;
};

/** Whether the note's other points are open, and the way to change it: a `useState(false)`. */
export type WorkspaceNotesUnfolded = readonly [boolean, (open: boolean) => void];

/**
 * Everything a screen has to say over its canvas, in one floating note: the most important entry shows, « 2 autres
 * points » opens the others under it. The order is the piece's, by `kind`, then as given. Keep it mounted, with no entry
 * when there is nothing to say: it takes no room, and the next entry is announced. Errors are read in an alert, the rest
 * in a status beside it, so nothing is read twice. In « Plan seul » it stays while one of its entries is toned.
 */
export function WorkspaceNotes({ notes, unfolded, className }: Readonly<{
  /** An entry that does not apply is `false` or `null`. */
  notes: ReadonlyArray<WorkspaceNotesEntry | false | null | undefined>;
  /** Held by a screen that draws its note in one frame, then in another: what the member unfolded stays so. */
  unfolded?: WorkspaceNotesUnfolded;
  className?: string;
}>) {
  const own = React.useState(false);
  const [open, setOpen] = unfolded ?? own;
  const listId = React.useId();
  const entries = notes.filter((note): note is WorkspaceNotesEntry => Boolean(note))
    .sort((one, other) => NOTE_KINDS.indexOf(one.kind) - NOTE_KINDS.indexOf(other.kind))
    .map((note, index) => ({ ...note, tone: note.tone ?? NOTE_TONES[note.kind], domId: note.id ?? `${listId}-${index}` }));
  const toned = entries.some(({ tone }) => tone !== "neutral");
  const others = entries.length - 1;
  const more = others > 0 ? (
    <Button key="more" size="xs" variant="ghost" className={styles.notesMore} aria-expanded={open}
      aria-controls={entries.slice(1).map(({ domId }) => domId).join(" ")} onClick={() => setOpen(!open)}>
      {others > 1 ? `${others} autres points` : "1 autre point"}
      <ChevronDown aria-hidden="true" className={cn(open && "rotate-180")} />
    </Button>
  ) : null;
  // One flat, keyed list by zone: an entry that takes or leaves the first place moves and is not mounted again.
  const zone = (errors: boolean) => entries.flatMap((note, index) => (note.kind === "error") !== errors ? [] : [
    <div key={`note-${note.key}`} id={note.domId} data-tone={note.tone} data-first={index === 0 ? "" : undefined}
      hidden={index > 0 && !open} className={styles.notesEntry}>
      {note.content}
    </div>,
    ...(index === 0 ? [more] : []),
  ]);
  return (
    <div data-tone={entries[0]?.tone} data-empty={entries.length ? undefined : ""}
      {...{ [WORKSPACE_WARNS_ATTRIBUTE]: toned ? "" : undefined }} className={cn(styles.note, styles.notes, className)}>
      <div role="alert" className={styles.notesZone}>{zone(true)}</div>
      <div role="status" className={styles.notesZone}>{zone(false)}</div>
    </div>
  );
}
