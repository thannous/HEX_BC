"use client";

import { useEffect } from "react";
import { createAgent, registerTools } from "@ui-sdk/react/agent";
import { documentModelContext } from "@/lib/webmcp/model-context";
import { allowsViewStep } from "@/lib/webmcp/ui-agent-policy";

// One bridge for the page: it follows the components as they come and go, and has nothing to release.
let bridge: ReturnType<typeof createAgent> | undefined;

/**
 * While the quote editor is shown (unless MERGEONE_UI_AGENT=0), the browser's agent reads its UI SDK components
 * and moves through them with UI SDK's three WebMCP tools (`snapshot`, `query`, `act`). It writes nothing:
 * `allowsViewStep` refuses every step that is not a change of view, in the bridge and again at the tools. A browser
 * without WebMCP gets no bridge at all.
 */
export function EstimateEditorAgentBridge() {
  useEffect(() => {
    if (typeof documentModelContext()?.registerTool !== "function") return;
    bridge ??= createAgent({ allow: allowsViewStep });
    return registerTools(bridge, { allow: allowsViewStep });
  }, []);
  return null;
}
