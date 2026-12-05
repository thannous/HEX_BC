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
 * A panel's choice kept in a screen's shared state (a scope that several parts of the screen read and set): whether it
 * is open, and how many times it was asked open. Only useWorkspacePanelState makes one, and its `set` counts every ask,
 * so wherever the screen asks the panel open, the panel's control hears it.
 */
export type WorkspacePanelState = {
  readonly open: boolean;
  /** How many times the panel was asked open, already open or not. */
  readonly asks: number;
  readonly set: (open: boolean) => void;
};

/** The shared choice of one panel, for a screen's scope; give it to useWorkspacePanel where the panel is drawn. */
export function useWorkspacePanelState(initial: boolean): WorkspacePanelState {
  const [state, setState] = React.useState({ open: initial, asks: 0 });
  const set = React.useCallback((open: boolean) => {
    setState((current) => open ? { open, asks: current.asks + 1 } : current.open ? { ...current, open } : current);
  }, []);
  return { open: state.open, asks: state.asks, set };
}

/**
 * The control of one panel whose choice lives in a screen's shared state: the frame's fold is kept here, apart from it,
 * and every ask to open the panel, from wherever on the screen, ends that fold (the state counts its asks).
 */
export function useWorkspacePanel(state: WorkspacePanelState): WorkspacePanelControl {
  const [frameFolded, setFrameFolded] = React.useState(false);
  const [heardAsks, setHeardAsks] = React.useState(state.asks);
  if (state.asks !== heardAsks) {
    setHeardAsks(state.asks);
    setFrameFolded(false);
  }
  return {
    choice: state.open,
    frameFolded,
    opened: state.asks,
    set: state.set,
    frame: setFrameFolded,
  };
}
