"use client";

import { useContext, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import { TakeoffToolViewContext } from "@/components/takeoff/takeoff-tool-view";
import { SURFACE_DEDUCTION_LIMITS, surfacePointSchema, type SurfacePoint } from "@/lib/takeoff/surface-deduction-contracts";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

type ShownSurface = {
  id: string;
  pageId: string;
  sourcePage: number;
  name: string;
  revision: string | null;
  gross: number;
  net: number;
  propose: (point: SurfacePoint, reason: string, signal: AbortSignal) => Promise<object>;
};

const currentInput = z.strictObject({});
const proposalInput = z.strictObject({
  surface: z.uuid().describe("Identifiant renvoyé par lire_surface_metre."),
  feuille: z.uuid().describe("Identifiant de la feuille renvoyé par lire_surface_metre."),
  point_m: surfacePointSchema.describe("Point dans la zone, [x, y] en mètres depuis le coin supérieur gauche."),
  motif: z.string().trim().min(1).max(SURFACE_DEDUCTION_LIMITS.reason),
});
const missingSurface = { erreur: "La surface ou la feuille affichée a changé. Relisez la surface du métré." };
const describeSurface = (view: ShownSurface) => ({
  surface: view.id, feuille: view.pageId, plan: view.name.slice(0, 100), page: view.sourcePage,
  revision: view.revision?.slice(0, 40) ?? null, surface_brute_m2: view.gross, surface_nette_m2: view.net,
});

export function useSurfaceProposalTools(shown: ShownSurface | null) {
  const enabled = useContext(TakeoffToolViewContext) !== null;
  const current = useRef<{ view: ShownSurface; path: string; scope: object } | null>(null);
  useLayoutEffect(() => {
    const path = window.location.pathname;
    const prior = current.current;
    const scope = prior && prior.path === path && prior.view.id === shown?.id && prior.view.pageId === shown.pageId ? prior.scope : {};
    current.current = shown ? { view: shown, path, scope } : null;
  }, [shown]);
  useLayoutEffect(() => () => { current.current = null; }, []);

  const [tools] = useState<readonly WebMcpTool[]>(() => [
    {
      name: "lire_surface_metre",
      description: "Lit la surface sélectionnée sur la feuille retenue, son indice et ses quantités brute et nette avant toute proposition.",
      inputSchema: z.toJSONSchema(currentInput),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        if (!currentInput.safeParse(input).success) return { erreur: "Cet outil n’attend aucun argument." };
        const selected = current.current;
        return !selected || signal.aborted || selected.path !== window.location.pathname ? missingSurface : describeSurface(selected.view);
      },
    },
    {
      name: "proposer_deduction_metre",
      description: "Cherche un contour autour du point indiqué sur la surface affichée et le place en brouillon sur le dessin. Renvoie la surface nette proposée. Le chiffreur peut corriger et valider ce brouillon.",
      inputSchema: z.toJSONSchema(proposalInput),
      annotations: { untrustedContentHint: true },
      async execute(input, { signal }) {
        const args = proposalInput.safeParse(input);
        if (!args.success) return { erreur: "Indiquez la surface, la feuille, un point et le motif." };
        const selected = current.current;
        if (!selected || signal.aborted || selected.path !== window.location.pathname
          || selected.view.id !== args.data.surface || selected.view.pageId !== args.data.feuille) return missingSurface;
        const result = await selected.view.propose(args.data.point_m, args.data.motif, signal);
        if (signal.aborted || selected.path !== window.location.pathname || current.current?.scope !== selected.scope) return missingSurface;
        return "erreur" in result ? result : { ...describeSurface(selected.view), ...result };
      },
    },
  ]);
  useWebMcpTools(enabled && shown !== null, tools);
}
