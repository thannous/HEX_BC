"use client";

import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import { useDashboardAssistant } from "@/components/assistant/dock-context";
import { TakeoffBrowserToolsEnabledContext } from "@/components/takeoff/takeoff-tool-view";
import {
  surfaceDeductionProposeTool,
  surfaceDeductionReadTool,
  type SurfaceDeductionWorkflow,
} from "@/lib/assistant/surface-deduction-contract";
import type { SurfacePoint } from "@/lib/takeoff/surface-deduction-contracts";
import { withToolOutputs, surfaceOutputs } from "@/lib/takeoff/review-tool-results";
import { registerDesktopReadTools } from "@/lib/webmcp/desktop-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

/** What holds the viewer back: another action, a room outline in progress, or the plan still being drawn. */
export type SurfaceToolBlocker = "action" | "room" | "paint" | null;

export type ShownSurface = {
  jobId: string;
  id: string;
  pageId: string;
  sourcePage: number;
  name: string;
  revision: string | null;
  gross: number;
  net: number;
  hasDraft: boolean;
  /** A proposal is refused while anything holds the viewer; the assistant's draft, a state change only, opens during a repaint. */
  blockedBy: SurfaceToolBlocker;
  propose: (point: SurfacePoint, reason: string, signal: AbortSignal) => Promise<object>;
  applyAssistantProposal: (workflow: SurfaceDeductionWorkflow) => boolean;
};

const BLOCKED: Record<Exclude<SurfaceToolBlocker, null>, string> = {
  action: "Terminez l’action déjà en cours dans le lecteur avant de proposer une zone à déduire.",
  room: "Terminez le contour de pièce déjà en cours dans le lecteur.",
  paint: "Attendez la fin du rendu du plan avant de proposer une zone à déduire.",
};
const missingSurface = { erreur: "La surface ou la feuille affichée a changé. Relisez la surface du métré." };
const describeSurface = (view: ShownSurface) => ({
  surface: view.id, feuille: view.pageId, plan: view.name.slice(0, 100), page: view.sourcePage,
  revision: view.revision?.slice(0, 40) ?? null, surface_brute_m2: view.gross, surface_nette_m2: view.net,
});

/**
 * Registers the surface deduction proposal tools (`lire_surface_metre`, `proposer_deduction_metre`) for:
 * - browser WebMCP (`useWebMcpTools`, gated by `MERGEONE_WEBMCP` inside `TakeoffPageTools`),
 * - connected desktop MCP agents (`registerDesktopReadTools` / « Agent du poste »),
 * - the integrated assistant dock (`registerSurfaceDeductionPage`).
 * Nothing is written to the database without the estimator's explicit validation on screen.
 */
export function useSurfaceProposalTools(shown: ShownSurface | null) {
  // Browser WebMCP only where the takeoff page enables it (MERGEONE_WEBMCP); the desktop agent otherwise.
  const webMcpAllowed = useContext(TakeoffBrowserToolsEnabledContext);
  const registerSurfaceDeductionPage = useDashboardAssistant()?.registerSurfaceDeductionPage;
  const current = useRef<{ view: ShownSurface; path: string; scope: object } | null>(null);
  useLayoutEffect(() => {
    const path = window.location.pathname;
    const prior = current.current;
    const scope = prior && prior.path === path && prior.view.jobId === shown?.jobId && prior.view.id === shown.id
      && prior.view.pageId === shown.pageId ? prior.scope : {};
    current.current = shown ? { view: shown, path, scope } : null;
  }, [shown]);
  useLayoutEffect(() => () => { current.current = null; }, []);

  // The selected surface, declared to the integrated assistant dock while it stays the same surface.
  const activeKey = shown ? `${shown.jobId}:${shown.pageId}:${shown.id}` : null;
  useEffect(() => {
    if (!registerSurfaceDeductionPage || !activeKey) return;
    return registerSurfaceDeductionPage({
      pathname: window.location.pathname,
      surface() {
        const entry = current.current;
        if (!entry || entry.path !== window.location.pathname) return undefined;
        return {
          jobId: entry.view.jobId, pageId: entry.view.pageId, itemId: entry.view.id,
          ...(entry.view.hasDraft ? { hasDraft: true } : {}),
        };
      },
      run(workflow) {
        const entry = current.current;
        if (!entry || entry.path !== window.location.pathname || workflow.jobId !== entry.view.jobId
          || workflow.pageId !== entry.view.pageId || workflow.itemId !== entry.view.id
          || (entry.view.blockedBy !== null && entry.view.blockedBy !== "paint")) return false;
        return entry.view.applyAssistantProposal(workflow);
      },
    });
  }, [registerSurfaceDeductionPage, activeKey]);

  const [tools] = useState<readonly WebMcpTool[]>(() => withToolOutputs([
    {
      name: surfaceDeductionReadTool.name,
      description: surfaceDeductionReadTool.description,
      inputSchema: z.toJSONSchema(surfaceDeductionReadTool.input),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        if (!surfaceDeductionReadTool.input.safeParse(input ?? {}).success) return { erreur: "Cet outil n’attend aucun argument." };
        const selected = current.current;
        return !selected || signal.aborted || selected.path !== window.location.pathname ? missingSurface
          : { ...describeSurface(selected.view), brouillon_en_cours: selected.view.hasDraft };
      },
    },
    {
      name: surfaceDeductionProposeTool.name,
      description: surfaceDeductionProposeTool.description,
      inputSchema: z.toJSONSchema(surfaceDeductionProposeTool.input),
      annotations: { desktopProposalHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        const args = surfaceDeductionProposeTool.input.safeParse(input);
        if (!args.success) return { erreur: "Indiquez la surface, la feuille, un point et le motif." };
        const selected = current.current;
        if (!selected || signal.aborted || selected.path !== window.location.pathname
          || selected.view.id !== args.data.surface || selected.view.pageId !== args.data.feuille) return missingSurface;
        if (selected.view.blockedBy) return { erreur: BLOCKED[selected.view.blockedBy] };
        const result = await selected.view.propose(args.data.point_m, args.data.motif, signal);
        if (signal.aborted || selected.path !== window.location.pathname || current.current?.scope !== selected.scope) return missingSurface;
        return "erreur" in result ? result : { ...describeSurface(selected.view), ...result, etat: "brouillon_a_valider" };
      },
    },
  ], surfaceOutputs));

  const active = shown !== null;
  useWebMcpTools(active && webMcpAllowed, tools);
  useEffect(() => {
    if (!active || webMcpAllowed) return;
    return registerDesktopReadTools(tools);
  }, [active, webMcpAllowed, tools]);
}
