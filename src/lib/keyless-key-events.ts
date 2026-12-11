/**
 * Some keyboard events name no key: an autofill (the browser's or a password manager's) or a tablet's text input may
 * send `keydown` / `keyup` without `key`, although the type says it is a string. No shortcut can act on them, and each
 * handler that reads `event.key.toUpperCase()` would throw (« undefined is not an object », seen on an iPad,
 * 2026-12-09). They are stopped once, at the window in the capture phase, before any listener of the page or of React
 * sees them; what the browser does with them by default (the text typed) is left as is.
 */
const KEY_EVENTS = ["keydown", "keyup"] as const;

export function stopKeylessKeyEvent(event: Event) {
  if (typeof (event as Partial<KeyboardEvent>).key === "string") return;
  event.stopImmediatePropagation();
}

let installed = false;

/** Installs the guard once per page; first in the window's capture phase, so before every other listener. */
export function installKeylessKeyEventGuard(target: Pick<Window, "addEventListener"> | undefined =
  typeof window === "undefined" ? undefined : window) {
  if (installed || !target) return;
  installed = true;
  for (const type of KEY_EVENTS) target.addEventListener(type, stopKeylessKeyEvent, true);
}
