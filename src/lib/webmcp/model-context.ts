export type WebMcpTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint?: true; untrustedContentHint: true };
  execute: (input: unknown, context: { signal: AbortSignal }) => Promise<object>;
};

type ModelContext = {
  registerTool: (tool: WebMcpTool, options: { signal: AbortSignal }) => Promise<void>;
};

export function documentModelContext() {
  return (document as Document & { modelContext?: ModelContext }).modelContext;
}
