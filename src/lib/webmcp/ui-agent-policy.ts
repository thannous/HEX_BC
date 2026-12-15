import type { createAgent } from "@ui-sdk/react/agent";

/** A step the browser's agent asks for, as the UI SDK bridge resolves it before running it. */
export type UiAgentStep = Parameters<NonNullable<NonNullable<Parameters<typeof createAgent>[0]>["allow"]>>[0];

// What only changes what the page shows, by component. A pair that is not listed is refused.
const VIEW_ACTIONS = new Map<string, readonly string[]>([
  ["tabs", ["setValue"]],
  ["menu", ["setOpen"]],
  ["dialog", ["setOpen"]],
  ["popover", ["setOpen"]],
  ["combobox", ["setOpen"]],
]);

const TEXT_ENTRY = "textarea, [contenteditable]:not([contenteditable='false']), input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset], [type=range], [type=file], [type=color])";

/** A field holds the keyboard: what the member typed in it is not saved yet. */
export function memberIsTyping() {
  return typeof document !== "undefined" && (document.activeElement?.matches(TEXT_ENTRY) ?? false);
}

/**
 * Whether the browser's agent may run a step by itself: only what changes the view. Every write stays with the
 * member, or with a tool of the page that states its own contract: a button pressed, a value typed in a field (a
 * price, a quantity), a choice made in a list, and whatever the page marked `data-agent-confirm`. Nothing while the
 * member types in a field either: a view that opens takes the keyboard, and a quote cell left that way saves what
 * it holds.
 */
export function allowsViewAction(entry: { component: string; confirm?: string; offPage?: boolean }, action: string) {
  return !entry.confirm && !entry.offPage && !memberIsTyping() && (VIEW_ACTIONS.get(entry.component)?.includes(action) ?? false);
}

export function allowsViewStep(step: UiAgentStep) {
  return allowsViewAction(step, step.action);
}
