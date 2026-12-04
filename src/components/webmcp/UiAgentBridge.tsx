"use client";

import { useEffect } from "react";
import { createAgent, registerTools } from "@ui-sdk/react/agent";
import { documentModelContext } from "@/lib/webmcp/model-context";
import { allowsViewStep } from "@/lib/webmcp/ui-agent-policy";

// One bridge for the document: it follows the components as they come and go, and has nothing to release.
let bridge: ReturnType<typeof createAgent> | undefined;
// Several screens may show it at once (a page and its dialog): the tools stay declared while one of them is shown.
let mounted = 0;
let unregister: (() => void) | undefined;

/**
 * While a screen that shows it is on the page (the quote editor, the item templates' editor, the dialog that applies a
 * template; unless MERGEONE_UI_AGENT=0), the browser's agent reads its UI SDK components and moves through them with UI
 * SDK's three WebMCP tools (`snapshot`, `query`, `act`). It writes nothing: `allowsViewStep` refuses every step that is
 * not a change of view, in the bridge and again at the tools. A browser without WebMCP gets no bridge at all.
 */
export function UiAgentBridge() {
  useEffect(() => {
    if (typeof documentModelContext()?.registerTool !== "function") return;
    bridge ??= createAgent({ allow: allowsViewStep });
    mounted += 1;
    unregister ??= registerTools(bridge, { allow: allowsViewStep });
    return () => {
      mounted -= 1;
      if (mounted > 0) return;
      unregister?.();
      unregister = undefined;
    };
  }, []);
  return null;
}
