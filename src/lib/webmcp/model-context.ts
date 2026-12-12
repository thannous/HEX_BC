export type WebMcpTool = {
  name: string;
  description: string;
  outputSchema?: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
  /** `desktopProposalHint`: non-persisting UI draft proposal that requires explicit confirmation on screen. */
  annotations: { readOnlyHint?: true; desktopProposalHint?: true; untrustedContentHint: true };
  execute: (input: unknown, context: { signal: AbortSignal }) => Promise<object>;
};

type ModelContext = {
  waitForToolsUntil?: (ready: Promise<unknown>) => void;
  registerTool: (tool: WebMcpTool, options: { signal: AbortSignal }) => Promise<void>;
};

export function documentModelContext() {
  return (document as Document & { modelContext?: ModelContext }).modelContext;
}
