"use client";

import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import { useDashboardAssistant } from "@/components/assistant/dock-context";
import { TakeoffBrowserToolsEnabledContext } from "@/components/takeoff/takeoff-tool-view";
import { countSymbolProposeTool, countSymbolSheetReadTool } from "@/lib/assistant/count-symbol-contract";
import type { SymbolExample } from "@/lib/takeoff/count-marks-symbol-contracts";
import { registerDesktopReadTools } from "@/lib/webmcp/desktop-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

import { withToolOutputs } from "@/lib/takeoff/review-tool-results";
import { countOutputs, countReview, type CountReview } from "./count-review-tools";

const reviewInput = z.strictObject({
  debut: z.int().nonnegative().optional(), reponse: z.uuid().optional(), revision: z.int().nonnegative().optional(),
});
export type VisibleCountSheet = {
  review?: CountReview | null;
  projectId: string;
  itemId: string;
  answerId: string;
  page: number;
  planName: string | null;
  example: SymbolExample | null;
  /** Frames the example in the search's draft selection, on screen: nothing is searched nor saved. */
  frame: (example: SymbolExample) => true | { erreur: string };
};

type Shown = { current: { sheet: VisibleCountSheet; location: string } | null };
/** The sheet still shown at this address, unless the call was cancelled. */
const visibleSheet = (shown: Shown, signal?: AbortSignal) =>
  !signal?.aborted && shown.current?.location === window.location.href ? shown.current.sheet : null;

const missing = { erreur: "La feuille ou le poste a changé. Relisez la feuille de comptage." };
const NEXT_STEP = "Le symbole d’exemple est encadré en brouillon sur la feuille. Aucune recherche n’est lancée et rien n’est enregistré : le chiffreur vérifie le cadre puis clique lui-même sur « Rechercher » (« Relancer » après une recherche précédente).";

/**
 * Registers the symbol count proposal tools (`lire_feuille_comptage`, `proposer_reperes_metre`) for:
 * - browser WebMCP (`useWebMcpTools`, gated by `MERGEONE_WEBMCP` inside `TakeoffPageTools`),
 * - connected desktop MCP agents (`registerDesktopReadTools` / « Agent du poste »),
 * - the integrated assistant dock (`registerCountSymbolPage`).
 * A proposal only frames the example symbol on screen; the search, which records the marks it finds as proposals to
 * review, starts on the estimator's own click.
 */
export function useCountSymbolTools(available: boolean, sheet: VisibleCountSheet | null, painted: boolean) {
  // Browser WebMCP only where the takeoff page enables it (MERGEONE_WEBMCP); the desktop agent otherwise.
  const webMcpAllowed = useContext(TakeoffBrowserToolsEnabledContext);
  const registerCountSymbolPage = useDashboardAssistant()?.registerCountSymbolPage;
  const current = useRef<Shown["current"]>(null);
  const lastPaint = useRef<string | null>(null);
  useLayoutEffect(() => {
    const location = window.location.href;
    const identity = available && sheet ? `${location}:${sheet.answerId}:${sheet.page}` : null;
    // A sheet once painted stays readable while it is drawn again at another scale (a zoom, a resize).
    if (painted || lastPaint.current !== identity) lastPaint.current = painted ? identity : null;
    current.current = sheet && identity !== null && lastPaint.current === identity ? { sheet, location } : null;
    return () => { current.current = null; };
  }, [available, painted, sheet]);

  // The counting sheet, declared to the integrated assistant dock while the same reading and page stay shown.
  const activeKey = available && sheet ? `${sheet.projectId}:${sheet.itemId}:${sheet.answerId}:${sheet.page}` : null;
  useEffect(() => {
    if (!registerCountSymbolPage || !activeKey) return;
    return registerCountSymbolPage({
      pathname: window.location.pathname,
      sheet() {
        const shown = visibleSheet(current);
        return shown ? {
          itemId: shown.itemId, answerId: shown.answerId, page: shown.page,
          example: shown.example ? { box: shown.example.box, ...(shown.example.isEquipment && { isEquipment: true as const }) } : null,
        } : undefined;
      },
      run(workflow) {
        const shown = visibleSheet(current);
        if (!shown || workflow.projectId !== shown.projectId || workflow.itemId !== shown.itemId
          || workflow.answerId !== shown.answerId || workflow.page !== shown.page) return false;
        return shown.frame({ answerId: shown.answerId, page: shown.page, box: workflow.box,
          ...(workflow.isEquipment && { isEquipment: true as const }) }) === true;
      },
    });
  }, [registerCountSymbolPage, activeKey]);

  const [tools] = useState<readonly WebMcpTool[]>(() => withToolOutputs([
    {
      name: countSymbolSheetReadTool.name,
      description: countSymbolSheetReadTool.description + " Pour les résultats, utilisez lire_bilan_comptage.",
      inputSchema: z.toJSONSchema(countSymbolSheetReadTool.input),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        if (!countSymbolSheetReadTool.input.safeParse(input ?? {}).success) return { erreur: "Cet outil n’attend aucun argument." };
        const shown = visibleSheet(current, signal);
        // The same shape as proposer_reperes_metre's `exemple`, on every channel (the integrated assistant's read too).
        return shown ? { poste: shown.itemId, reponse: shown.answerId, page: shown.page, plan: shown.planName,
          exemple: shown.example ? { cadre: shown.example.box, equipement: shown.example.isEquipment === true } : null } : missing;
      },
    },
    {
      name: countSymbolProposeTool.name,
      description: countSymbolProposeTool.description,
      inputSchema: z.toJSONSchema(countSymbolProposeTool.input),
      annotations: { desktopProposalHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        const args = countSymbolProposeTool.input.safeParse(input);
        if (!args.success) return { erreur: "Indiquez le poste, la réponse, la page et le cadre serré d’un seul symbole." };
        const shown = visibleSheet(current, signal);
        if (!shown || shown.itemId !== args.data.poste || shown.answerId !== args.data.reponse || shown.page !== args.data.page) return missing;
        const { cadre, equipement } = args.data.exemple;
        const framed = shown.frame({ answerId: shown.answerId, page: shown.page, box: cadre, ...(equipement && { isEquipment: true as const }) });
        if (framed !== true) return framed;
        return { poste: shown.itemId, reponse: shown.answerId, page: shown.page, exemple: { cadre, equipement: equipement === true },
          etat: "exemple_a_verifier", message: NEXT_STEP };
      },
    },
    {
      name: "lire_bilan_comptage",
      browserOnly: true,
      description: "Lit les détections, repères à vérifier, retenus et retirés par page du plan ouvert, et la quantité vérifiée de la recherche. Null signifie inconnu. Pour poursuivre, passer suivant dans debut avec reponse et revision. Ne valide rien.",
      inputSchema: z.toJSONSchema(reviewInput),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        const args = reviewInput.safeParse(input ?? {});
        if (!args.success) return { erreur: "Indiquez une position de départ entière et positive ou nulle." };
        const shown = visibleSheet(current, signal);
        if (!shown) return missing;
        if (!shown.review) return { erreur: "Le comptage est en attente de relecture. Terminez les corrections ou attendez le chargement." };
        if ((args.data.debut && (!args.data.reponse || args.data.revision === undefined)) ||
          (args.data.reponse && args.data.reponse !== shown.answerId) ||
          (args.data.revision !== undefined && args.data.revision !== shown.review.summary.revision)) return missing;
        const review = countReview(shown.review, shown.answerId, args.data.debut ?? 0);
        if ("erreur" in review) return review;
        return { poste: shown.itemId, reponse: shown.answerId, page: shown.page, plan: shown.planName?.slice(0, 120) ?? null, ...review };
      },
    },
  ], countOutputs));

  useWebMcpTools(available && webMcpAllowed, tools);
  useEffect(() => {
    if (!available || webMcpAllowed) return;
    return registerDesktopReadTools(tools);
  }, [available, webMcpAllowed, tools]);
}
