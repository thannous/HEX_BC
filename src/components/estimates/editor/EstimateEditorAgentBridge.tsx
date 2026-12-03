"use client";

import { useEffect } from "react";
import { createAgent, registerTools } from "@ui-sdk/react/agent";
import { allowsViewStep } from "@/lib/webmcp/ui-agent-policy";

// One bridge for the page: it follows the components as they come and go, and has nothing to release.
let bridge: ReturnType<typeof createAgent> | undefined;

/**
 * Trial (MERGEONE_UI_AGENT=1): while the quote editor is shown, the browser's agent reads its UI SDK components
 * and moves through them with UI SDK's three WebMCP tools (`snapshot`, `query`, `act`). It writes nothing:
 * `allowsViewStep` refuses every step that is not a change of view, in the bridge and again at the tools.
 */
export function EstimateEditorAgentBridge() {
  useEffect(() => {
    bridge ??= createAgent({ allow: allowsViewStep });
    return registerTools(bridge, { allow: allowsViewStep });
  }, []);
  return null;
}
