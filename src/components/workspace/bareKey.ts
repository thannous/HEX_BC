import { modalDialogOpen } from "@/lib/assistant/dock-presentation";

// What leads elsewhere in a Workspace: the top row (tabs or the screens' navigation, the screen's strip) and the
// assistant's entry beside the toolbar and its place over the canvas. Read from the frame's slot attributes.
const LEADS_ELSEWHERE = [
  "[data-workspace-slot=top]",
  "[data-workspace-slot=top-end]",
  "[data-workspace-assistant-entry]",
  "[data-workspace-assistant]",
].join(", ");

// A key typed in a field is the field's.
const FIELD = "input, textarea, select, [contenteditable]:not([contenteditable=false])";

/**
 * Whether a key pressed now is not for a bare shortcut, wherever it was pressed: with Ctrl, ⌘ or Alt held, already
 * handled, while an input method composes, while a modal dialog, a sheet or the menu drawer holds the page, from a
 * field (a grid cell being edited holds one), or from inside a dialog. The one piece every bare key of a tool screen
 * asks first: a screen's decision keys (bareKeyMayDecide) and the view key M of « Plan seul ».
 */
export function bareKeyWithheld(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return true;
  if (document.getElementById("dashboard-main-content")?.hasAttribute("inert") || modalDialogOpen()) return true;
  const target = event.target instanceof Element ? event.target : null;
  if (target === null) return false;
  if (target.closest(FIELD) || (target instanceof HTMLElement && target.isContentEditable)) return true;
  return target.closest("[role=dialog], [role=alertdialog]") !== null;
}

/**
 * Whether a bare key (a letter, a digit, Escape, an arrow) pressed now may decide on the work of the screen whose
 * element is `root` (the Workspace, or the screen's element around it). A screen that binds bare keys asks this
 * first, in its document listener, and leaves the key alone on false.
 *
 * Yes from the work: the canvas, the panels, the notes, the toolbar, or no focus at all (the page, the dashboard's
 * main area, `root` itself). No from what leads elsewhere (the frame's `top` and `topEnd` slots, the assistant's
 * entry and place), from outside `root`, and whenever bareKeyWithheld says the key is not for a shortcut (a field, a
 * dialog, a modifier, a key already handled, a modal dialog, a sheet or the menu drawer holding the page); no either
 * for Escape while an open tooltip may be closing on it. Shift and a held key (`repeat`) are the screen's call.
 */
export function bareKeyMayDecide(event: KeyboardEvent, root: Element | null): boolean {
  if (!root || bareKeyWithheld(event)) return false;
  // A tooltip's content is in the page from the start, hidden: only an open one takes Escape.
  if (event.key === "Escape" && document.querySelector("[data-slot=tooltip-content][data-open]")) return false;
  const target = event.target instanceof Element ? event.target : null;
  const main = document.getElementById("dashboard-main-content");
  if (target === null || target === document.body || target === document.documentElement || target === main
    || target === root) return true;
  if (!root.contains(target)) return false;
  return target.closest(LEADS_ELSEWHERE) === null;
}
