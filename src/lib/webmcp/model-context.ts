export type WebMcpTool = {
  name: string;
  description: string;
  /** A browser read does not automatically grant the desktop connection the same scope. */
  browserOnly?: true;
  outputSchema?: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
  /** `desktopProposalHint`: non-persisting UI draft proposal that requires explicit confirmation on screen. */
  annotations: { readOnlyHint?: true; consequentialHint?: true; desktopProposalHint?: true; untrustedContentHint: true };
  execute: (input: unknown, context: { signal: AbortSignal }) => Promise<object>;
};

type ModelContext = {
  waitForToolsUntil?: (ready: Promise<unknown>) => void;
  registerTool: (tool: WebMcpTool, options: { signal: AbortSignal }) => Promise<void>;
};

export function documentModelContext() {
  return (document as Document & { modelContext?: ModelContext }).modelContext;
}
