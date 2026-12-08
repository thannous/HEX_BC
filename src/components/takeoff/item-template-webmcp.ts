"use client";

import { z } from "zod";

import { listItemTemplatesForAgentAction, readItemTemplateForAgentAction } from "@/app/dashboard/takeoff/gabarits/actions";
import {
  itemTemplateListTool, itemTemplatePrepareTool, itemTemplatePreviewSummary, itemTemplatePreviewTool, itemTemplateReadTool,
  type ItemTemplateAgentLine, type ItemTemplatePreviewTarget,
} from "@/lib/assistant/item-template-contract";
import { EARLIER_ANALYSIS_PARAM } from "@/lib/takeoff/earlier-analysis";
import type { WebMcpTool } from "@/lib/webmcp/model-context";

import { ITEM_TEMPLATE_PREVIEW_CANCELLED, type TakeoffToolTemplatePreview, type TakeoffToolViewStore } from "./takeoff-tool-view";

const VIEW_TIMEOUT = 15_000;
export const ITEM_TEMPLATE_OUTSIDE = "Ouvrez le métré de cette affaire pour appliquer un gabarit.";
export const ITEM_TEMPLATE_LIST_LATE = "La liste des postes ne s’est pas affichée à temps : aucun aperçu de gabarit n’a été ouvert.";

type Navigation = { push(href: string, options: { scroll: boolean }): void };

/**
 * The preview of a template's application on the affaire's takeoff page (TI-741), for the written assistant, the voice
 * and WebMCP alike: « Postes à mesurer » shown whole (the compact line of an affaire with an estimate opens its list),
 * then its dialog opens on the preview, as the member's « Voir l’aperçu » would. Nothing is applied: the member confirms
 * in the dialog.
 */
export function createItemTemplatePreviewController(projectId: string, router: Navigation, store: TakeoffToolViewStore) {
  const pathname = `/dashboard/affaires/${projectId}/takeoff`;
  const onCurrentPage = (url: URL) => url.pathname === pathname && !url.searchParams.has(EARLIER_ANALYSIS_PARAM);
  async function open(target: ItemTemplatePreviewTarget, signal: AbortSignal): Promise<TakeoffToolTemplatePreview> {
    const from = new URL(window.location.href);
    if (signal.aborted) return { refusal: ITEM_TEMPLATE_PREVIEW_CANCELLED, silent: true };
    if (!onCurrentPage(from)) return { refusal: ITEM_TEMPLATE_OUTSIDE, silent: true };
    if (!store.read().templates && from.searchParams.get("postes") !== "liste") {
      const params = new URLSearchParams(from.searchParams);
      params.set("postes", "liste");
      router.push(`${pathname}?${params}#postes-a-mesurer`, { scroll: false });
    }
    const view = await store.wait(() => store.read().templates, AbortSignal.any([signal, AbortSignal.timeout(VIEW_TIMEOUT)]));
    if (signal.aborted) return { refusal: ITEM_TEMPLATE_PREVIEW_CANCELLED, silent: true };
    if (!onCurrentPage(new URL(window.location.href))) return { refusal: ITEM_TEMPLATE_OUTSIDE, silent: true };
    if (!view) return { refusal: ITEM_TEMPLATE_LIST_LATE, silent: true };
    return view.open({ target, signal, isCurrent: () => onCurrentPage(new URL(window.location.href)) && store.read().templates === view });
  }
  return { projectId, pathname, open };
}
export type ItemTemplatePreviewController = ReturnType<typeof createItemTemplatePreviewController>;

const READ = { readOnlyHint: true, untrustedContentHint: true } as const;

/**
 * lister_gabarits and lire_gabarit for the browser's agent: the same answers as the written assistant's, read on the
 * server with the member's own client and the identity of the page's original member and company.
 */
export function itemTemplateReadWebMcpTools(tenantId: string, userId: string): WebMcpTool[] {
  return [
    {
      name: itemTemplateListTool.name,
      description: itemTemplateListTool.description,
      inputSchema: z.toJSONSchema(itemTemplateListTool.input),
      annotations: READ,
      async execute(input) {
        if (!itemTemplateListTool.input.safeParse(input).success) return { erreur: "Cet outil ne prend aucun paramètre." };
        const result = await listItemTemplatesForAgentAction(tenantId, userId);
        return result.ok ? result.data : { erreur: result.error.message };
      },
    },
    {
      name: itemTemplateReadTool.name,
      description: itemTemplateReadTool.description,
      inputSchema: z.toJSONSchema(itemTemplateReadTool.input),
      annotations: READ,
      async execute(input) {
        const parsed = itemTemplateReadTool.input.safeParse(input);
        if (!parsed.success) return { erreur: "Indiquez un gabarit rendu par lister_gabarits et, au besoin, un offset entier." };
        const result = await readItemTemplateForAgentAction(tenantId, userId, parsed.data);
        return result.ok ? result.data : { erreur: result.error.message };
      },
    },
  ];
}

/** ouvrir_apercu_gabarit for the browser's agent, on the affaire's takeoff page. */
export function itemTemplatePreviewWebMcpTool(controller: ItemTemplatePreviewController): WebMcpTool {
  return {
    name: itemTemplatePreviewTool.name,
    description: itemTemplatePreviewTool.description,
    inputSchema: z.toJSONSchema(itemTemplatePreviewTool.input),
    annotations: { untrustedContentHint: true },
    async execute(input, { signal }) {
      const parsed = itemTemplatePreviewTool.input.safeParse(input);
      if (!parsed.success) return { erreur: "Indiquez un gabarit rendu par lister_gabarits." };
      const shown = await controller.open(parsed.data, signal);
      if ("refusal" in shown) return { erreur: shown.refusal };
      return {
        ...itemTemplatePreviewSummary(shown.preview),
        message: "L’aperçu est ouvert à l’écran. Rien n’est appliqué : l’utilisateur vérifie l’aperçu et confirme lui-même.",
      };
    },
  };
}

/** preparer_postes_gabarit for the browser's agent, on the editor of one of the member's own templates. */
export function itemTemplatePrepareWebMcpTool(prepare: (postes: ItemTemplateAgentLine[]) => string | null): WebMcpTool {
  return {
    name: itemTemplatePrepareTool.name,
    description: itemTemplatePrepareTool.description,
    inputSchema: z.toJSONSchema(itemTemplatePrepareTool.input),
    annotations: { untrustedContentHint: true },
    async execute(input) {
      const parsed = itemTemplatePrepareTool.input.safeParse(input);
      if (!parsed.success) {
        return { erreur: "Indiquez de 1 à 20 postes, chacun avec sa désignation et seulement l’unité, la base, les discriminants, les synonymes, la référence et la famille." };
      }
      const refusal = prepare(parsed.data.postes);
      if (refusal) return { erreur: refusal };
      return { message: "Les postes sont ajoutés dans l’éditeur. Rien n’est enregistré : l’utilisateur les vérifie puis enregistre lui-même son gabarit." };
    },
  };
}
