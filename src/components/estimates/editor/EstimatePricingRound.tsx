"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { z } from "zod";

import { readPricingReceipt } from "./pricing-receipt";
import { useDashboardAssistant } from "@/components/assistant/dock-context";
import {
  PRICING_ROUND_PREPARE_WEBMCP_DESCRIPTION, pricingRoundChange, pricingRoundNextTool, pricingRoundOffersTool, pricingRoundPrepareTool, saidOffers,
} from "@/lib/assistant/pricing-round-contract";
import { simulateEstimateBatch, type EstimateBatchOperation } from "@/lib/estimates/batch-operations-client";
import { estimateLineUnit } from "@/lib/estimates/supplier-offer-units";
import type { EstimateTenantRole } from "@/lib/estimates/write-role";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

import { compareOffersForLine } from "../supplier-comparison-amounts";
import { editorHasPendingChanges, editorIsWritable } from "./editor-write-state";
import { createPricingRoundController, PRICING_ROUND_SUPERSEDED, type PricingRoundController, type PricingRoundEditor } from "./pricing-round-controller";
import type { ReadyEstimateEditor } from "./quote-line-detail";
import { quoteSupplierComparison } from "./quote-supplier-comparison";
import type { RetainOfferRef } from "./selected-grid-offer";
import { fetchSupplierComparisons } from "./supplier-comparison-client";

type Props = {
  meta: ReadyEstimateEditor;
  versionId: string;
  role?: EstimateTenantRole | null;
  retainOffer: RetainOfferRef;
  /** Shows and selects a line; `focus: false` leaves the keyboard where the member types. */
  showLine(lineId: string, options?: { focus?: boolean }): boolean;
  /** The chip's « Lignes à chiffrer » (filter, first line shown), once the grid is mounted. */
  showLinesToPrice?(options: { focus: boolean }): void;
  /** The browser's agent may call the round's tools (WebMCP). */
  webMcpEnabled: boolean;
};

/**
 * The editor's pricing round (TI-746): one controller per estimate, declared to the chatbox (its card, the written and
 * spoken tools) and, when WebMCP is on, to the browser's agent with the same contract. Nothing here writes: only the
 * member's « Appliquer » on the card does, through the controller.
 */
export function EstimatePricingRound(props: Props) {
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; }, [props]);
  const { versionId } = props;
  const controller = useMemo(() => createPricingRoundController(pricingRoundEditor(versionId, () => latest.current)), [versionId]);
  const dock = useDashboardAssistant();
  const register = dock?.registerPricingRound;
  const show = dock?.showPricingProposal;
  useEffect(() => {
    if (register) return register({ pathname: window.location.pathname, controller });
  }, [register, controller]);
  // The preparation is declared only while this member may write the draft, and declared again when that changes.
  const writable = editorIsWritable(props.meta, props.role);
  const tools = useMemo(() => pricingRoundWebMcpTools(controller, () => latest.current, writable, show), [controller, writable, show]);
  useWebMcpTools(props.webMcpEnabled, tools);
  return null;
}

/** The editor as the round reads it, from the page's latest props: never a copy taken once. */
function pricingRoundEditor(versionId: string, read: () => Props): PricingRoundEditor {
  const meta = () => read().meta;
  return {
    versionId,
    read: () => {
      const current = meta();
      return {
        items: current.editorTableProps.items, flags: current.editorTableProps.qualityFlagsByItemId,
        isV3: Boolean(current.v3Grid), currency: current.summaryBarProps.currency,
        writable: editorIsWritable(current, read().role), token: current.getVersionToken(),
        pending: editorHasPendingChanges(current) || current.toolbarProps.autoSaveStatus === "error",
      };
    },
    previewItemPatch: (lineId, patch) => meta().linePatch.previewItemPatch(lineId, patch),
    patchItem: (lineId, patch) => void meta().linePatch.patchItem(lineId, patch, { persist: true }),
    retainOffer: (lineId, patch) => {
      const retain = read().retainOffer.current;
      if (!retain) return false;
      retain(lineId, patch);
      return true;
    },
    showLine: (lineId, options) => read().showLine(lineId, options),
    showLinesToPrice: (options) => read().showLinesToPrice?.(options),
    lineUnit: (item) => estimateLineUnit(item, meta().v3Grid ? 3 : 1),
    openPreselection: () => meta().editorTableProps.onOpenSupplierPreselectionDialog(),
    simulate: (token, lineId, data) => simulateEstimateBatch(versionId, token, [{ op: "update", id: lineId, data } as EstimateBatchOperation]),
    readOffers: (lineId, signal) => fetchSupplierComparisons(versionId, lineId, signal),
  };
}

/** The same three tools for the browser's agent: no question to compare, they act on the round's current line. */
function pricingRoundWebMcpTools(controller: PricingRoundController, read: () => Props, writable: boolean, show?: (versionId: string) => void): WebMcpTool[] {
  const annotations = { untrustedContentHint: true } as const;
  const shown = () => {
    const view = controller.store.read();
    return view?.lineId ? read().meta.editorTableProps.items.find((item) => item.id === view.lineId) ?? null : null;
  };
  const facts = () => {
    const view = controller.store.read();
    if (!view) return { erreur: "La tournée de chiffrage n’est pas lancée." };
    return {
      etape: view.step === "preselection" ? "présélection fournisseurs" : view.step === "done" ? "terminée" : "ligne",
      ligne: view.lineId, libelle: view.title?.slice(0, 80) ?? null, position: view.position, total: view.total,
      lecture_seule: view.readOnly, ...(view.notice ? { message: view.notice.text } : {}),
    };
  };
  const offersOf = async (signal: AbortSignal) => {
    const item = shown();
    if (!item) return { erreur: "Aucune ligne de la tournée n’est affichée : lancez la tournée." } as const;
    const { meta } = read();
    const comparison = await fetchSupplierComparisons(read().versionId, item.id, signal);
    return { item, comparison, unit: estimateLineUnit(item, meta.v3Grid ? 3 : 1), currency: meta.summaryBarProps.currency, isV3: Boolean(meta.v3Grid) };
  };
  return [
    {
      name: pricingRoundNextTool.name, description: pricingRoundNextTool.description,
      inputSchema: z.toJSONSchema(pricingRoundNextTool.input), annotations: { ...annotations, readOnlyHint: true },
      async execute(input) {
        if (!pricingRoundNextTool.input.safeParse(input).success) return { erreur: "Cet outil ne prend aucun paramètre." };
        controller.nextForAgent();
        show?.(controller.versionId);
        return facts();
      },
    },
    {
      name: pricingRoundOffersTool.name, description: pricingRoundOffersTool.description,
      inputSchema: z.toJSONSchema(pricingRoundOffersTool.input), annotations: { ...annotations, readOnlyHint: true },
      async execute(input, { signal }) {
        if (!pricingRoundOffersTool.input.safeParse(input).success) return { erreur: "Cet outil ne prend aucun paramètre." };
        try {
          const read = await offersOf(signal);
          if ("erreur" in read) return read;
          return quoteSupplierComparison(read.item, read.comparison, read.unit, read.currency, read.isV3);
        } catch {
          return { erreur: "Les offres de la ligne n’ont pas pu être lues." };
        }
      },
    },
    ...(writable ? [{
      name: pricingRoundPrepareTool.name, description: PRICING_ROUND_PREPARE_WEBMCP_DESCRIPTION,
      inputSchema: z.toJSONSchema(pricingRoundPrepareTool.input), annotations,
      async execute(input, { signal }) {
        const parsed = pricingRoundPrepareTool.input.safeParse(input);
        if (!parsed.success) return { erreur: "Indiquez un changement de la liste et seulement la valeur qui lui correspond. Aucun prix libre." };
        if (!editorIsWritable(read().meta, read().role)) return { erreur: "Ce devis n’est pas modifiable par vous : la tournée est en lecture." };
        const item = shown();
        if (!item) return { erreur: "Aucune ligne de la tournée n’est affichée : lancez la tournée." };
        let said = null;
        if (parsed.data.changement === "retenir_offre") {
          try {
            const offers = await offersOf(signal);
            if ("erreur" in offers) return offers;
            said = saidOffers(compareOffersForLine(offers.comparison.alternatives, {
              currency: offers.currency, quantity: item.quantity, unit: offers.unit, isV3: offers.isV3 }));
          } catch {
            return { erreur: "Les offres de la ligne n’ont pas pu être lues." };
          }
        }
        const change = pricingRoundChange(parsed.data, said);
        if ("refusal" in change) return { erreur: change.refusal };
        if (signal.aborted || shown()?.id !== item.id) return { erreur: "La ligne a changé. Relisez-la avant de préparer une proposition." };
        const refusal = await controller.prepare(item.id, change.change, signal);
        // Another request (a move of the round, another proposal) replaced it: nothing is on the screen.
        if (refusal === PRICING_ROUND_SUPERSEDED) return { remplacee: true, message: PRICING_ROUND_SUPERSEDED };
        if (refusal) return { erreur: refusal };
        if (!signal.aborted) show?.(controller.versionId);
        return readPricingReceipt(controller, item.id, signal, show ? 8000 : 1000);
      },
    } satisfies WebMcpTool] : []),
  ];
}
