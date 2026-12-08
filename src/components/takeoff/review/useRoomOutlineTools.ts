"use client";

import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import { useDashboardAssistant } from "@/components/assistant/dock-context";
import {
  TakeoffBrowserToolsEnabledContext,
  TakeoffToolViewContext,
} from "@/components/takeoff/takeoff-tool-view";
import {
  roomOutlineProposeTool,
  roomOutlineSheetReadTool,
  type RoomOutlineWorkflow,
} from "@/lib/assistant/room-outline-contract";
import type { RoomOutlinePoint } from "@/lib/takeoff/room-outline-contracts";
import { registerDesktopReadTools } from "@/lib/webmcp/desktop-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

export type ShownRoomSurfaceSummary = {
  id: string;
  designation: string;
  surface_m2: number;
  bounds_m: readonly [number, number, number, number] | null;
};

export type ShownRoomSheet = {
  jobId: string;
  pageId: string;
  sourcePage: number;
  name: string;
  revision: string | null;
  widthM: number;
  heightM: number;
  scaleLabel: string;
  surfaces: readonly ShownRoomSurfaceSummary[];
  hasDraft: boolean;
  propose: (
    input: {
      designation: string;
      finishTag?: string;
      note?: string;
      point?: RoomOutlinePoint;
      outline?: RoomOutlinePoint[];
    },
    signal: AbortSignal,
  ) => Promise<object>;
  applyAssistantProposal: (workflow: RoomOutlineWorkflow) => boolean;
};

const missingSheet = { erreur: "La feuille affichée a changé. Relisez la feuille avec lire_feuille_pieces." };

const describeSheet = (view: ShownRoomSheet) => ({
  job_id: view.jobId,
  feuille: view.pageId,
  plan: view.name.slice(0, 120),
  page: view.sourcePage,
  revision: view.revision?.slice(0, 40) ?? null,
  largeur_m: view.widthM,
  hauteur_m: view.heightM,
  echelle: view.scaleLabel,
  surfaces: view.surfaces.slice(0, 100),
  surfaces_total: view.surfaces.length,
  brouillon_en_cours: view.hasDraft,
});

/**
 * Registers room outline proposal tools (`lire_feuille_pieces`, `proposer_contour_piece`) for:
 * - browser WebMCP (`useWebMcpTools`, gated by `MERGEONE_WEBMCP` inside `TakeoffPageTools`),
 * - connected desktop MCP agents (`registerDesktopReadTools` / `Agent du poste`),
 * - the integrated assistant dock (`registerRoomOutlinePage`).
 * Nothing is written to the database without explicit human validation on screen.
 */
export function useRoomOutlineTools(shown: ShownRoomSheet | null) {
  const inTakeoffPageTools = useContext(TakeoffToolViewContext) !== null;
  const browserToolsEnabled = useContext(TakeoffBrowserToolsEnabledContext);
  const webMcpAllowed = !inTakeoffPageTools || browserToolsEnabled;
  const dock = useDashboardAssistant();
  const registerRoomOutlinePage = dock?.registerRoomOutlinePage;
  const current = useRef<{ view: ShownRoomSheet; path: string; scope: object } | null>(null);

  useLayoutEffect(() => {
    const path = window.location.pathname;
    const prior = current.current;
    const scope =
      prior && prior.path === path && prior.view.jobId === shown?.jobId && prior.view.pageId === shown.pageId
        ? prior.scope
        : {};
    current.current = shown ? { view: shown, path, scope } : null;
  }, [shown]);

  useLayoutEffect(() => () => { current.current = null; }, []);

  // Register active editable sheet with the integrated assistant dock.
  const activeKey = shown ? `${shown.jobId}:${shown.pageId}` : null;
  useEffect(() => {
    if (!registerRoomOutlinePage || !activeKey) return;
    const pathname = window.location.pathname;
    return registerRoomOutlinePage({
      pathname,
      sheet() {
        const entry = current.current;
        if (!entry || entry.path !== window.location.pathname) return undefined;
        return {
          jobId: entry.view.jobId,
          pageId: entry.view.pageId,
          ...(entry.view.hasDraft ? { hasDraft: true } : {}),
        };
      },
      run(workflow) {
        const entry = current.current;
        if (!entry || entry.path !== window.location.pathname) return false;
        return entry.view.applyAssistantProposal(workflow);
      },
    });
  }, [registerRoomOutlinePage, activeKey]);

  const [tools] = useState<readonly WebMcpTool[]>(() => [
    {
      name: roomOutlineSheetReadTool.name,
      description: roomOutlineSheetReadTool.description,
      inputSchema: z.toJSONSchema(roomOutlineSheetReadTool.input),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        if (!roomOutlineSheetReadTool.input.safeParse(input ?? {}).success) {
          return { erreur: "Cet outil n’attend aucun argument." };
        }
        const selected = current.current;
        return !selected || signal.aborted || selected.path !== window.location.pathname
          ? missingSheet
          : describeSheet(selected.view);
      },
    },
    {
      name: roomOutlineProposeTool.name,
      description: roomOutlineProposeTool.description,
      inputSchema: z.toJSONSchema(roomOutlineProposeTool.input),
      annotations: { desktopProposalHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        const args = roomOutlineProposeTool.input.safeParse(input);
        if (!args.success) {
          return { erreur: "Indiquez la feuille, une désignation et soit point_m, soit contour_m." };
        }
        if (Boolean(args.data.point_m) === Boolean(args.data.contour_m)) {
          return { erreur: "Indiquez soit un point_m [x, y] en mètres, soit un polygone fermé contour_m." };
        }
        const selected = current.current;
        if (
          !selected ||
          signal.aborted ||
          selected.path !== window.location.pathname ||
          selected.view.pageId !== args.data.feuille
        ) {
          return missingSheet;
        }
        const result = await selected.view.propose(
          {
            designation: args.data.designation,
            finishTag: args.data.finition,
            note: args.data.note,
            point: args.data.point_m,
            outline: args.data.contour_m,
          },
          signal,
        );
        if (
          signal.aborted ||
          selected.path !== window.location.pathname ||
          current.current?.scope !== selected.scope
        ) {
          return missingSheet;
        }
        return "erreur" in result
          ? result
          : {
              feuille: selected.view.pageId,
              plan: selected.view.name.slice(0, 120),
              page: selected.view.sourcePage,
              designation: args.data.designation,
              finition: args.data.finition ?? null,
              ...result,
            };
      },
    },
  ]);

  const active = shown !== null;
  useWebMcpTools(active && webMcpAllowed, tools);
  useEffect(() => {
    if (!active || webMcpAllowed) return;
    return registerDesktopReadTools(tools);
  }, [active, webMcpAllowed, tools]);
}
