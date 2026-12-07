import type { KeyboardEvent } from "react";

import type { GridMove } from "@/hooks/grid-model";

export function isComposing(event: KeyboardEvent<Element>) {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

export function resolveMoveKey(event: KeyboardEvent<Element>): GridMove | null {
  const jump = event.ctrlKey || event.metaKey;
  switch (event.key) {
    case "ArrowUp":
      return jump ? "edgeUp" : "up";
    case "ArrowDown":
      return jump ? "edgeDown" : "down";
    case "ArrowLeft":
      return jump ? "rowStart" : "left";
    case "ArrowRight":
      return jump ? "rowEnd" : "right";
    case "Home":
      return jump ? "gridStart" : "rowStart";
    case "End":
      return jump ? "gridEnd" : "rowEnd";
    case "PageUp":
      return "pageUp";
    case "PageDown":
      return "pageDown";
    default:
      return null;
  }
}

export function isTypingKey(event: KeyboardEvent<Element>) {
  if (event.key === "Dead") return !event.ctrlKey && !event.metaKey;
  if (event.key.length !== 1) return false;
  if (event.metaKey) return false;
  if (!event.ctrlKey) return true;
  // AltGr reads as Ctrl+Alt on Windows keyboards (French layouts: @ # { [ |).
  return event.altKey || event.getModifierState("AltGraph");
}
