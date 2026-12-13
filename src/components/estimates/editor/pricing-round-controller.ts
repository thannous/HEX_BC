"use client";

import { sectionPaths } from "@/lib/estimates/section-paths";
import { businessLabel, findBusinessLine } from "@/lib/assistant/business-label";
import { PRICING_ROUND_ENGINE_REFUSALS, type PricingRoundAction, type PricingRoundChange } from "@/lib/assistant/pricing-round-contract";
import type { EstimateBatchPreview } from "@/lib/estimates/batch-contracts";
import type { EstimateItem } from "@/lib/estimates/editor-read-client";
import { isPendingCreateEstimateItem } from "@/lib/estimates/editor-items";
import { isKitSection, kitComponentIds } from "@/lib/estimates/kit-presentation";
import {
  isPricingRoundLine, offerSelectionPatch, pricingRoundReasonLabel, pricingRoundStatusLabel, statusChangePatch,
  type OfferSelectionPatch, type StatusChangePatch,
} from "@/lib/estimates/pricing-round";
import { estimateLinesInOrder } from "@/lib/estimates/send-blockers";
import { effectiveKfoValue } from "@/lib/estimates/unified-kfo";
import { sameEstimateVersionToken } from "@/lib/estimates/version-token";

import type { SupplierComparisonResult } from "../hooks/useEstimateSupplierComparison";
import { compareOffersForLine, formatSupplierPrice } from "../supplier-comparison-amounts";

/**
 * The pricing round of a draft (TI-746, delivery 2), on the estimate editor's page: the lines to price in the grid's
 * order, one at a time, and on each one proposal at most, simulated by the engine (`dry_run`) before anything is written.
 * Only the member's « Appliquer » writes, through the editor's own line path (`patchItem`, or « Retenir cette offre »
 * with its suggestion tracking), so the editor's undo undoes it. A proposal carries the line, the version token and the
 * write it simulated: any change since, or an offer that changed, refuses it. « Appliquer » simulates that write again
 * on the server, so another tab's save or a lost lock refuses it too.
 */

type Patch = OfferSelectionPatch | StatusChangePatch | { k_fo: number };
type Flags = Readonly<Record<string, readonly string[] | undefined>>;

/** What the round reads of the editor, and the editor's own gestures it calls back. */
export type PricingRoundEditor = {
  versionId: string;
  read(): {
    items: readonly EstimateItem[]; flags: Flags; isV3: boolean; currency: string;
    /** The member may change this draft: a writer, a draft, an affaire still open, no save blocked. */
    writable: boolean;
    /** A change not saved yet, or a save under way: a proposal waits for it. */
    pending: boolean;
    token: string | null;
  };
  /** What `patchItem` would make of the line, and the write the save sends for it. */
  previewItemPatch(lineId: string, patch: Patch): { data: unknown } | null;
  patchItem(lineId: string, patch: Patch): void;
  /** « Retenir cette offre » with its suggestion tracking; false while the grid that tracks it is not mounted. */
  retainOffer(lineId: string, patch: OfferSelectionPatch): boolean;
  /**
   * Shows and selects a line in the grid. `focus`: only the member's own click takes the keyboard; a move asked by an
   * answer (written, voice, WebMCP) leaves it where the member types.
   */
  showLine(lineId: string, options: { focus: boolean }): boolean;
  /** The chip's path: the grid filtered on « Lignes à chiffrer », and its first line shown. */
  showLinesToPrice?(options: { focus: boolean }): void;
  lineUnit(item: EstimateItem): string | null;
  /** The editor's « Présélection fournisseurs », when this member and draft have it. */
  openPreselection?(): void;
  simulate(token: string, lineId: string, data: unknown): Promise<EstimateBatchPreview>;
  readOffers(lineId: string, signal: AbortSignal): Promise<SupplierComparisonResult>;
};

type RequestedChange = PricingRoundChange | { type: "cheapest" };

type Amounts = { cost: number | null; line: number | null; total: number };
export type PricingRoundProposal = {
  id: string; lineId: string; title: string; token: string;
  /** The line's write before the change, and the write simulated: compared again before « Appliquer ». */
  lineState: string; data: string; patch: Patch;
  change: string;
  offer: { supplier: string; reference: string | null; date: string | null; stale: boolean; price: string; fingerprint: string; cheapest?: boolean; unit?: string | null; transport?: string | null } | null;
  basis: "computed" | "stored";
  /** Engine 3: the line's total is net of the allocated discount and commercial rounding (the grid shows it gross). */
  netLineTotal: boolean;
  currency: string;
  before: Amounts; after: Amounts;
};
export type PricingRoundView = {
  runId: string;
  step: "preselection" | "line" | "done";
  lineId: string | null; title: string | null;
  position: number; total: number;
  proposal: PricingRoundProposal | null;
  busy: "simulating" | "applying" | null;
  notice: { tone: "info" | "refusal" | "applied"; text: string } | null;
  readOnly: boolean;
};

export const PRICING_ROUND_REFUSALS = {
  readOnly: "Ce devis n’est pas modifiable par vous : la tournée est en lecture, rien n’a été préparé.",
  pending: "Attendez l’enregistrement des modifications du devis (Ctrl+S l’enregistre tout de suite) : rien n’a été préparé.",
  applying: "Une proposition est en cours d’application : attendez son résultat.",
  otherLine: "La ligne sélectionnée n’est pas dans la tournée de chiffrage : rien n’a été préparé.",
  changed: "Le devis a changé depuis la simulation : rien n’a été appliqué. Préparez une nouvelle proposition.",
  offerChanged: "L’offre a changé ou n’est plus proposable depuis la simulation : rien n’a été appliqué.",
  stale: "Cette proposition n’est plus celle affichée : rien n’a été appliqué.",
  notWritten: "L’enregistrement de cette ligne ne porterait pas ce changement : rien n’a été préparé.",
  lineLeft: "La tournée a quitté cette ligne depuis la question : rien n’a été préparé. Redemandez sur la ligne affichée.",
  sameKFo: "La ligne a déjà ce K FO : rien n’a été préparé.",
  offerRead: "Les offres de la ligne n’ont pas pu être relues : rien n’a été préparé.",
  offerMissing: "Cette offre n’est plus une offre de la ligne : rien n’a été préparé.",
  simulation: "Le moteur du devis n’a pas pu simuler ce changement : rien n’a été préparé.",
  writer: "Le comparateur de la grille n’est pas prêt : rien n’a été appliqué.",
} as const;
/** What a preparation another request replaced resolves with: nothing is shown, and no refusal either. */
export const PRICING_ROUND_SUPERSEDED = "Une autre demande a remplacé cette proposition : rien n’est affiché.";

function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => value,
    publish(next: T) {
      value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const formatRoundAmount = (cents: number | null, currency: string) =>
  cents === null ? "—" : formatSupplierPrice(cents, currency);

export function createPricingRoundController(editor: PricingRoundEditor) {
  const store = createStore<PricingRoundView | null>(null);
  let queue: string[] = [];
  let ticket = 0;
  /** The lines the round left since the member's last question: a request on one of them came before the move. */
  const left = new Set<string>();

  const view = () => store.read();
  const update = (patch: Partial<PricingRoundView>) => {
    const current = view();
    if (current) store.publish({ ...current, ...patch });
  };
  const itemOf = (lineId: string) => editor.read().items.find((item) => item.id === lineId);

  /** The lines to price in the grid's order: neither a kit's components, nor a line not created yet. */
  function roundLines() {
    const { items, flags } = editor.read();
    const hidden = kitComponentIds(items as EstimateItem[]);
    const byId = new Map(items.map((item) => [item.id, item]));
    return estimateLinesInOrder(items.filter((item) => !isKitSection(item))).flatMap(({ id }) => {
      const item = byId.get(id);
      return item && !hidden.has(id) && !isPendingCreateEstimateItem(item) && isPricingRoundLine(item, flags[id]) ? [id] : [];
    });
  }

  function place(lineId: string | null, focus: boolean, notice: PricingRoundView["notice"] = null) {
    const item = lineId ? itemOf(lineId) : undefined;
    if (lineId) editor.showLine(lineId, { focus });
    ticket++;
    update({
      step: lineId ? "line" : "done", lineId, title: item?.title ?? null, proposal: null, busy: null,
      position: lineId ? queue.indexOf(lineId) + 1 : queue.length, total: queue.length,
      notice: notice ?? (lineId ? null : { tone: "info", text: "Plus aucune ligne à chiffrer dans cette tournée." }),
    });
  }

  function start(at: string | undefined, focus: boolean) {
    // A proposal being applied finishes first: a new round would hide its card while it still writes.
    if (view()?.busy === "applying") return void update({ notice: { tone: "refusal", text: PRICING_ROUND_REFUSALS.applying } });
    // A preparation still running belongs to the round this one replaces: it shows nothing.
    ticket++;
    queue = roundLines();
    left.clear();
    // Decision 1: the round filters the grid on « Lignes à chiffrer », by the chip's own path.
    editor.showLinesToPrice?.({ focus });
    const { writable } = editor.read();
    const canPreselect = Boolean(editor.openPreselection) && writable;
    store.publish({
      runId: crypto.randomUUID(), step: "line", lineId: null, title: null, position: 0, total: queue.length,
      proposal: null, busy: null, notice: null, readOnly: !writable,
    });
    // Owner's decision 3: the existing supplier preselection first, then the lines it left. A proposal asked on a line
    // of the round starts there.
    if (at !== undefined && queue.includes(at)) place(at, focus);
    else if (canPreselect && queue.length > 0) update({ step: "preselection" });
    else place(queue[0] ?? null, focus);
  }

  /** Moves to the next line still to price after the current one (a line priced since leaves the round). */
  function next(focus: boolean) {
    const current = view();
    if (!current || current.step === "done") return start(undefined, focus);
    if (current.busy === "applying") return update({ notice: { tone: "refusal", text: PRICING_ROUND_REFUSALS.applying } });
    const { flags } = editor.read();
    const from = current.step === "preselection" || !current.lineId ? 0 : queue.indexOf(current.lineId) + 1;
    const nextId = queue.slice(from).find((id) => {
      const item = itemOf(id);
      return item && isPricingRoundLine(item, flags[id]);
    });
    if (current.lineId && nextId !== current.lineId) left.add(current.lineId);
    place(nextId ?? null, focus);
  }

  /** A refusal shown on the card; a proposal being applied keeps going. */
  function refuse(text: string) {
    update({ notice: { tone: "refusal", text }, ...(view()?.busy === "applying" ? {} : { busy: null }) });
    return text;
  }

  /** Builds the change's patch on the line as it is now, or says why there is none. */
  async function buildPatch(item: EstimateItem, change: RequestedChange, token: string, signal: AbortSignal) {
    const { isV3, currency } = editor.read();
    if (change.type === "k_fo") {
      if (!isV3) return PRICING_ROUND_ENGINE_REFUSALS.kFo;
      // The K FO the grid shows: an older v3 line still carries its FO provision.
      const shown = effectiveKfoValue(item.k_fo, item.fo_provision);
      if (shown === change.kFo) return PRICING_ROUND_REFUSALS.sameKFo;
      return { patch: { k_fo: change.kFo }, change: `K FO ${String(shown).replace(".", ",")} → ${String(change.kFo).replace(".", ",")}`, offer: null };
    }
    if (change.type === "status") {
      // Engines 1 and 2 have no pricing status: every line counts as « Chiffrée », and no write would carry one.
      if (!isV3) return PRICING_ROUND_ENGINE_REFUSALS.status;
      const built = statusChangePatch(item, change.status, change.reason);
      if ("refusal" in built) return built.refusal;
      return { patch: built.patch, offer: null, change: `Statut « ${pricingRoundStatusLabel(change.status)} »`
        + (change.reason ? `, motif « ${pricingRoundReasonLabel(change.reason)} »` : "") };
    }
    const offer = await readOffer(item, change.type === "cheapest" ? null : change.offerId, token, signal);
    if (typeof offer === "string") return offer;
    const unit = editor.lineUnit(item);
    return {
      patch: offerSelectionPatch(offer.row.offer, unit, isV3), change: "Retenir l’offre",
      offer: {
        cheapest: change.type === "cheapest", unit: offer.row.linePrice.unit, transport: offer.row.offer.transport_mode,
        supplier: offer.row.offer.supplier_name, reference: offer.row.offer.supplier_reference ?? null,
        date: offer.row.offer.updated_at ?? null, stale: offer.row.offer.is_stale,
        price: formatSupplierPrice(offer.row.linePrice.priceCents, offer.row.offer.currency ?? currency), fingerprint: offer.fingerprint,
      },
    };
  }

  /** One offer of the line, read through the comparator at the version shown, and still proposable. */
  async function readOffer(item: EstimateItem, offerId: string | null, token: string, signal: AbortSignal) {
    let comparison: SupplierComparisonResult;
    try {
      comparison = await editor.readOffers(item.id, signal);
    } catch {
      return PRICING_ROUND_REFUSALS.offerRead;
    }
    if (comparison.item_id !== item.id || !comparison.versionUpdatedAt || !sameEstimateVersionToken(comparison.versionUpdatedAt, token)) {
      return PRICING_ROUND_REFUSALS.changed;
    }
    const { isV3, currency } = editor.read();
    const { offers, cheapest } = compareOffersForLine(comparison.alternatives, { currency, quantity: item.quantity, unit: editor.lineUnit(item), isV3 });
    const row = offerId === null ? cheapest : offers.find(({ offer }) => offer.supplier_price_id === offerId);
    if (!row && offerId === null) return "Aucune offre applicable à la quantité, l’unité et la devise de cette ligne.";
    if (!row) return PRICING_ROUND_REFUSALS.offerMissing;
    if (row.ineligibility) return `Cette offre n’est pas proposable (${row.ineligibility}) : rien n’a été préparé.`;
    const { offer, linePrice } = row;
    return { row, fingerprint: JSON.stringify([
      offer.supplier_price_id, offer.supplier_id, offer.supplier_name, offer.supplier_reference, linePrice.priceCents, linePrice.unit,
      offer.currency, offer.updated_at, offer.transport_mode, offer.is_stale, offer.zero_price_kind, offer.min_quantity,
      offer.valid_from, offer.valid_to, offer.estimate_units_per_purchase_unit, offer.purchase_rounding,
    ]) };
  }

  const lineState = (lineId: string) => JSON.stringify(editor.previewItemPatch(lineId, {} as Patch)?.data ?? null);

  /**
   * Prepares one change on one line: its patch, the engine's simulation of its write, and the card that shows them. A
   * request of an answer or of the browser's agent: it moves no keyboard focus. Resolves with a refusal, with
   * `PRICING_ROUND_SUPERSEDED` when another request replaced it, or with null once the proposal is shown.
   */
  async function prepare(lineId: string, change: RequestedChange, signal = new AbortController().signal): Promise<string | null> {
    if (signal.aborted) return PRICING_ROUND_SUPERSEDED;
    // A round finished after the question: its last line was left, and a late answer reopens nothing.
    if (view()?.step === "done" && left.delete(lineId)) return refuse(PRICING_ROUND_REFUSALS.lineLeft);
    if (!view() || view()!.step === "done") start(lineId, false);
    const current = view()!;
    if (current.busy === "applying") return refuse(PRICING_ROUND_REFUSALS.applying);
    const { writable, pending, token, flags } = editor.read();
    if (!writable) return refuse(PRICING_ROUND_REFUSALS.readOnly);
    const item = itemOf(lineId);
    if (!item || item.item_type !== "line") return refuse(PRICING_ROUND_REFUSALS.otherLine);
    // Refused before the round moves: a request that prepares nothing shows no other line.
    if (pending || !token) return refuse(PRICING_ROUND_REFUSALS.pending);
    if (current.lineId !== lineId) {
      // The round left that line after the question: the request answers a line the member no longer sees.
      if (left.delete(lineId)) return refuse(PRICING_ROUND_REFUSALS.lineLeft);
      if (!queue.includes(lineId) && !isPricingRoundLine(item, flags[lineId])) return refuse(PRICING_ROUND_REFUSALS.otherLine);
      // A line to price since the round started takes its place in the grid's order.
      if (!queue.includes(lineId)) queue = roundLines();
      if (!queue.includes(lineId)) return refuse(PRICING_ROUND_REFUSALS.otherLine);
      place(lineId, false);
    }
    const own = ++ticket;
    update({ busy: "simulating", proposal: null, notice: null });
    const built = await buildPatch(item, change, token, signal);
    if (own !== ticket) return PRICING_ROUND_SUPERSEDED;
    if (signal.aborted) return refuse(PRICING_ROUND_SUPERSEDED);
    if (typeof built === "string") return refuse(built);
    const before = lineState(lineId);
    const write = editor.previewItemPatch(lineId, built.patch);
    if (!write) return refuse(PRICING_ROUND_REFUSALS.otherLine);
    // A change the line's write would not carry is simulated as nothing and never saved: none is shown.
    const written = write.data !== null && typeof write.data === "object" ? write.data : {};
    if (Object.keys(built.patch).some((key) => !(key in written))) return refuse(PRICING_ROUND_REFUSALS.notWritten);
    let preview: EstimateBatchPreview;
    try {
      preview = await editor.simulate(token, lineId, write.data);
    } catch (error) {
      if (own !== ticket) return PRICING_ROUND_SUPERSEDED;
      return refuse(error instanceof Error && error.message ? `${error.message} Rien n’a été préparé.` : PRICING_ROUND_REFUSALS.simulation);
    }
    if (own !== ticket) return PRICING_ROUND_SUPERSEDED;
    const now = editor.read();
    // Whatever changed during the simulation (a save, a keystroke, another proposal) leaves this one unshown.
    if (signal.aborted) return refuse(PRICING_ROUND_SUPERSEDED);
    if (!now.writable || now.token !== token || now.pending || lineState(lineId) !== before) return refuse(PRICING_ROUND_REFUSALS.changed);
    const amounts = amountsOf(preview, lineId);
    if (!amounts) return refuse(PRICING_ROUND_REFUSALS.simulation);
    update({
      busy: null, notice: null,
      proposal: {
        id: crypto.randomUUID(), lineId, title: item.title, token, lineState: before, data: JSON.stringify(write.data), patch: built.patch,
        change: built.change, offer: built.offer, basis: preview.before_basis, netLineTotal: now.isV3, currency: now.currency, ...amounts,
      },
    });
    return null;
  }

  /**
   * The member's « Appliquer »: the proposal shown, on a version, a line and an offer unchanged since its simulation,
   * written as simulated through the editor's line path. One at a time.
   */
  async function apply(proposalId: string): Promise<string | null> {
    const current = view();
    const proposal = current?.proposal;
    if (!current || !proposal || proposal.id !== proposalId) return refuse(PRICING_ROUND_REFUSALS.stale);
    if (current.busy) return refuse(current.busy === "applying" ? PRICING_ROUND_REFUSALS.applying : PRICING_ROUND_REFUSALS.stale);
    const own = ++ticket;
    update({ busy: "applying", notice: null });
    const unchanged = () => {
      const { writable, pending, token } = editor.read();
      if (!writable) return PRICING_ROUND_REFUSALS.readOnly;
      if (pending) return PRICING_ROUND_REFUSALS.pending;
      const write = editor.previewItemPatch(proposal.lineId, proposal.patch);
      return token === proposal.token && lineState(proposal.lineId) === proposal.lineState && write
        && JSON.stringify(write.data) === proposal.data ? null : PRICING_ROUND_REFUSALS.changed;
    };
    const first = unchanged();
    if (first) return settleRefusal(own, first);
    if (proposal.offer) {
      const item = itemOf(proposal.lineId);
      const offerId = "selected_supplier_price_id" in proposal.patch ? proposal.patch.selected_supplier_price_id : null;
      const offer = item && offerId ? await readOffer(item, proposal.offer.cheapest ? null : offerId, proposal.token, new AbortController().signal) : PRICING_ROUND_REFUSALS.offerMissing;
      if (own !== ticket) return null;
      if (typeof offer === "string" || offer.fingerprint !== proposal.offer.fingerprint) return settleRefusal(own, PRICING_ROUND_REFUSALS.offerChanged);
    }
    // Another tab may have saved, or taken the draft's lock, since the simulation: only the server sees it. The same
    // write is simulated again with the proposal's version token and this page's lock; any refusal, or amounts that
    // moved, leave the line untouched.
    let replay: EstimateBatchPreview;
    try {
      replay = await editor.simulate(proposal.token, proposal.lineId, JSON.parse(proposal.data));
    } catch {
      return settleRefusal(own, PRICING_ROUND_REFUSALS.changed);
    }
    if (own !== ticket) return null;
    const amounts = amountsOf(replay, proposal.lineId);
    if (!amounts || JSON.stringify(amounts) !== JSON.stringify({ before: proposal.before, after: proposal.after })) {
      return settleRefusal(own, PRICING_ROUND_REFUSALS.changed);
    }
    // The page is compared again just before the write: nothing may have changed while the server answered.
    const again = unchanged();
    if (again) return settleRefusal(own, again);
    if (proposal.offer) {
      if (!editor.retainOffer(proposal.lineId, proposal.patch as OfferSelectionPatch)) return settleRefusal(own, PRICING_ROUND_REFUSALS.writer);
    } else {
      editor.patchItem(proposal.lineId, proposal.patch);
    }
    ticket++;
    editor.showLine(proposal.lineId, { focus: true });
    update({
      busy: null, proposal: null,
      notice: { tone: "applied", text: `Appliqué sur « ${proposal.title} » : total HT ${formatRoundAmount(proposal.after.total, editor.read().currency)}. Ctrl+Z dans la grille la défait jusqu’à son enregistrement.` },
    });
    return null;
  }

  /** The line's and the estimate's amounts in a simulation, in the order a proposal keeps them. */
  function amountsOf(preview: EstimateBatchPreview, lineId: string): { before: Amounts; after: Amounts } | null {
    type LineAmounts = Extract<EstimateBatchPreview["lines"][number], { item_id: string }>;
    const amounts = preview.lines.find((entry): entry is LineAmounts => "item_id" in entry && entry.item_id === lineId);
    if (!amounts) return null;
    return {
      before: { cost: amounts.before.cost_ht_cents ?? null, line: amounts.before.line_total_ht_cents, total: preview.total_ht_cents.before },
      after: { cost: amounts.after?.cost_ht_cents ?? null, line: amounts.after?.line_total_ht_cents ?? null, total: preview.total_ht_cents.after },
    };
  }

  function settleRefusal(own: number, text: string) {
    if (own !== ticket) return null;
    ticket++;
    update({ busy: null, proposal: null, notice: { tone: "refusal", text } });
    return text;
  }

  function ignore(proposalId: string) {
    const current = view();
    if (!current?.proposal || current.proposal.id !== proposalId || current.busy) return;
    ticket++;
    update({ proposal: null, notice: { tone: "info", text: "Proposition ignorée : rien n’a été écrit." } });
  }

  function openPreselection() {
    editor.openPreselection?.();
  }

  /** A request of the written assistant or the voice: resolves with a refusal, or null. It moves no keyboard focus. */
  // A single, explicitly named request, without advancing the current round or replacing an open card.
  function findLine(title: string | null, revision: string, action: "simulate" | "menu", selectedId?: string, lot?: string | null) {
    const { items, token, pending, writable } = editor.read();
    if (pending) return PRICING_ROUND_REFUSALS.pending;
    if (!token || !sameEstimateVersionToken(token, revision)) return PRICING_ROUND_REFUSALS.changed;
    if (view()?.busy || view()?.proposal) return "Terminez la proposition en cours avant de changer de ligne.";
    if (action === "simulate" && !writable) return PRICING_ROUND_REFUSALS.readOnly;
    const path = sectionPaths(items);
    const available = items.filter(item => item.item_type === "line" && !isPendingCreateEstimateItem(item) &&
      (!lot || path(item).some(section => businessLabel(section) === businessLabel(lot))));
    if (lot && !available.length) return "Aucune ligne ne correspond à ce lot du devis.";
    const eligible = action === "simulate" ? new Set(roundLines()) : null;
    const matches = selectedId ? available.filter(item => item.id === selectedId)
      : title || !eligible ? available : available.filter(item => eligible.has(item.id));
    const line = findBusinessLine(matches, title);
    if (typeof line === "string") return line;
    if (eligible && !eligible.has(line.id)) return PRICING_ROUND_REFUSALS.otherLine;
    if (action === "menu" && !editor.showLine(line.id, { focus: false })) return "La ligne n’est pas visible dans la grille.";
    return { id: line.id, title: line.title, revision: token };
  }

  function run(action: PricingRoundAction): Promise<string | null> {
    if (action.type === "next") {
      next(false);
      return Promise.resolve(null);
    }
    return prepare(action.lineId, action.change);
  }

  return {
    versionId: editor.versionId, store, run, findLine, prepare, apply, ignore, openPreselection,
    blocksNavigation: () => Boolean(editor.read().pending || view()?.busy || view()?.proposal),
    isCurrentLine(line: { id: string; title: string; revision: string }) {
      const current = editor.read();
      return current.token === line.revision && !current.pending && itemOf(line.id)?.title === line.title;
    },
    /** The member's « Ligne suivante → »: the focus follows the line. */
    next: () => next(true),
    /** The browser's agent moving the round: the focus stays where the member is. */
    nextForAgent: () => next(false),
    /** The chip « N lignes sans prix »: the round from its start, its preselection first; refused while « Appliquer » runs. */
    start: () => start(undefined, true),
    /** A question of the member, written or spoken, leaves: a line the round left before it may be asked about again. */
    asked: () => left.clear(),
  };
}

export type PricingRoundController = ReturnType<typeof createPricingRoundController>;
