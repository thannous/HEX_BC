"use client";

import * as React from "react";
import { Expand, Shrink } from "lucide-react";

import { Button } from "@/components/ui/button";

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
 * « Plan seul », beside the toolbar: a pressed toggle that hides the interface around the plan. Pressed, its name says
 * the way back, « Afficher l’interface »; its pressed state is the only announcement.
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
      aria-pressed={on}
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

// Inputs that take no text: M pressed on them is not typing.
const NON_TEXT_INPUT_TYPES = new Set([
  "button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit",
]);

function isTyping(target: Node): boolean {
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type.toLowerCase());
  return target instanceof HTMLElement && (target.isContentEditable
    || target.closest("[contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']") !== null);
}

/**
 * M toggles « Plan seul » from anywhere on the screen: its root (the plan, the panels, the strip, the toolbar, the
 * assistant's entry), or the page holding it when nothing inside has the focus; never while typing in a field.
 */
export function usePlanOnlyKey(rootRef: React.RefObject<HTMLElement | null>, onToggle: (() => void) | null) {
  const latest = React.useRef(onToggle);
  React.useLayoutEffect(() => { latest.current = onToggle; });
  const enabled = onToggle !== null;
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toUpperCase() !== PLAN_ONLY_KEY || event.defaultPrevented || event.repeat || event.isComposing
        || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      const inside = root.contains(target);
      // From the page around the screen (the main region after a navigation, the body), only the first frame answers.
      if (!inside && !(target.contains(root) && document.querySelector("[data-workspace]") === root)) return;
      if (isTyping(target)) return;
      event.preventDefault();
      latest.current?.();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [rootRef, enabled]);
}
