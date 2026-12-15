"use client";

import { useEffect } from "react";
import { createAgent, type AgentComponent } from "@ui-sdk/react/agent";
import { documentModelContext } from "@/lib/webmcp/model-context";
import { allowsViewAction, allowsViewStep, memberIsTyping } from "@/lib/webmcp/ui-agent-policy";

// The written assistant and browser have separate cancellation lifetimes.
let bridge: ReturnType<typeof createAgent> | undefined;
// Several screens may show it at once (a page and its dialog): the tools stay declared while one of them is shown.
let mounted = 0;
let unregister: (() => void) | undefined;

function viewOnly(components: AgentComponent[]) {
  return components.map(component => !Array.isArray(component.actions) ? component : {
    ...component,
    actions: component.actions.filter(action => allowsViewAction(component, action)),
  });
}

// Keep the SDK's inputs and step policy. Project every result through the same policy, including components
// that appear after a step. A suggested action must never imply permission to edit or save a quote.
function registerViewTools(context: NonNullable<ReturnType<typeof documentModelContext>>) {
  const controller = new AbortController();
  let active: AbortSignal | undefined;
  const agent = createAgent({ allow: step => Boolean(active && !active.aborted && allowsViewStep(step)) });
  const ready = Promise.all(agent.tools.map(async tool => {
    const act = tool.name === "act";
    await context.registerTool({
      ...tool,
      description: act ? "Change uniquement la vue avec les actions annoncées par snapshot ou query. Chaque étape précise ref, action et args. Aucun enregistrement. Dans le devis, utilisez ouvrir_metre_ligne si disponible pour accéder au plan d’une ligne DPGF." : tool.description,
      annotations: { untrustedContentHint: true, ...(act && { consequentialHint: true }), ...(tool.name === "snapshot" && { readOnlyHint: true }) },
      async execute(input, options) {
        const signal = options?.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
        if (active) {
          const message = "Une consultation est déjà en cours.";
          return act ? { ok: false, error: { step: 0, message } } : { error: message };
        }
        active = signal;
        try {
          if (signal.aborted) throw new Error();
          if (tool.name === "snapshot") return viewOnly(agent.snapshot());
          if (tool.name === "query") {
            const entries = await agent.query(input as Parameters<typeof agent.query>[0]);
            if (signal.aborted) throw new Error();
            return Array.isArray(entries) ? viewOnly(entries) : entries;
          }
          const result = await agent.act(input as Parameters<typeof agent.act>[0], { signal });
          if (signal.aborted) throw new Error();
          return { ...result, appeared: viewOnly(result.appeared), ...(result.open && { open: viewOnly(result.open) }) };
        } catch {
          const message = "Consultation interrompue. Relisez les composants visibles.";
          return act ? { ok: false, error: { step: 0, message } } : { error: message };
        } finally {
          active = undefined;
        }
      },
    }, { signal: controller.signal });
  })).catch(() => controller.abort());
  try { context.waitForToolsUntil?.(ready); } catch { /* Discovery may already have ended. */ }
  return () => controller.abort();
}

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
    const context = documentModelContext();
    if (typeof context?.registerTool === "function") {
      unregister ??= registerViewTools(context);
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
