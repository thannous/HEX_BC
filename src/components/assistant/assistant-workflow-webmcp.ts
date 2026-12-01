"use client";

import { useLayoutEffect, useMemo, useRef } from "react";
import { z } from "zod";

import {
  prepareAssistantMaterialFromPage, readAssistantCctpFromPage, readEstimateSendBlockersFromPage, readSelectedEstimateLineFromPage,
} from "@/app/dashboard/_actions/assistant-workflows";
import { sendBlockersPageTool, sendBlockersToolOutput } from "@/lib/assistant/send-blockers";
import {
  assistantCctpReviewTool, assistantMaterialDraftTool, selectedEstimateLineTool, type AssistantWorkflow,
} from "@/lib/assistant/workflow-contract";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

import type { EstimateSelection } from "./dock-context";

export function useAssistantWorkflowWebMcpTools({
  enabled, pathname, userId, tenantId, versionId, canSelectLine, materialProjectId, selection, showWorkflow,
}: {
  enabled: boolean;
  pathname: string;
  userId: string;
  tenantId: string;
  versionId?: string;
  canSelectLine: boolean;
  materialProjectId?: string;
  selection: EstimateSelection | null;
  showWorkflow(workflow: AssistantWorkflow): boolean;
}) {
  const selected = useRef(selection);
  useLayoutEffect(() => { selected.current = selection; }, [selection]);

  const tools = useMemo(() => {
    const owner = { userId, tenantId };
    const tools: WebMcpTool[] = [];
    const active = (signal: AbortSignal) => !signal.aborted && window.location.pathname === pathname;
    const stale = { erreur: "La page active a changé. Relisez le contexte de la page." };
    if (versionId && canSelectLine) tools.push({
      name: selectedEstimateLineTool.name,
      description: selectedEstimateLineTool.description,
      inputSchema: z.toJSONSchema(selectedEstimateLineTool.input),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        if (!active(signal)) return stale;
        const line = selected.current;
        if (!selectedEstimateLineTool.input.safeParse(input).success || line?.versionId !== versionId || !line.lineId) {
          return { erreur: "Sélectionnez une seule ligne dans le devis." };
        }
        const result = await readSelectedEstimateLineFromPage(owner, versionId, line.lineId);
        if (!active(signal)) return stale;
        return result.ok ? result.data : { erreur: result.message };
      },
    });
    if (versionId) tools.push({
      name: assistantCctpReviewTool.name,
      description: assistantCctpReviewTool.description,
      inputSchema: z.toJSONSchema(assistantCctpReviewTool.input),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        if (!active(signal)) return stale;
        const args = assistantCctpReviewTool.input.safeParse(input);
        if (!args.success) return { erreur: "La demande de revue du CCTP est invalide." };
        const result = await readAssistantCctpFromPage(owner, versionId, args.data);
        if (!active(signal)) return stale;
        if (!result.ok) return { erreur: result.message };
        const presented = showWorkflow({ kind: "cctp", versionId, report: result.data, openFirst: args.data.ouvrirPremiere === true });
        return { ...result.data, aperçu_affiché: presented };
      },
    });
    if (versionId) tools.push({
      name: sendBlockersPageTool.name,
      description: sendBlockersPageTool.description,
      inputSchema: z.toJSONSchema(sendBlockersPageTool.input),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        if (!active(signal)) return stale;
        if (!sendBlockersPageTool.input.safeParse(input).success) return { erreur: "La demande du contrôle d’envoi est invalide." };
        const result = await readEstimateSendBlockersFromPage(owner, versionId);
        if (!active(signal)) return stale;
        return result.ok ? sendBlockersToolOutput(result.data) : { erreur: result.message };
      },
    });
    if (materialProjectId) tools.push({
      name: assistantMaterialDraftTool.name,
      description: assistantMaterialDraftTool.description,
      inputSchema: z.toJSONSchema(assistantMaterialDraftTool.input),
      annotations: { untrustedContentHint: true },
      async execute(input, { signal }) {
        if (!active(signal)) return stale;
        const args = assistantMaterialDraftTool.input.safeParse(input);
        if (!args.success) return { erreur: "Les informations de la demande de matériel sont invalides." };
        const result = await prepareAssistantMaterialFromPage(owner, materialProjectId, args.data);
        if (!active(signal)) return stale;
        if (!result.ok) return { erreur: result.message };
        if (!("draft" in result.data)) return { clarification: result.data.message };
        return showWorkflow({ kind: "material", projectId: materialProjectId, draft: result.data.draft })
          ? { message: "Vérifiez et confirmez le brouillon de matériel à l’écran." }
          : { message: "Un brouillon ou un enregistrement précédent de demande de matériel attend déjà une décision à l’écran : rien n’a été ouvert." };
      },
    });
    return tools;
  }, [pathname, userId, tenantId, versionId, canSelectLine, materialProjectId, showWorkflow]);

  useWebMcpTools(enabled && tools.length > 0, tools);
}
