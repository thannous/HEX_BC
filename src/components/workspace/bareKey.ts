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
 * Whether a bare key (a letter, a digit, Escape, an arrow) pressed now may decide on the work of the screen whose
 * element is `root` (the Workspace, or the screen's element around it). A screen that binds bare keys asks this
 * first, in its document listener, and leaves the key alone on false.
 *
 * Yes from the work: the canvas, the panels, the notes, the toolbar, or no focus at all (the page, the dashboard's
 * main area, `root` itself). No from what leads elsewhere (the frame's `top` and `topEnd` slots, the assistant's
 * entry and place), from a field, from inside a dialog, or from outside `root`. No either with Ctrl, ⌘ or Alt held,
 * for a key already handled, while a modal dialog, a sheet or the menu drawer holds the page, and for Escape while
 * an open tooltip may be closing on it. Shift and a held key (`repeat`) are the screen's call.
 */
export function bareKeyMayDecide(event: KeyboardEvent, root: Element | null): boolean {
  if (!root || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return false;
  const main = document.getElementById("dashboard-main-content");
  if (main?.hasAttribute("inert") || modalDialogOpen()) return false;
  // A tooltip's content is in the page from the start, hidden: only an open one takes Escape.
  if (event.key === "Escape" && document.querySelector("[data-slot=tooltip-content][data-open]")) return false;
  const target = event.target instanceof Element ? event.target : null;
  if (target === null || target === document.body || target === document.documentElement || target === main
    || target === root) return true;
  if (!root.contains(target)) return false;
  if (target.closest(FIELD) || (target instanceof HTMLElement && target.isContentEditable)) return false;
  if (target.closest("[role=dialog], [role=alertdialog]")) return false;
  return target.closest(LEADS_ELSEWHERE) === null;
}
