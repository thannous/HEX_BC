import type { WebMcpTool } from "./model-context";

/** The desktop bridge may invoke only the same declared, read-only tools as the active authenticated page. */
const registrations = new Map<WebMcpTool, number>();
export function registerDesktopReadTools(tools: readonly WebMcpTool[]) {
  const reads = tools.filter((t) => t.annotations.readOnlyHint === true);
  for (const tool of reads) registrations.set(tool, (registrations.get(tool) ?? 0) + 1);
  return () => {
    for (const tool of reads) {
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
