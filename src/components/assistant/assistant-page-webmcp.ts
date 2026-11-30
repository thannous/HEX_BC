import { assistantPageForPath, assistantPageInfo, assistantPageTool } from "@/lib/assistant/page-context";
import type { WebMcpTool } from "@/lib/webmcp/model-context";

export const assistantPageWebMcpTools: readonly WebMcpTool[] = [{
  name: assistantPageTool.name,
  description: assistantPageTool.description,
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, untrustedContentHint: true },
  async execute(input, { signal }) {
    if (signal.aborted || !assistantPageTool.input.safeParse(input).success) return { erreur: "Lecture de la page impossible." };
    const page = assistantPageForPath(window.location.pathname);
    return page ? assistantPageInfo(page) : { erreur: "La page MergeOne n’est pas identifiée." };
  },
}];
