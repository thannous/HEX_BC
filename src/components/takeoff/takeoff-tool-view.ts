"use client";

import { createContext, useContext, useEffect } from "react";

import type { ItemTemplatePreviewTarget } from "@/lib/assistant/item-template-contract";
import type { ItemDpgfProposal } from "@/lib/takeoff/item-dpgf-proposal";
import type { ItemListTemplatePreview } from "@/lib/takeoff/item-list-template-contracts";
import type { ItemSetAsideReason } from "@/lib/takeoff/item-table";
import type { PlanFocus } from "@/lib/takeoff/plan-framing";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import type { PlanMarkView } from "./plan-mark-view";
import type { AtelierPlanVisit, AtelierProof, AtelierReviewNavigation } from "./atelier-review-navigation";

export const TAKEOFF_TOOL_NOT_FOUND = "Ce poste est introuvable dans la liste de l’affaire.";
export const TAKEOFF_TOOL_TABLE_FAILURE = "Impossible de lire les postes du métré.";
export const ITEM_TEMPLATE_PREVIEW_CANCELLED = "La consultation a été interrompue.";

export type TakeoffToolTemplateRequest = { target: ItemTemplatePreviewTarget; signal: AbortSignal; isCurrent: () => boolean };

export const UNKNOWN_ITEM_STATE = "État inconnu";
export const READING_ITEM_STATE = "Relecture en cours…";

export type TakeoffToolPlanIdentity = { itemId: string; planRequest: string; page: number; documentKey: string | null;
  answerId?: string; answerRevision?: string };
export type TakeoffToolRow = { line: ItemTableResponseLine } | { itemId: string; label: string; etat: string };
export type TakeoffToolDecision = { shown: true } | { shown: false; pending: boolean; message: string };

/** The gestures of the item's detail that open one of its confirmations: none of them writes before the member confirms. */
export const TAKEOFF_TOOL_GESTURES = ["accept_measured", "set_aside", "enter_quantity"] as const;
export type TakeoffToolGesture = (typeof TAKEOFF_TOOL_GESTURES)[number];
/**
 * A value a confirmation starts with: the dialog ignores one it does not offer (a reason off its list, a quantity not whole).
 * `fromAgent`: the quantity (or the DPGF proposal) was given by a browser agent (WebMCP), which no member's words checked;
 * short of the verified DPGF source, the dialog says so and chooses nothing for what it rests on. Only the page's WebMCP tools set it: the assistant's workflow, whose quantity the
 * member said, cannot carry it (its strict schema refuses the field).
 */
export type TakeoffToolPrefill = { reason?: ItemSetAsideReason; quantity?: number; dpgf?: ItemDpgfProposal; fromAgent?: true };

/**
 * Where the detail stands in its list, the frozen filtered queue of the table: the item's place (from 0) and the list's
 * length. Under the gap filter, `settled` counts the items of the list read again since (after a decision) that no longer
 * carry a gap to verify, as the table's next read would leave them out.
 */
export type TakeoffToolQueue = { index: number; total: number; gaps: boolean; settled: number };

/** What the detail lets another part of the page do on what it shows: the same moves and confirmations as its keys. */
export type TakeoffToolActions = {
  /** The detail's « Suivant » (1) or « Précédent » (-1) in its list. */
  move(step: 1 | -1): void;
  /** Opens the confirmation of a gesture offered on the item shown, with its prefill; false when it is not offered. */
  prepare(gesture: TakeoffToolGesture, prefill?: TakeoffToolPrefill): boolean;
  /** The detail's « Entrée » on its list: the evidence panel shown, its heading given the keyboard. */
  evidence(): void;
};

/**
 * A guided review of the gaps started on the page: its run, what it could not open (`message`), and the refusal of its
 * last move or confirmation asked (`notice`).
 */
export type TakeoffToolReview = { id: string; opening: boolean; message: string | null; notice: string | null };

/**
 * What « Postes à mesurer » did with an agent's request to preview a template: the preview it shows, or why none.
 * `silent`: no screen of the page says it (the page's own controller refused before any screen was reached).
 */
export type TakeoffToolTemplatePreview = { preview: ItemListTemplatePreview } | { refusal: string; silent?: true };

export type TakeoffToolViews = {
  planMark: PlanMarkView;
  planAnnotation: { owner: object };
  planNotice: { message: string; repere: string } | null;
  atelierScope: AbortSignal;
  atelier: AtelierReviewNavigation;
  atelierFrame: { owner: object; lecture: "pdf" | "vectorielle"; position: PlanFocus;
    pendingDetail?: () => Promise<boolean> | undefined; move: (target: PlanFocus) => boolean };
  atelierPlan: { name: string | null; query: string; visitId: number; answerRevision: string; painted: boolean; unavailable: string | null };
  atelierSdk: {
    navigation: AtelierReviewNavigation;
    filter: (section: string | null | undefined, signal: AbortSignal, page?: Parameters<AtelierReviewNavigation["filter"]>[2]) => Promise<string | null>;
    open: (proof: AtelierProof, signal: AbortSignal) => Promise<AtelierPlanVisit | null>;
  };
  table: { query: string; selected?: number; revisionId?: string | null } & ({ page: { total: number; offset?: number; version?: string; lines: TakeoffToolRow[] } } | { error: unknown });
  detail: { query: string; revisionId?: string | null } & ({
    line: ItemTableResponseLine; planName: string | null; planIdentity: TakeoffToolPlanIdentity; decision: TakeoffToolDecision;
    queue: TakeoffToolQueue | null;
    /** The member may decide here, and the gestures of TAKEOFF_TOOL_GESTURES the detail offers on the item now. */
    retention?: { answerId: string; revision: string; quantity: number | null; unit: string | null;
      checks: string[]; justification: boolean };
    canDecide: boolean; offered: readonly TakeoffToolGesture[];
    /** A confirmation of the page is open or its decision is being saved: nothing else is opened nor moved meanwhile. */
    confirming: boolean;
    actions: TakeoffToolActions;
  } | { error: string });
  plan: { query: string; identity: TakeoffToolPlanIdentity; name: string | null; painted: boolean; unavailable: string | null };
  review: TakeoffToolReview;
  /**
   * « Postes à mesurer » and its dialog that applies a template (TI-741): `open` shows the preview of the template a
   * reference of lister_gabarits names (`entreprise:…`, `personnel:…`), or says on the page why it does not.
   */
  templates: { open(request: TakeoffToolTemplateRequest): Promise<TakeoffToolTemplatePreview> };
};

/**
 * What the screens of the takeoff page show, published by each of them for the page's tools (WebMCP, the assistant's
 * card). A view is replaced, never changed in place: a reader holds a snapshot that does not move under it.
 */
export function createTakeoffToolViewStore() {
  const changes = new EventTarget();
  let views: Readonly<Partial<TakeoffToolViews>> = {};
  const changed = () => changes.dispatchEvent(new Event("change"));
  return {
    read: () => views,
    subscribe(listener: () => void) {
      changes.addEventListener("change", listener);
      return () => changes.removeEventListener("change", listener);
    },
    publish<K extends keyof TakeoffToolViews>(key: K, view: TakeoffToolViews[K]) {
      views = { ...views, [key]: view };
      changed();
      return () => {
        if (views[key] !== view) return;
        const rest = { ...views };
        delete rest[key];
        views = rest;
        changed();
      };
    },
    // Subscribe until the rendered screen matches, the call is cancelled, or its deadline expires.
    wait<T>(read: () => T | undefined, signal: AbortSignal): Promise<T | undefined> {
      return new Promise((resolve) => {
        const check = () => {
          const value = signal.aborted ? undefined : read();
          if (value === undefined && !signal.aborted) return;
          changes.removeEventListener("change", onChange);
          signal.removeEventListener("abort", check);
          resolve(value);
        };
        // A detail and its plan publish separately during the same React commit.
        const onChange = () => queueMicrotask(check);
        changes.addEventListener("change", onChange);
        signal.addEventListener("abort", check, { once: true });
        check();
      });
    },
  };
}
export type TakeoffToolViewStore = ReturnType<typeof createTakeoffToolViewStore>;

export function atelierWaitSignal(source: AtelierReviewNavigation, signal?: AbortSignal) {
  const lifetime = source.lifetime?.();
  return AbortSignal.any([AbortSignal.timeout(15_000), ...(lifetime ? [lifetime] : []), ...(signal ? [signal] : [])]);
}

export function sameAtelierScope(source: AtelierReviewNavigation, shown: AtelierReviewNavigation) {
  return source.lifetime?.() === shown.lifetime?.() && source.data.projectId === shown.data.projectId &&
    source.data.list?.revisionId === shown.data.list?.revisionId && source.data.canReview === shown.data.canReview;
}

// A first fit can resize the canvas again in ResizeObserver. Let a full browser frame pass before
// telling an agent it can inspect the proof. A change of visit or a cancelled call also stops the wait.
function afterLayout(signal: AbortSignal) {
  if (typeof requestAnimationFrame === "undefined" || document.visibilityState === "hidden") return;
  return new Promise<void>((resolve) => {
    const finish = () => {
      cancelAnimationFrame(frame);
      signal.removeEventListener("abort", finish);
      document.removeEventListener("visibilitychange", finish);
      resolve();
    };
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(finish); });
    signal.addEventListener("abort", finish, { once: true });
    document.addEventListener("visibilitychange", finish, { once: true });
  });
}

export async function waitForAtelierPlan(store: TakeoffToolViewStore, source: AtelierReviewNavigation, visit: AtelierPlanVisit, proof: AtelierProof, signal?: AbortSignal) {
  const { query } = visit;
  const deadline = AbortSignal.any([atelierWaitSignal(source, signal), visit.controller.signal]);
  const read = () => {
    const { atelier, atelierPlan } = store.read();
    if (atelier?.query === query && atelier.current() && sameAtelierScope(source, atelier) &&
        atelierPlan?.query === query && atelierPlan.visitId === visit.id && atelierPlan.answerRevision === proof.answerRevision &&
        (atelierPlan.painted || atelierPlan.unavailable)) return atelierPlan;
  };
  while (!deadline.aborted) {
    const plan = await store.wait(read, deadline);
    if (!plan || deadline.aborted) return;
    if (plan.unavailable) return plan;
    await afterLayout(deadline);
    if (!deadline.aborted && read() === plan) return plan;
  }
}

export const TakeoffToolViewContext = createContext<TakeoffToolViewStore | null>(null);
export const TakeoffBrowserToolsEnabledContext = createContext(false);

export function useTakeoffToolView<K extends keyof TakeoffToolViews>(key: K, view: TakeoffToolViews[K] | null) {
  const store = useContext(TakeoffToolViewContext);
  useEffect(() => {
    if (store && view) return store.publish(key, view);
  }, [store, key, view]);
}
