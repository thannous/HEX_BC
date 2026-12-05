"use client";

import * as React from "react";

/**
 * How a screen controls a WorkspacePanel: the one open state the panel shows, which the screen knows, made of the
 * member's (or the screen's) choice and of the frame's own fold, kept apart. Only useWorkspacePanels and
 * useWorkspacePanel make one, so a screen can never record a fold of the frame as the member's choice.
 */
export type WorkspacePanelControl = {
  /** The member's or the screen's choice: open, folded, or none yet (the panel then follows its own default). */
  readonly choice: boolean | undefined;
  /** Folded by the frame, under 64rem, to keep one sheet open: never a choice, and it ends with the frame. */
  readonly frameFolded: boolean;
  /** How many times the member or the screen asked it open: each ask makes it the sheet used last, even when it was
   *  already chosen open (the frame had folded it). */
  readonly opened: number;
  /** A choice of the member (the heading) or of the screen: it ends the frame's fold. */
  readonly set: (open: boolean) => void;
  /** The frame's fold, and its undo. */
  readonly frame: (folded: boolean) => void;
};

/** A screen's panels by name: each one's choice and the frame's folds, apart. */
export type WorkspacePanels<Name extends string> = {
  /** Whether each panel shows open now: folded by the frame, or its choice (`undefined`: none, nor a default). */
  open: Record<Name, boolean | undefined>;
  /** The member's or the screen's choice: it opens a panel the frame folded, a real change for every panel. */
  set: (name: Name, open: boolean) => void;
  /** Drops the choice of one panel (its default comes back); a fold of the frame stays the frame's. */
  forget: (name: Name) => void;
  /** A new visit: no choice, no fold. */
  reset: () => void;
  /** The control to give the panel. `held`: the screen holds it so (a task needs it), whatever the choice. */
  control: (name: Name, held?: boolean) => WorkspacePanelControl;
};

function withFold<Name extends string>(current: ReadonlySet<Name>, name: Name, folded: boolean): ReadonlySet<Name> {
  if (current.has(name) === folded) return current;
  const next = new Set(current);
  if (folded) next.add(name);
  else next.delete(name);
  return next;
}

/**
 * The panels of a tool screen (the kit's one way to control a WorkspacePanel): the member's choices over the screen's
 * defaults, which may follow the workspace's width, and the frame's folds, kept apart so that they never outlive the
 * layout's defaults nor the frame that made them (the frame gives them back when it leaves).
 */
export function useWorkspacePanels<Name extends string>(
  names: readonly Name[],
  defaults: Partial<Record<Name, boolean>> = {},
  initial: Partial<Record<Name, boolean>> = {},
): WorkspacePanels<Name> {
  const [choices, setChoices] = React.useState<Partial<Record<Name, boolean>>>(initial);
  const [folds, setFolds] = React.useState<ReadonlySet<Name>>(() => new Set());
  const [opened, setOpened] = React.useState<Partial<Record<Name, number>>>({});
  const set = React.useCallback((name: Name, open: boolean) => {
    setFolds((current) => withFold(current, name, false));
    setChoices((current) => current[name] === open ? current : { ...current, [name]: open });
    if (open) setOpened((current) => ({ ...current, [name]: (current[name] ?? 0) + 1 }));
  }, []);
  const forget = React.useCallback((name: Name) => {
    setChoices((current) => {
      if (!(name in current)) return current;
      const next = { ...current };
      delete next[name];
      return next;
    });
  }, []);
  const reset = React.useCallback(() => {
    setChoices((current) => Object.keys(current).length ? {} : current);
    setFolds((current) => current.size ? new Set() : current);
  }, []);
  const frame = React.useCallback((name: Name, folded: boolean) => setFolds((current) => withFold(current, name, folded)), []);
  const choiceOf = (name: Name) => choices[name] ?? defaults[name];
  const open = Object.fromEntries(names.map((name) => [name, folds.has(name) ? false : choiceOf(name)])) as
    Record<Name, boolean | undefined>;
  const control = (name: Name, held?: boolean): WorkspacePanelControl => ({
    choice: held ?? choiceOf(name),
    frameFolded: held === undefined && folds.has(name),
    opened: opened[name] ?? 0,
    set: (value) => set(name, value),
    frame: (folded) => frame(name, folded),
  });
  return { open, set, forget, reset, control };
}

/**
 * One panel whose choice the screen keeps elsewhere (a shared state): the frame's fold is kept here, apart from it.
 * A choice the screen sets without this control's `set` does not end the frame's fold; give it this `set`.
 */
export function useWorkspacePanel(choice: boolean | undefined, setChoice: (open: boolean) => void): WorkspacePanelControl {
  const [frameFolded, setFrameFolded] = React.useState(false);
  const [opened, setOpened] = React.useState(0);
  return {
    choice,
    frameFolded,
    opened,
    set: (open) => {
      setFrameFolded(false);
      if (open) setOpened((count) => count + 1);
      setChoice(open);
    },
    frame: setFrameFolded,
  };
}
