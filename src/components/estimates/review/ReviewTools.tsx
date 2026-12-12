"use client";

import { useLayoutEffect, useMemo, useRef } from "react";
import { z } from "zod";
import { readDraftReview } from "@/app/dashboard/_actions/estimate-review";
import { sameEstimateVersionToken } from "@/lib/estimates/version-token";
import { agentQuery, reviewDescription, toolResult } from "@/lib/estimates/review/contract";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";

export type ReviewScope = { projectId: string; versionId: string; token: string };

export function ReviewTools({ projectId, versionId, token }: Omit<ReviewScope, "token"> & { token: string | null }) {
  // Desktop pairs with the tool identity. Keep it across autosaves, invalidate each pending read instead.
  const snapshot = useRef<{ token: string } | null>(null);
  useLayoutEffect(() => {
    snapshot.current = token ? { token } : null;
    return () => { snapshot.current = null; };
  }, [projectId, versionId, token]);
  const tools = useMemo<WebMcpTool[]>(() => {
    let pending = false;
    return [{
      name: "analyser_brouillon", description: reviewDescription,
      inputSchema: z.toJSONSchema(agentQuery), outputSchema: z.toJSONSchema(toolResult),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        const start = snapshot.current;
        const token = start?.token;
        const current = () => !signal.aborted && start === snapshot.current &&
          !document.activeElement?.closest("input, textarea, select, [contenteditable=true]") &&
          window.location.pathname === "/dashboard/estimates/" + versionId + "/edit";
        if (!token || !current() || pending) return { erreur: "Revue indisponible sur cette page ou déjà en cours." };
        const parsed = agentQuery.safeParse(input);
        if (!parsed.success) return { erreur: "Paramètres de contrôle invalides." };
        pending = true;
        try {
          const result = await readDraftReview({ projectId, versionId, token, query: parsed.data });
          if (!current()) return { erreur: "Le devis n’est plus affiché." };
          if ("erreur" in result) return { erreur: result.erreur };
          if (!sameEstimateVersionToken(result.report.revision, token) || result.report.version !== versionId) return { erreur: "La version a changé." };
          return toolResult.parse(result.report);
        } catch {
          return { erreur: "Relancez la revue du brouillon." };
        } finally {
          pending = false;
        }
      },
    }];
  }, [projectId, versionId]);
  useWebMcpTools(true, tools);
  return null;
}
