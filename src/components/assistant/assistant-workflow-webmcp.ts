"use client";

import { useCallback, useMemo } from "react";
import { z } from "zod";

import {
  correctAssistantMaterialFromPage, prepareAssistantMaterialFromPage, readAssistantCctpFromPage, readEstimateSendBlockersFromPage,
  readSelectedEstimateLineFromPage,
} from "@/app/dashboard/_actions/assistant-workflows";
import { sendBlockersPageTool, sendBlockersToolOutput } from "@/lib/assistant/send-blockers";
import {
  assistantCctpReviewTool, assistantMaterialCorrectionTool, assistantMaterialDraftReadTool, assistantMaterialDraftTool, selectedEstimateLineTool,
  type AssistantMaterialDraftView, type AssistantWorkflow,
} from "@/lib/assistant/workflow-contract";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

import type { EstimateSelection } from "./dock-context";

const stale = { erreur: "La page active a changé. Relisez le contexte de la page." };

export function useAssistantWorkflowWebMcpTools({
  enabled, pathname, userId, tenantId, versionId, hasSelectedLine, materialProjectId, getSelectedLine, showWorkflow, materialDraftView,
}: {
  enabled: boolean;
  pathname: string;
  userId: string;
  tenantId: string;
  versionId?: string;
  hasSelectedLine: boolean;
  materialProjectId?: string;
  getSelectedLine(): EstimateSelection | null;
  showWorkflow(workflow: AssistantWorkflow): boolean;
  /** The open draft the card shows, given only while one may be corrected: its tools exist only then (TI-744). */
  materialDraftView?: () => AssistantMaterialDraftView | undefined;
}) {
  const owner = useMemo(() => ({ userId, tenantId }), [userId, tenantId]);
  const active = useCallback((signal: AbortSignal) => !signal.aborted && window.location.pathname === pathname, [pathname]);
  const lineTools = useMemo<WebMcpTool[]>(() => {
    if (!versionId || !hasSelectedLine) return [];
    return [{
      name: selectedEstimateLineTool.name,
      description: selectedEstimateLineTool.description,
      inputSchema: z.toJSONSchema(selectedEstimateLineTool.input),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        if (!active(signal)) return stale;
        const line = getSelectedLine();
        if (!selectedEstimateLineTool.input.safeParse(input).success || line?.versionId !== versionId || !line.lineId) {
          return { erreur: "Sélectionnez une seule ligne dans le devis." };
        }
        const result = await readSelectedEstimateLineFromPage(owner, versionId, line.lineId);
        const identity = { id: line.lineId, designation: line.label ?? null };
        if (getSelectedLine() !== line) {
          return { ...identity, erreur: "La sélection a changé. Relisez la ligne sélectionnée." };
        }
        if (!active(signal)) return { ...identity, ...stale };
        return result.ok ? result.data : { ...identity, erreur: result.message };
      },
    }];
  }, [active, owner, versionId, hasSelectedLine, getSelectedLine]);

  const tools = useMemo(() => {
    const tools: WebMcpTool[] = [];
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
    if (versionId && pathname !== `/dashboard/estimates/${versionId}/edit`) tools.push({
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
    // An agent on the page reads and corrects the draft shown when it calls: the page applies all or nothing, and says why.
    if (materialProjectId && materialDraftView) tools.push({
      name: assistantMaterialDraftReadTool.name,
      description: assistantMaterialDraftReadTool.description.replace("en posant la question", "à l’appel"),
      inputSchema: z.toJSONSchema(assistantMaterialDraftReadTool.input),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        if (!active(signal)) return stale;
        const draft = materialDraftView();
        if (!assistantMaterialDraftReadTool.input.safeParse(input).success || !draft) return { erreur: "Aucun brouillon de demande de matériel modifiable n’est ouvert." };
        return { lignes: draft.lines.map(({ productType }, index) => ({ rang: index + 1, article: productType || null })) };
      },
    }, {
      name: assistantMaterialCorrectionTool.name,
      description: assistantMaterialCorrectionTool.description + " Agit sur le brouillon affiché à l’appel ; chaque quantité ou dimension reste à vérifier.",
      inputSchema: z.toJSONSchema(assistantMaterialCorrectionTool.input),
      annotations: { untrustedContentHint: true },
      async execute(input, { signal }) {
        if (!active(signal)) return stale;
        const args = assistantMaterialCorrectionTool.input.safeParse(input);
        const draft = materialDraftView();
        if (!args.success) return { erreur: "La correction du brouillon de matériel est invalide." };
        if (!draft) return { erreur: "Aucun brouillon de demande de matériel modifiable n’est ouvert." };
        const result = await correctAssistantMaterialFromPage(owner, materialProjectId, draft, args.data);
        if (!active(signal)) return stale;
        if (!result.ok) return { erreur: result.message };
        if (!("correction" in result.data)) return { clarification: result.data.message };
        return showWorkflow({ kind: "material_correction", projectId: materialProjectId, ...result.data.correction })
          ? { message: "La correction est appliquée au brouillon à l’écran. Rien n’est enregistré." }
          : { message: "La correction n’a pas été appliquée : le brouillon dit pourquoi." };
      },
    });
    return tools;
  }, [pathname, active, owner, versionId, materialProjectId, showWorkflow, materialDraftView]);

  useWebMcpTools(enabled && lineTools.length > 0, lineTools);
  useWebMcpTools(enabled && tools.length > 0, tools);
}
