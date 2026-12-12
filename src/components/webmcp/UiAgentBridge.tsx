"use client";

import { useEffect } from "react";
import { createAgent, registerTools } from "@ui-sdk/react/agent";
import { documentModelContext } from "@/lib/webmcp/model-context";
import { allowsViewStep, memberIsTyping } from "@/lib/webmcp/ui-agent-policy";

// One bridge for the document: it follows the components as they come and go, and has nothing to release.
let bridge: ReturnType<typeof createAgent> | undefined;
// Several screens may show it at once (a page and its dialog): the tools stay declared while one of them is shown.
let mounted = 0;
let unregister: (() => void) | undefined;

/**
 * While a screen that shows it is on the page (the quote editor, the item templates' editor, the dialog that applies a
 * template; unless MERGEONE_UI_AGENT=0), the browser's agent reads its UI SDK components and moves through them with UI
 * SDK's three WebMCP tools (`snapshot`, `query`, `act`). It writes nothing: `allowsViewStep` refuses every step that is
 * not a change of view. The written assistant can use the same local view policy in a browser without WebMCP.
 * Only a browser with WebMCP registers tools.
 */
export function UiAgentBridge() {
  useEffect(() => {
    mounted += 1;
    if (typeof documentModelContext()?.registerTool === "function") {
      bridge ??= createAgent({ allow: allowsViewStep });
      unregister ??= registerTools(bridge, { allow: allowsViewStep });
    }
    return () => {
      mounted -= 1;
      if (mounted > 0) return;
      unregister?.();
      unregister = undefined;
    };
  }, []);
  return null;
}

/**
 * A named action for the written assistant. The model never chooses a selector, a step, its
 * arguments or a component reference. Only this line's mounted, unambiguous menu may open.
 */
export async function showEstimateLineMenu(
  line: { id: string; title: string }, current: () => boolean, signal: AbortSignal,
) {
  const valid = () => mounted > 0 && !signal.aborted && current() && !memberIsTyping();
  if (!valid()) return false;
  const agent = bridge ??= createAgent({ allow: allowsViewStep });
  const label = "Plus d'actions pour " + line.title;
  // The grid can be virtualized. Give its own showLine time to mount the requested row.
  const deadline = Date.now() + 1_500;
  while (valid() && Date.now() < deadline) {
    const trigger = Array.from(document.querySelectorAll<HTMLElement>("[data-estimate-line-menu]"))
      .find(button => button.dataset.estimateLineMenu === line.id && button.getAttribute("aria-label") === label);
    if (trigger && !trigger.closest("[hidden], [inert], [data-agent-hidden], [data-agent-confirm]")) {
      const menus = agent.snapshot().filter(entry => !entry.offPage && entry.component === "menu" && entry.label === label);
      if (menus.length > 1) return false;
      const menu = menus[0];
      if (menu && valid() && !menu.confirm && menu.actions.includes("setOpen")) {
        const result = await agent.act({ steps: [{ ref: menu.ref, action: "setOpen", args: [true] }] }, { signal });
        return result.ok && !signal.aborted && current() && trigger.isConnected && trigger.getAttribute("aria-expanded") === "true";
      }
    }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  return false;
}
