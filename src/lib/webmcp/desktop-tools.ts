import type { WebMcpTool } from "./model-context";

/** The desktop bridge may invoke only declared read-only tools and non-persisting draft proposal tools of the active authenticated page. */
const registrations = new Map<WebMcpTool, number>();

export function isDesktopAllowedTool(tool: WebMcpTool) {
  return !tool.browserOnly && (tool.annotations.readOnlyHint === true || tool.annotations.desktopProposalHint === true);
}

export function registerDesktopReadTools(tools: readonly WebMcpTool[]) {
  const allowed = tools.filter(isDesktopAllowedTool);
  for (const tool of allowed) registrations.set(tool, (registrations.get(tool) ?? 0) + 1);
  return () => {
    for (const tool of allowed) {
      const n = registrations.get(tool) ?? 0;
      if (n > 1) registrations.set(tool, n - 1);
      else registrations.delete(tool);
    }
  };
}

export function desktopReadTools() {
  const entries = [...registrations.keys()];
  return entries.filter((t) => entries.filter((other) => other.name === t.name).length === 1);
}

export function desktopProposalTools() {
  return desktopReadTools().filter((t) => t.annotations.desktopProposalHint === true && t.annotations.readOnlyHint !== true);
}
