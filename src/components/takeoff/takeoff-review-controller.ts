"use client";

import { z } from "zod";

import {
  TAKEOFF_DPGF_PROPOSAL_WEBMCP_DESCRIPTION, TAKEOFF_REVIEW_GESTURE_LABELS, TAKEOFF_REVIEW_PREPARE_WEBMCP_DESCRIPTION, takeoffDpgfProposalTool,
  takeoffReviewNextTool, takeoffReviewPrepareAction, takeoffReviewPrepareTool, type TakeoffReviewAction,
} from "@/lib/assistant/takeoff-review-contract";
import { modalDialogOpen } from "@/lib/modal-dialog";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { EARLIER_ANALYSIS_PARAM } from "@/lib/takeoff/earlier-analysis";
import { itemDpgfProposal } from "@/lib/takeoff/item-dpgf-proposal";
import { ITEM_TABLE_PARAM_PREFIX, itemTableLineDetailHref, itemTableReturnHref } from "@/lib/takeoff/item-detail-address";
import { fetchItemTable } from "@/lib/takeoff/item-table-client";
import { itemTableAddressParams, readItemTableAddress, withItemTableParams } from "@/lib/takeoff/item-table-query";
import type { WebMcpTool } from "@/lib/webmcp/model-context";

import { currentPlanRef, runPlanCommand } from "./takeoff-plan-command";
import { TAKEOFF_TOOL_TABLE_FAILURE, type TakeoffToolPrefill, type TakeoffToolViewStore, type TakeoffToolViews } from "./takeoff-tool-view";

const VIEW_TIMEOUT = 15_000;
export const TAKEOFF_REVIEW_NO_GAP = "Aucune quantité à retenir en écart à la DPGF à vérifier dans cette vue.";
const NO_DETAIL = "Ouvrez la fiche d’un poste de la revue des écarts.";
const LAST = "Aucun autre poste à vérifier dans cette liste.";
const OUTSIDE = "Ouvrez le métré de cette affaire pour lancer la revue des écarts.";
export const TAKEOFF_REVIEW_ITEM_CHANGED = "Le poste affiché a changé depuis la demande : rien n’a été ouvert.";
export const TAKEOFF_REVIEW_CONFIRMING = "Une confirmation est ouverte sur la fiche : confirmez-la ou fermez-la d’abord.";
// The server's own answers (page-tools.ts, takeoff-review-server.ts), for the same tool in the browser.
const NO_DPGF_PROPOSAL = "Aucune quantité DPGF disponible à proposer sur ce poste sans mesure ni saisie.";
const DPGF_NOT_OFFERED = "La saisie de ce poste n’est pas encore proposée par la fiche. La DPGF reste une proposition à vérifier.";

type Navigation = { push(href: string, options: { scroll: boolean }): void; replace(href: string, options: { scroll: boolean }): void };
type ShownDetail = Extract<TakeoffToolViews["detail"], { line: unknown }>;
/** A confirmation asked: by the card or the assistant (the workflow's prefill), or by WebMCP (its own marks, `fromAgent`). */
type PrepareRequest = Omit<Extract<TakeoffReviewAction, { type: "prepare" }>, "prefill"> & { prefill: TakeoffToolPrefill };

const queryOf = (url: URL) => url.searchParams.toString();
const normalizeSection = (value: string) => value.trim().normalize("NFD").replace(/\p{M}/gu, "")
  .toLocaleLowerCase("fr").replaceAll("œ", "oe").replaceAll("æ", "ae");

/**
 * The guided review of the gaps on the affaire's takeoff page (TI-745): the page filters the items whose gap to the DPGF
 * is to verify and opens the first one's detail; then the detail's own « Suivant » and confirmations, through what the
 * detail published (`actions`). It writes nothing: every decision is confirmed by the member in the detail's dialog.
 * The run of a review is published (`review`) for the assistant's card; the card reads everything else from the views.
 */
export function createTakeoffReviewController(projectId: string, router: Navigation, store: TakeoffToolViewStore) {
  const pathname = `/dashboard/affaires/${projectId}/takeoff`;
  const current = () => new URL(window.location.href);
  const onPage = (url: URL) => url.pathname === pathname && !url.searchParams.has(EARLIER_ANALYSIS_PARAM);
  const shows = (query: string) => {
    const url = current();
    return onPage(url) && queryOf(url) === query;
  };

  /** The detail shown now on this page, or why there is none. */
  function shownDetail(): ShownDetail | string {
    const detail = store.read().detail;
    if (!detail || !shows(detail.query)) return NO_DETAIL;
    if ("error" in detail) return detail.error;
    return detail;
  }

  async function sectionsFor(section: string | null, from: URL): Promise<string[] | undefined | string> {
    // Without a lot named, the lot the table is filtered on now, else the whole affaire.
    if (section === null) return readItemTableAddress(from.searchParams, ITEM_TABLE_PARAM_PREFIX).filter.sections;
    const overview = await fetchItemTable(projectId, readItemTableAddress(new URLSearchParams()), false);
    const titles = (overview.facets.sections ?? []).map(({ value }) => value);
    const matching = titles.filter((title) => normalizeSection(title) === normalizeSection(section));
    const found = matching.find((title) => title === section) ?? (matching.length === 1 ? matching[0] : null);
    if (found === null) return matching.length > 1 ? `Plusieurs sections correspondent à « ${section} ».` : `Section inconnue : « ${section} ».`;
    return [found];
  }

  /** Filters the gaps to verify (a lot, or the whole affaire) and opens the first item's detail. Resolves with a refusal, or null. */
  async function start(section: string | null = null,
    target?: { id: string; gap: boolean; signal: AbortSignal }): Promise<string | null> {
    const id = crypto.randomUUID();
    if (target?.signal.aborted) return TAKEOFF_REVIEW_ITEM_CHANGED;
    const wait = <T>(read: () => T | undefined) => {
      const timeout = AbortSignal.timeout(VIEW_TIMEOUT);
      return store.wait(read, target ? AbortSignal.any([target.signal, timeout]) : timeout);
    };
    const own = () => store.read().review?.id === id && !target?.signal.aborted;
    const settle = (message: string | null) => {
      if (own()) store.publish("review", { id, opening: false, message, notice: null });
      return message;
    };
    const release = store.publish("review", { id, opening: true, message: null, notice: null });
    const from = current();
    if (!onPage(from)) return settle(OUTSIDE);
    try {
      const sections = target ? (section ? [section] : undefined) : await sectionsFor(section, from);
      if (typeof sections === "string") return settle(sections);
      if (!own()) return null;
      if (current().href !== from.href || modalDialogOpen()) return settle(TAKEOFF_REVIEW_ITEM_CHANGED);
      const tableQuery = queryOf(new URL(itemTableReturnHref(projectId, from.searchParams, null), from.origin));
      const query = withItemTableParams(tableQuery, itemTableAddressParams({
        scope: { kind: "affaire" }, filter: { gap: target && !target.gap ? undefined : "review", sections },
        offset: 0, focusItemId: target?.id ?? null,
      }, ITEM_TABLE_PARAM_PREFIX)).toString();
      router.replace(`${pathname}?${query}`, { scroll: false });
      const table = await wait(() => {
        const view = store.read().table;
        return view?.query === query && shows(query) ? view : undefined;
      });
      if (!own()) return null;
      if (!table) return settle("Le tableau des écarts ne s’est pas affiché à temps.");
      // The page refuses the gaps of more than 1 000 items: its own message asks for a section.
      if ("error" in table) return settle(isTakeoffApiError(table.error) ? table.error.message : TAKEOFF_TOOL_TABLE_FAILURE);
      if (modalDialogOpen() || !shows(query)) return settle(TAKEOFF_REVIEW_ITEM_CHANGED);
      const first = table.page.lines.find(row => "line" in row && (!target || row.line.itemId === target.id));
      if (!first || !("line" in first)) return settle(target ? TAKEOFF_REVIEW_ITEM_CHANGED : TAKEOFF_REVIEW_NO_GAP);
      const href = itemTableLineDetailHref(projectId, first.line, query);
      const detailQuery = queryOf(new URL(href, from.origin));
      router.push(href, { scroll: false });
      const opened = await wait(() => {
        const view = store.read().detail;
        return view?.query === detailQuery && shows(detailQuery) ? view : undefined;
      });
      return settle(opened ? null : "La fiche du premier poste ne s’est pas affichée à temps.");
    } catch (error) {
      return settle(isTakeoffApiError(error) ? error.message : TAKEOFF_TOOL_TABLE_FAILURE);
    } finally {
      // publish() returns a disposer scoped to this exact view, never a later review.
      if (target?.signal.aborted) release();
    }
  }

  /** The detail's « Suivant ». Returns a refusal, or null once asked. */
  function next(): string | null {
    const detail = shownDetail();
    if (typeof detail === "string") return detail;
    if (detail.confirming || modalDialogOpen()) return TAKEOFF_REVIEW_CONFIRMING;
    // An item shown outside the filter has no place in the list: its « Suivant » leads into the list.
    if (detail.queue && detail.queue.index + 1 >= detail.queue.total) return LAST;
    detail.actions.move(1);
    return null;
  }

  /** Opens the detail's confirmation of a gesture, filled. Returns a refusal, or null once the dialog is open. */
  function prepare(action: PrepareRequest): string | null {
    const detail = shownDetail();
    if (typeof detail === "string") return detail;
    // Asked on one item: never opened on another one shown meanwhile (a move, the card's « Poste suivant »).
    if (detail.line.itemId !== action.itemId) return TAKEOFF_REVIEW_ITEM_CHANGED;
    // A confirmation open (the detail's, or any other window of the page) or a decision being saved: nothing replaces it.
    if (detail.confirming || modalDialogOpen()) return TAKEOFF_REVIEW_CONFIRMING;
    if (!detail.canDecide) return "Un opérateur du métré de l’affaire peut décider de ce poste.";
    const label = gestureLabel(detail, action.gesture);
    if (!detail.offered.includes(action.gesture) || !detail.actions.prepare(action.gesture, action.prefill)) {
      return `« ${label} » ne s’applique pas à ce poste.`;
    }
    return null;
  }

  /** An action asked by the card, the written assistant or the voice; the refusal of a move or a confirmation is published. */
  async function run(action: TakeoffReviewAction): Promise<string | null> {
    if (action.type === "start") return start(action.section);
    // The sheet publishes its own notice. A gesture on it never opens or changes the review of gaps.
    if (action.type === "plan") return onPage(current()) ? await runPlanCommand(store, action) : OUTSIDE;
    const refusal = action.type === "next" ? next() : prepare(action);
    const review = store.read().review;
    store.publish("review", { id: review?.id ?? crypto.randomUUID(), opening: review?.opening ?? false, message: review?.message ?? null,
      notice: refusal });
    return refusal;
  }

  /** The gaps still to verify as the page shows them: under the gap filter, its list less what left it; else unknown. */
  function gapCount(): number | null {
    const detail = shownDetail();
    if (typeof detail !== "string") return detail.queue?.gaps ? detail.queue.total - detail.queue.settled : null;
    const table = store.read().table;
    if (!table || "error" in table || !shows(table.query)) return null;
    return readItemTableAddress(new URLSearchParams(table.query), ITEM_TABLE_PARAM_PREFIX).filter.gap === "review" ? table.page.total : null;
  }

  const planRef = () => onPage(current()) ? currentPlanRef(store) : null;
  return { projectId, pathname, store, start, next, prepare, run, shownDetail, gapCount, planRef };
}
export type TakeoffReviewController = ReturnType<typeof createTakeoffReviewController>;

function gestureLabel(detail: ShownDetail, gesture: PrepareRequest["gesture"]) {
  return gesture === "accept_measured" && detail.retention ? "Retenir cette mesure" : TAKEOFF_REVIEW_GESTURE_LABELS[gesture];
}

/** No evidence text or member details in the tool. A retained quantity still requires the member's own acknowledgements. */
export function offeredDecisions(detail: ShownDetail) {
  if (!detail.canDecide || !detail.decision.shown || detail.confirming) return {};
  const { retention } = detail;
  return { gestes: detail.offered.map(gesture => gestureLabel(detail, gesture)),
    ...(retention && { retention: { quantite: retention.quantity, unite: retention.unit,
      revision: retention.revision, controles_manuels: retention.checks, justification_requise: retention.justification } }) };
}

/** The item a tool's answer names: its label and quantities as the detail shows them, and its place in the list. */
function itemFacts(detail: ShownDetail) {
  const { line, queue } = detail;
  return {
    libelle: Array.from(line.label).slice(0, 60).join(""),
    ...offeredDecisions(detail),
    ...(queue ? { position: queue.index + 1, total: queue.total } : {}),
  };
}

/**
 * The review's WebMCP tools, beside `filtrer_ecarts_metre` and `ouvrir_preuve_ecart`: they act on the detail shown, the
 * same way as its « Suivant » and its keys, and write nothing.
 */
export function takeoffReviewWebMcpTools(controller: TakeoffReviewController): WebMcpTool[] {
  const annotations = { untrustedContentHint: true } as const;
  return [
    {
      name: takeoffReviewNextTool.name,
      description: takeoffReviewNextTool.description,
      inputSchema: z.toJSONSchema(takeoffReviewNextTool.input),
      annotations,
      async execute(input, { signal }) {
        if (!takeoffReviewNextTool.input.safeParse(input).success) return { erreur: "Cet outil ne prend aucun paramètre." };
        const before = controller.shownDetail();
        const refusal = controller.next();
        if (refusal) return { erreur: refusal };
        const from = typeof before === "string" ? null : before.line.itemId;
        const moved = await controller.store.wait(() => {
          const shown = controller.shownDetail();
          return typeof shown !== "string" && shown.line.itemId !== from ? shown : undefined;
        }, AbortSignal.any([signal, AbortSignal.timeout(VIEW_TIMEOUT)]));
        if (signal.aborted) return { erreur: "La consultation a été interrompue." };
        return moved ? itemFacts(moved) : { erreur: "Le poste suivant ne s’est pas affiché à temps." };
      },
    },
    {
      name: takeoffReviewPrepareTool.name,
      description: TAKEOFF_REVIEW_PREPARE_WEBMCP_DESCRIPTION,
      inputSchema: z.toJSONSchema(takeoffReviewPrepareTool.input),
      annotations,
      async execute(input) {
        const parsed = takeoffReviewPrepareTool.input.safeParse(input);
        if (!parsed.success) return { erreur: "Indiquez un geste de la liste, et seulement le motif ou la quantité qui lui correspond." };
        // No question to compare: the item shown when the tool is called.
        const shown = controller.shownDetail();
        if (typeof shown === "string") return { erreur: shown };
        const action = takeoffReviewPrepareAction(parsed.data, shown.line.itemId);
        const { quantity } = action.prefill;
        // A quantity no member said, marked as the agent's: the item's DPGF proposal when it is that one (its source then
        // checked to the end), else the agent's number, which the dialog announces as such.
        const proposal = quantity === undefined ? null : itemDpgfProposal(shown.line);
        const dpgf = proposal?.quantity === quantity ? proposal : null;
        const request: PrepareRequest = quantity === undefined ? action
          : { ...action, prefill: { ...(dpgf ? { dpgf } : { quantity }), fromAgent: true } };
        const refusal = controller.prepare(request);
        if (refusal) return { erreur: refusal };
        const opened = `La confirmation « ${gestureLabel(shown, action.gesture)} » est ouverte à l’écran`;
        if (shown.retention && action.gesture === "accept_measured") {
          return { ...offeredDecisions(shown), enregistre: false, message: opened + ". Vérifiez le plan et les contrôles demandés avant de confirmer." };
        }
        return { message: dpgf ? `${opened} avec la source DPGF, car cette quantité est celle de la DPGF : le métreur vérifie et confirme lui-même.`
          : `${opened} : le métreur vérifie et confirme lui-même.` };
      },
    },
    {
      name: takeoffDpgfProposalTool.name,
      description: TAKEOFF_DPGF_PROPOSAL_WEBMCP_DESCRIPTION,
      inputSchema: z.toJSONSchema(takeoffDpgfProposalTool.input),
      annotations,
      async execute(input) {
        if (!takeoffDpgfProposalTool.input.safeParse(input).success) return { erreur: "Cet outil ne prend aucun paramètre." };
        // As the server's tool, on the item shown when the tool is called.
        const shown = controller.shownDetail();
        if (typeof shown === "string") return { erreur: shown };
        if (!shown.canDecide) return { erreur: "Un opérateur du métré de l’affaire peut préparer cette saisie." };
        const proposal = itemDpgfProposal(shown.line);
        if (!proposal) return { erreur: NO_DPGF_PROPOSAL };
        const facts = { source: "DPGF", quantite: proposal.quantity, unite: proposal.unit, reference: proposal.reference };
        if (!shown.offered.includes("enter_quantity")) return { ...facts, message: DPGF_NOT_OFFERED };
        // Marked as the agent's: should the member change the unit, the dialog still says whose number it is.
        const refusal = controller.prepare({ type: "prepare", gesture: "enter_quantity", itemId: shown.line.itemId,
          prefill: { dpgf: proposal, fromAgent: true } });
        // The facts stay given, as the server's tool gives them: the page only refused to open its confirmation.
        if (refusal) return { ...facts, erreur: refusal };
        return { ...facts, message: "La confirmation « Saisir une quantité » est ouverte à l’écran avec la source DPGF : le métreur vérifie et confirme lui-même." };
      },
    },
  ];
}
