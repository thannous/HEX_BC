// UI SDK marks an open popup `data-open`; a popup kept mounted while closed stays in the page with `data-closed` and
// `hidden`. It marks nothing for a non-modal popup, so our dialog and sheet contents (a sheet is a dialog) say it with
// `data-modal="false"` (an alert dialog is always modal). Only an open, modal window counts.
export const OPEN_MODAL_SELECTOR = [
  "[data-slot='dialog-content'][data-open]:not([data-modal='false'])",
  "[data-slot='alert-dialog-content'][data-open]",
  // No `:modal`: a browser that does not know it would reject the whole selector, in a listener of every page.
  "[aria-modal='true']:not([hidden])", "dialog[open]",
].join(", ");

/** An open modal dialog holds the keyboard: the shortcut leaves it alone. */
export function modalDialogOpen(root: ParentNode = document) {
  return root.querySelector(OPEN_MODAL_SELECTOR) !== null;
}
