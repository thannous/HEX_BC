"use client";

import * as React from "react";

import { workspaceSlotPartSelector } from "./WorkspaceKeptPanels";

/**
 * A window of the end column and its button in the end rail, linked while the pointer rests on one of them (a pointer
 * that hovers) or the keyboard stands on the button: both carry this attribute, and workspace.module.css draws the
 * window round in ink and thickens the button's mark. Only an open window is linked; nothing moves the focus, changes
 * the tab order or is announced. Under 64rem there is no rail, and nothing is linked.
 */
export const WORKSPACE_LINKED_ATTRIBUTE = "data-workspace-linked";

type WindowLink = { button: HTMLElement; window: HTMLElement };
type SetWindowLink = React.Dispatch<React.SetStateAction<WindowLink | null>>;

const WorkspaceWindowLinkContext = React.createContext<SetWindowLink | null>(null);

// A window of a group (WorkspaceWindowDock, WorkspaceWindowTabs): a window docked under another, or a tab's panel.
const GROUPED_WINDOW = "[data-workspace-window], [role=tabpanel]";

/** Whether `element` is hidden, up to `within`. */
function hiddenWithin(element: Element, within: Element) {
  const hidden = element.closest("[hidden]");
  return hidden !== null && within.contains(hidden);
}

/** The rail button that opens and closes the window `from` stands in: the one whose `aria-controls` names the window or
 *  a part of it. In a group of windows, the window of the group `from` stands in, else the one shown (the tab shown). */
export function windowButton(from: Element): HTMLElement | null {
  const root = from.closest("[data-workspace]");
  const pane = from.closest(workspaceSlotPartSelector("[data-workspace-slot=end]"));
  if (!root || !pane) return null;
  const buttons = [...root.querySelectorAll<HTMLElement>("[data-workspace-slot=rail-end] [aria-controls]")].flatMap((button) => {
    const controlled = document.getElementById(button.getAttribute("aria-controls") ?? "");
    return controlled && (pane === controlled || pane.contains(controlled)) ? [{ button, controlled }] : [];
  });
  const own = buttons.find(({ controlled }) => {
    const part = controlled.closest(GROUPED_WINDOW);
    return part !== null && part !== pane && part.contains(from);
  });
  return (own ?? buttons.find(({ controlled }) => !hiddenWithin(controlled, pane)) ?? buttons[0])?.button ?? null;
}

/** The open window a rail button opens: the window it names, or the one holding the element it names (`controls`); a
 *  tab of a zone, the zone, while that tab is shown. */
function controlledWindow(button: HTMLElement): HTMLElement | null {
  const controlled = document.getElementById(button.getAttribute("aria-controls") ?? "");
  const found = controlled?.closest<HTMLElement>("[data-workspace-window]") ?? null;
  return found && controlled && !found.hidden && !hiddenWithin(controlled, found)
    && found.closest("[data-workspace]") === button.closest("[data-workspace]") ? found : null;
}

/** A pointer that hovers (a mouse, a pen held over a screen that reports hover), never a finger. */
function hovers(event: React.PointerEvent) {
  return event.pointerType !== "touch" && typeof window.matchMedia === "function" && window.matchMedia("(hover: hover)").matches;
}

function focusVisible(element: Element) {
  try {
    return element.matches(":focus-visible");
  } catch {
    return false;
  }
}

/**
 * Holds the one link of a Workspace and draws it as WORKSPACE_LINKED_ATTRIBUTE on its two elements: written on them
 * directly, so a hover renders nothing again. A window that closes, or leaves, ends its link, though the pointer rests
 * where it was (its rail button pressed, its own cross): no pointer leaves then.
 */
export function WorkspaceWindowLinkScope({ children }: Readonly<{ children: React.ReactNode }>) {
  const [link, setLink] = React.useState<WindowLink | null>(null);
  React.useLayoutEffect(() => {
    if (!link) return;
    link.button.setAttribute(WORKSPACE_LINKED_ATTRIBUTE, "");
    link.window.setAttribute(WORKSPACE_LINKED_ATTRIBUTE, "");
    const closed = () => !link.window.isConnected || link.window.closest("[hidden]") !== null;
    const watch = new MutationObserver(() => {
      if (closed()) setLink((current) => (current === link ? null : current));
    });
    watch.observe(link.window.closest("[data-workspace]") ?? link.window.ownerDocument.body,
      { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
    return () => {
      watch.disconnect();
      link.button.removeAttribute(WORKSPACE_LINKED_ATTRIBUTE);
      link.window.removeAttribute(WORKSPACE_LINKED_ATTRIBUTE);
    };
  }, [link]);
  return <WorkspaceWindowLinkContext.Provider value={setLink}>{children}</WorkspaceWindowLinkContext.Provider>;
}

/** Ends the link `element` is one end of; a link made since by another element stays. */
function unlink(setLink: SetWindowLink, element: HTMLElement) {
  setLink((current) => (current && (current.button === element || current.window === element) ? null : current));
}

/** The handlers of a window's button in the end rail (WorkspaceRailWindow): hovered or focused from the keyboard, it
 *  links its open window. */
export function useWorkspaceRailWindowLink() {
  const setLink = React.useContext(WorkspaceWindowLinkContext);
  if (!setLink) return {};
  const link = (button: HTMLElement) => {
    const linked = controlledWindow(button);
    setLink(linked ? { button, window: linked } : null);
  };
  return {
    onPointerEnter: (event: React.PointerEvent<HTMLElement>) => {
      if (hovers(event)) link(event.currentTarget);
    },
    onPointerLeave: (event: React.PointerEvent<HTMLElement>) => unlink(setLink, event.currentTarget),
    onFocus: (event: React.FocusEvent<HTMLElement>) => {
      if (focusVisible(event.currentTarget)) link(event.currentTarget);
    },
    onBlur: (event: React.FocusEvent<HTMLElement>) => unlink(setLink, event.currentTarget),
  };
}

/** The handlers of a window of the end column (WorkspacePanel, or a window drawn outside it): hovered, it links its
 *  button in the end rail. Spread on the window only while it is one (from 64rem). */
export function useWorkspaceWindowLink() {
  const setLink = React.useContext(WorkspaceWindowLinkContext);
  if (!setLink) return {};
  return {
    onPointerEnter: (event: React.PointerEvent<HTMLElement>) => {
      if (!hovers(event)) return;
      const linked = event.currentTarget;
      const button = windowButton(linked);
      if (button?.hasAttribute("data-window")) setLink({ button, window: linked });
    },
    onPointerLeave: (event: React.PointerEvent<HTMLElement>) => unlink(setLink, event.currentTarget),
  };
}
