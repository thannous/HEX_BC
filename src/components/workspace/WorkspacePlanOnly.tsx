"use client";

import * as React from "react";
import { Expand, Shrink } from "lucide-react";

import { Button } from "@/components/ui/button";

import { bareKeyWithheld } from "./bareKey";
import styles from "./workspace.module.css";

/** The key that hides and brings back the interface around the plan: M, for « masquer ». No tool screen binds it. */
export const PLAN_ONLY_KEY = "M";

/**
 * Whether a button's whole label fits the room its parent gives it: false keeps only its icon, its name still read.
 * The width is read while the label shows, so the label comes back as soon as the room allows it.
 */
export function useFitsRoom(buttonRef: React.RefObject<HTMLElement | null>): boolean {
  const [fits, setFits] = React.useState(true);
  const fullWidth = React.useRef(0);
  React.useLayoutEffect(() => {
    const button = buttonRef.current;
    const room = button?.parentElement;
    if (!button || !room || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!button.hasAttribute("data-compact")) fullWidth.current = button.getBoundingClientRect().width;
      setFits(fullWidth.current <= room.getBoundingClientRect().width + 0.5);
    });
    observer.observe(room);
    observer.observe(button);
    return () => observer.disconnect();
  }, [buttonRef]);
  return fits;
}

/**
 * « Plan seul », beside the toolbar: it hides the interface around the plan. Its name says what a press does, « Plan
 * seul » then « Afficher l’interface », so it carries no pressed state (« Afficher l’interface, pressed » would say it
 * twice); while the mode is on, its ink ground tells the eye.
 */
export function WorkspacePlanOnlyToggle({ on, onToggle, buttonRef }: Readonly<{
  on: boolean;
  onToggle: () => void;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
}>) {
  const fits = useFitsRoom(buttonRef);
  const label = on ? "Afficher l’interface" : "Plan seul";
  const Icon = on ? Shrink : Expand;
  return (
    // The house button, its look given by the atelier's floating parts (the module's rules sit outside the layers).
    <Button
      ref={buttonRef}
      variant="outline"
      className={styles.planOnlyToggle}
      data-on={on ? "" : undefined}
      aria-keyshortcuts={PLAN_ONLY_KEY}
      data-compact={fits ? undefined : ""}
      title={fits ? undefined : label}
      onClick={onToggle}
    >
      <Icon aria-hidden="true" />
      <span className={fits ? undefined : "sr-only"}>{label}</span>
      {fits ? <kbd aria-hidden="true" className={styles.toolKey}>{PLAN_ONLY_KEY}</kbd> : null}
    </Button>
  );
}

// Widgets that take letters themselves (typeahead, a menu's mnemonics): M pressed in one is the widget's. Not part of
// bareKeyWithheld: a screen's list may bind its decision letters (the targeted review's lines), which M must not take.
const TAKES_LETTERS = "[role=listbox], [role=combobox], [role=tree], [role=treegrid], [role=menu], [role=menubar]";

/**
 * M toggles « Plan seul » from anywhere on the screen: its root (the plan, the panels, the top row, the toolbar, the
 * assistant's entry), or the page holding it when nothing inside has the focus. A view key, not a decision: never
 * when bareKeyWithheld says so (a field, a dialog, a modifier, a modal holding the page), nor from a widget that takes
 * letters.
 */
export function usePlanOnlyKey(rootRef: React.RefObject<HTMLElement | null>, onToggle: (() => void) | null) {
  const latest = React.useRef(onToggle);
  React.useLayoutEffect(() => { latest.current = onToggle; });
  const enabled = onToggle !== null;
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toUpperCase() !== PLAN_ONLY_KEY || event.repeat || bareKeyWithheld(event)) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const inside = root.contains(target);
      // From the page around the screen (the main region after a navigation, the body), only the first frame answers.
      if (!inside && !(target.contains(root) && document.querySelector("[data-workspace]") === root)) return;
      if (target.closest(TAKES_LETTERS)) return;
      event.preventDefault();
      latest.current?.();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [rootRef, enabled]);
}
