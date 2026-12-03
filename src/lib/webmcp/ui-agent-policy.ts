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

/**
 * Whether the browser's agent may run a step by itself: only what changes the view. Every write stays with the
 * member, or with a tool of the page that states its own contract: a button pressed, a value typed in a field (a
 * price, a quantity), a choice made in a list, and whatever the page marked `data-agent-confirm`.
 */
export function allowsViewStep(step: UiAgentStep) {
  return !step.confirm && (VIEW_ACTIONS.get(step.component)?.includes(step.action) ?? false);
}
