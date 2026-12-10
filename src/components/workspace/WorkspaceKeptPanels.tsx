"use client";

import * as React from "react";
import { createPortal } from "react-dom";

import styles from "./workspace.module.css";

/** On the box that holds a panel a Workspace keeps across its side slots (`keepPanels`): a box of its own, directly in
 *  the slot, that lays out as nothing (display: contents). What reads a slot's parts sees through it. */
export const WORKSPACE_KEPT_ATTRIBUTE = "data-workspace-kept";

/** The parts a slot holds, as its stylesheet lays them out: its children, and in place of a kept panel's box, what
 *  that box holds. */
export function workspaceSlotParts(slot: Element): Element[] {
  return [...slot.children].flatMap((child) => (child.hasAttribute(WORKSPACE_KEPT_ATTRIBUTE) ? [...child.children] : [child]));
}

/** A selector for the parts of the slots `slot` (one compound selector, no list) matches, kept panels' boxes seen through:
 *  what `${slot} > *` named before panels were kept. */
export function workspaceSlotPartSelector(slot: string): string {
  return `${slot} > :not([${WORKSPACE_KEPT_ATTRIBUTE}]), ${slot} > [${WORKSPACE_KEPT_ATTRIBUTE}] > *`;
}

/** The slot a part stands in (its parent, or its kept box's parent); null outside a slot's children. */
export function workspaceSlotOf(part: Element): Element | null {
  const parent = part.parentElement;
  return parent?.hasAttribute(WORKSPACE_KEPT_ATTRIBUTE) ? parent.parentElement : parent;
}

/** On the box inside a group of windows (WorkspaceWindowDock, WorkspaceWindowTabs) where its windows stand: a kept
 *  panel given inside the group is laid there, in its own box, rather than in the slot. */
export const WORKSPACE_GROUP_BODY_ATTRIBUTE = "data-workspace-group-body";

/** Whether an element's type is a group of windows: its windows are kept panels of their own, laid in its body. */
function isWindowGroup(type: unknown): boolean {
  return typeof type === "function" && (type as { workspaceWindowGroup?: boolean }).workspaceWindowGroup === true;
}

/** A panel of a side slot, by the key the screen gives it: the same key is the same panel, wherever it is laid. `group`:
 *  the key of the group of windows it stands in, if any. */
export type WorkspaceKeptPart = { key: string; node: React.ReactNode; group?: string };

/**
 * What a side slot holds, as kept panels: its keyed elements, an array or a fragment without a key opened (a screen
 * hands `<>{a}{b}</>` or `[a, b]`), nothing (null, false) left out. A part without a key is kept by its place in its
 * slot only: given to the other slot, it is another panel there. A group of windows is a part drawn without its
 * windows, and each of its windows a part of its own, laid in the group's body: a window the screen gives inside a group
 * on one side of 64rem and alone in a slot on the other is never mounted again.
 */
export function workspaceKeptParts(node: React.ReactNode, slot: "start" | "end"): WorkspaceKeptPart[] {
  const parts: WorkspaceKeptPart[] = [];
  const walk = (child: React.ReactNode, group?: string) => {
    if (child === null || child === undefined || typeof child === "boolean") return;
    if (Array.isArray(child)) {
      child.forEach((each) => walk(each, group));
      return;
    }
    if (React.isValidElement<{ children?: React.ReactNode }>(child) && child.type === React.Fragment && child.key === null) {
      walk(child.props.children, group);
      return;
    }
    const key = React.isValidElement(child) && child.key !== null ? `panel:${child.key}` : `${slot}:${parts.length}`;
    if (!group && React.isValidElement<{ children?: React.ReactNode }>(child) && isWindowGroup(child.type)) {
      parts.push({ key, node: React.cloneElement(child, { children: null }) });
      walk(child.props.children, key);
      return;
    }
    parts.push(group ? { key, node: child, group } : { key, node: child });
  };
  walk(node);
  return parts;
}

type Saved = { scrolls: Array<{ element: Element; top: number; left: number }>; focus: HTMLElement | null };

type MovableParent = Element & { moveBefore?: (node: Node, child: Node | null) => void };

// While the frame gives a moved panel back the focus a plain move took from it: what that focus fires is no use of the
// panel (WorkspacePanel), so the sheet used last is the same with Element.moveBefore and without it.
let givingFocusBack = false;

/** Whether the focus that arrives now is the one a kept panel's move gave back (see WorkspacePanel's uses). */
export function workspaceGivesFocusBack(): boolean {
  return givingFocusBack;
}

/** Where `element` and what it holds are scrolled to, and whether it holds the focus: what a plain move loses. */
function save(element: Element, saved: Saved) {
  for (const scrolled of [element, ...element.querySelectorAll("*")]) {
    if (scrolled.scrollTop !== 0 || scrolled.scrollLeft !== 0) {
      saved.scrolls.push({ element: scrolled, top: scrolled.scrollTop, left: scrolled.scrollLeft });
    }
  }
  const active = element.ownerDocument.activeElement;
  if (active instanceof HTMLElement && element.contains(active)) saved.focus = active;
}

function restore(saved: Saved) {
  for (const { element, top, left } of saved.scrolls) {
    if (!element.isConnected) continue;
    element.scrollTop = top;
    element.scrollLeft = left;
  }
  const focus = saved.focus;
  saved.scrolls = [];
  saved.focus = null;
  if (!focus?.isConnected || focus.ownerDocument.activeElement === focus) return;
  givingFocusBack = true;
  try {
    focus.focus({ preventScroll: true });
  } finally {
    givingFocusBack = false;
  }
}

/**
 * Moves `node` into `parent` before `before`: with Element.moveBefore where the browser has it, which keeps the focus and
 * what runs inside; else removed and inserted, its focus saved first, to be put back. Its scroll offsets are saved either
 * way: a window moved out of its group, then into a slot, in one commit came back scrolled to its start with moveBefore
 * alone (Chromium, the poste detail crossing 64rem).
 */
function move(parent: MovableParent, node: Element, before: Node | null, saved: Saved) {
  if (node.parentNode === parent && node.nextSibling === before) return;
  if (node.isConnected) save(node, saved);
  if (node.isConnected && parent.isConnected && typeof parent.moveBefore === "function") {
    try {
      parent.moveBefore(node, before);
      return;
    } catch {
      // Refused (another document, a parent the browser will not move into): moved the plain way below.
    }
  }
  parent.insertBefore(node, before);
}

type PlacerProps = {
  /** Each kept panel's box, by its key. */
  hosts: Map<string, HTMLElement>;
  /** The keys of each side slot's panels, in the order the slot shows them. */
  start: string[];
  end: string[];
  /** The group of windows each panel given inside one stands in, by the panel's key. */
  groups: ReadonlyMap<string, string>;
  /** Whether each side slot is rendered after this commit; and the frame's root, where a box waits while its slot goes. */
  startShown: boolean;
  endShown: boolean;
  slots: { start: React.RefObject<HTMLDivElement | null>; end: React.RefObject<HTMLDivElement | null> };
  rootRef: React.RefObject<HTMLDivElement | null>;
};

/**
 * Lays each kept panel's box in its slot, in the slot's order, after the slot's own parts (the column's separator):
 * once the slots are in the page (they come before it in the frame) and before the panels' layout effects run (it
 * renders before them), so a panel always measures itself where it shows. A slot about to leave the page (the start
 * column from 64rem) gives its boxes to the frame's root first, before React takes it out: a box taken out of the page
 * with it would lose its scroll offsets and the focus.
 * It never takes a box out when it unmounts: React runs that while it only hides the frame (a Suspense boundary showing
 * its fallback again, Activity), and a box out of the page comes back scrolled to its start. When the frame leaves,
 * React takes its slots out with their boxes; a frame that stops keeping its panels takes them out itself
 * (useWorkspaceKeptHosts).
 */
class WorkspaceKeptPlacer extends React.Component<PlacerProps> {
  private readonly saved: Saved = { scrolls: [], focus: null };

  override getSnapshotBeforeUpdate() {
    const root = this.props.rootRef.current;
    if (!root) return null;
    const going = [
      this.props.startShown ? null : this.props.slots.start.current,
      this.props.endShown ? null : this.props.slots.end.current,
    ];
    const { hosts, groups } = this.props;
    for (const [key, host] of hosts) {
      const parent = host.parentElement;
      if (!parent) continue;
      if (going.includes(parent as HTMLDivElement)) move(root, host, null, this.saved);
      // A window leaving its group, or whose group leaves: out first, before React takes the group out with it.
      else if (parent.hasAttribute(WORKSPACE_GROUP_BODY_ATTRIBUTE)) {
        const group = parent.closest(`[${WORKSPACE_KEPT_ATTRIBUTE}]`);
        if (!group || hosts.get(groups.get(key) ?? "") !== group) move(root, host, null, this.saved);
      }
    }
    return null;
  }

  override componentDidMount() {
    this.place();
  }

  override componentDidUpdate() {
    this.place();
  }

  private place() {
    const { hosts, start, end, slots, groups } = this.props;
    const wanted = new Set([...start, ...end]);
    for (const [key, host] of hosts) {
      if (wanted.has(key)) continue;
      host.remove();
      hosts.delete(key);
    }
    for (const [slot, keys] of [[slots.start.current, start], [slots.end.current, end]] as const) {
      if (!slot) continue;
      // A window of a group is laid in its group's body, below.
      this.lay(slot, keys.filter((key) => !groups.has(key)).flatMap((key) => hosts.get(key) ?? []));
    }
    const members = new Map<string, HTMLElement[]>();
    for (const key of [...start, ...end]) {
      const group = groups.get(key);
      const box = hosts.get(key);
      if (group && box) members.set(group, [...members.get(group) ?? [], box]);
    }
    for (const [group, boxes] of members) {
      const body = hosts.get(group)?.querySelector(`[${WORKSPACE_GROUP_BODY_ATTRIBUTE}]`);
      if (body) this.lay(body, boxes);
    }
    restore(this.saved);
  }

  /** Lays `boxes` in `parent` in this order, after its own parts (the column's separator). */
  private lay(parent: Element, boxes: HTMLElement[]) {
    const mine = new Set<Element>(boxes);
    // The slot's own parts first, then the boxes: as the slot held them before panels were kept. A box of the other
    // slot still here is passed over; it leaves when that slot is laid.
    const ordered = [...[...parent.children].filter((child) => !child.hasAttribute(WORKSPACE_KEPT_ATTRIBUTE)), ...boxes];
    const passOver = (node: Element | null) => {
      let next = node;
      while (next && next.hasAttribute(WORKSPACE_KEPT_ATTRIBUTE) && !mine.has(next)) next = next.nextElementSibling;
      return next;
    };
    // Each part where it belongs, from the first: only what is out of place moves (the separator React added last
    // goes back before the boxes, rather than every box after it).
    let previous: Element | null = null;
    for (const node of ordered) {
      const there = passOver(previous ? previous.nextElementSibling : parent.firstElementChild);
      if (there !== node) move(parent, node, there, this.saved);
      previous = node;
    }
  }

  override render() {
    return null;
  }
}

const subscribeNothing = () => () => {};
const onTheServer = () => false;

/**
 * The boxes a Workspace keeps its side panels in, by their keys, while it keeps them; null while it does not (no
 * `keepPanels`), on the server and while the page hydrates: the slots then hold their panels as without it, so the
 * server's HTML and the first paint are a plain frame's. Once hydrated the frame renders again at once (before any
 * gesture) and lays the panels in their boxes: each one mounts a second time, once, the server's element replaced. A
 * screen rendered on the client alone (a navigation) keeps its panels from its first render. A frame that stops keeping
 * them takes its boxes out of its slots.
 */
export function useWorkspaceKeptHosts(keepPanels: boolean): Map<string, HTMLElement> | null {
  const kept = React.useSyncExternalStore(subscribeNothing, () => keepPanels, onTheServer);
  const [hosts] = React.useState(() => new Map<string, HTMLElement>());
  React.useLayoutEffect(() => {
    if (kept) return;
    for (const host of hosts.values()) host.remove();
    hosts.clear();
  }, [kept, hosts]);
  return kept ? hosts : null;
}

/** One panel per key: a key given twice is laid once, where it comes first, and said in development. */
function uniqueParts(start: WorkspaceKeptPart[], end: WorkspaceKeptPart[]) {
  const seen = new Set<string>();
  const unique = (parts: WorkspaceKeptPart[]) => parts.filter((part) => {
    if (!seen.has(part.key)) {
      seen.add(part.key);
      return true;
    }
    if (process.env.NODE_ENV !== "production") {
      console.error(`Workspace keepPanels: two panels of the side slots have the key "${part.key.replace(/^panel:/, "")}"; `
        + "only the first is laid. Give each panel a key of its own.");
    }
    return false;
  });
  return [unique(start), unique(end)] as const;
}

/**
 * The side slots' panels of a Workspace that keeps them (`keepPanels`): each one rendered once, by its key, through a
 * portal into a box of its own that never changes, and that box laid in the slot the screen gives it. A panel the screen
 * moves from one slot to the other is never mounted again: it keeps its state, its elements (what is typed in them),
 * its scroll offsets and, where the browser can move an element whole, the focus.
 * Rendered where the side slots stand in the frame (after them, before the bottom slot and the assistant), the portals
 * in the order the slots show the panels (the start slot's, then the end slot's): each panel's effects run when they ran
 * with the panels in their slots, so the sheet rules among panels never used (registration order) are the same. A portal
 * that only changes place among the others inserts nothing into its box.
 */
export function WorkspaceKeptPanels({ hosts, start, end, ...placement }: Omit<PlacerProps, "start" | "end" | "groups"> & {
  start: WorkspaceKeptPart[]; end: WorkspaceKeptPart[];
}) {
  const [startParts, endParts] = uniqueParts(start, end);
  const host = (key: string) => {
    let box = hosts.get(key);
    if (!box) {
      box = document.createElement("div");
      box.setAttribute(WORKSPACE_KEPT_ATTRIBUTE, "");
      box.className = styles.kept;
      hosts.set(key, box);
    }
    return box;
  };
  const groups = new Map([...startParts, ...endParts].flatMap((part) => (part.group ? [[part.key, part.group] as const] : [])));
  return (
    <>
      <WorkspaceKeptPlacer hosts={hosts} start={startParts.map((part) => part.key)} end={endParts.map((part) => part.key)}
        groups={groups} {...placement} />
      {[...startParts, ...endParts].map((part) => createPortal(part.node, host(part.key), part.key))}
    </>
  );
}
