"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";

import type { TakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";
import { TAKEOFF_TOOL_GESTURES, type TakeoffToolGesture } from "@/components/takeoff/takeoff-tool-view";
import { DefinitionList } from "@/components/ui/definition-list";
import type { StateSignKind } from "@/components/ui/state-sign";
import { TAKEOFF_REVIEW_GESTURE_LABELS } from "@/lib/assistant/takeoff-review-contract";
import type { ItemLineDecision } from "@/lib/takeoff/item-table";
import { ITEM_DECISION_LABELS, describeItemLineState, describeItemRetainedGap, formatItemQuantity } from "@/lib/takeoff/item-table-labels";

import {
  AssistantCard, AssistantCardButton, AssistantCardEnd, AssistantCardNote, AssistantCardSource, AssistantCardState, type AssistantCardTone,
} from "./AssistantCard";

const BUTTON_LABELS: Record<TakeoffToolGesture, string> = {
  accept_measured: TAKEOFF_REVIEW_GESTURE_LABELS.accept_measured, set_aside: "Écarter…", enter_quantity: TAKEOFF_REVIEW_GESTURE_LABELS.enter_quantity,
};
/**
 * Accepting the measured is the answer the review proposes, in ink; setting aside and entering a quantity are the other
 * decisions. Each one opens the detail's confirmation: nothing is written from the card.
 */
const GESTURE_TONES: Record<TakeoffToolGesture, AssistantCardTone> = { accept_measured: "ink", set_aside: "outline", enter_quantity: "outline" };
/** The decision's word with its sign. A set-aside item or one with nothing to decide has none. */
const DECISION_SIGNS: Partial<Record<ItemLineDecision, StateSignKind>> = { pending: "proposed", accepted: "validated", entered: "manual" };

/**
 * The item of the takeoff's guided review of the gaps (TI-745), drawn by the application from what the page shows,
 * without a model call nor a read of its own: its label and lot, its place in the list, its DPGF, measured and gap
 * quantities as the detail shows them, its decision and its evidence. Its buttons open the detail's own confirmations
 * (nothing is written before the member confirms there) and its « Suivant ». It follows the page: a decision taken, a
 * filter changed or another item opened is what it shows next.
 */
export function AssistantTakeoffReviewCard({ controller }: { controller: TakeoffReviewController }) {
  const { store } = controller;
  const views = useSyncExternalStore(store.subscribe, store.read, store.read);
  const title = useRef<HTMLHeadingElement>(null);
  const review = views.review;
  // What the page shows now (the views are read with the address: a view of another address is not this page's).
  const detail = views.detail ? controller.shownDetail() : null;
  const shown = detail && typeof detail !== "string" ? detail : null;
  const queue = shown?.queue ?? null;
  const last = Boolean(queue && queue.index + 1 >= queue.total);

  // The last item has no « Poste suivant »: the focus it held goes to the card's title.
  const lastShown = useRef(last);
  useEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (last && !lastShown.current && lost) title.current?.focus({ preventScroll: true });
    lastShown.current = last;
  }, [last]);

  const label = "Revue des écarts du métré";
  if (review?.opening) {
    return <AssistantCard label={label} title={label}><AssistantCardNote role="status">Ouverture de la revue des écarts…</AssistantCardNote></AssistantCard>;
  }
  if (!shown) {
    const message = review?.message ?? (typeof detail === "string" ? detail : null);
    return (
      <AssistantCard label={label} title={label} titleRef={title}
        footer={<AssistantCardButton tone="outline" type="button" onClick={() => void controller.start()}>Reprendre la revue</AssistantCardButton>}>
        <AssistantCardNote tone="plain" role={message ? "alert" : undefined}>{message ?? "Aucune fiche de poste n'est affichée."}</AssistantCardNote>
      </AssistantCard>
    );
  }

  const { line, decision, planName, planIdentity, canDecide, offered } = shown;
  const lot = line.sectionPath[0] ?? null;
  const unit = line.expectedUnit;
  const count = queue ? `${queue.index + 1} / ${queue.total}` : null;
  // The figure the reason says (describeItemRetainedGap): none between two units the referential codes otherwise.
  const gap = (line.gap && decision.shown ? describeItemRetainedGap(line.gap, unit) : null) ?? "-";
  const gestures = canDecide ? TAKEOFF_TOOL_GESTURES.filter((gesture) => offered.includes(gesture)) : [];
  const sign = decision.shown ? DECISION_SIGNS[line.decision] : undefined;
  const decided = decision.shown ? ITEM_DECISION_LABELS[line.decision] : decision.message;
  return (
    <AssistantCard label={`Poste à vérifier${count ? ` ${count}` : ""}`} titleRef={title} title={line.label} summary={lot}
      meta={count ? queue?.gaps ? "Poste à vérifier" : "Poste" : undefined} position={count}
      footer={<>
        {gestures.map((gesture) => (
          <AssistantCardButton key={gesture} type="button" tone={GESTURE_TONES[gesture]}
            onClick={() => void controller.run({ type: "prepare", gesture, prefill: {}, itemId: line.itemId })}>{gesture === "accept_measured" && shown.retention ? "Retenir cette mesure" : BUTTON_LABELS[gesture]}</AssistantCardButton>
        ))}
        {last ? <AssistantCardEnd>Aucun autre poste à vérifier.</AssistantCardEnd>
          : <AssistantCardButton tone="quiet" type="button" push onClick={() => void controller.run({ type: "next" })}>Poste suivant →</AssistantCardButton>}
      </>}>
      <DefinitionList items={[
        { term: "Prévu à la DPGF", value: line.reference ? formatItemQuantity(line.reference.quantity, unit) : "-" },
        { term: "Mesuré sur plan",
          value: line.observed ? `${formatItemQuantity(line.observed.quantity, line.observed.unit)}${line.observed.partial ? " (partiel)" : ""}` : "-" },
        { term: "Quantité à retenir : écart DPGF", value: gap },
      ]} />
      <AssistantCardNote>
        {describeItemLineState(line)} - {sign ? <AssistantCardState kind={sign}>{decided}</AssistantCardState> : decided}
      </AssistantCardNote>
      <AssistantCardNote>
        Preuve : {planName ? `plan « ${planName} », page ${planIdentity.page}` : "aucun plan"}
        {planName ? <> - <AssistantCardSource onClick={() => shown.actions.evidence()}>Ouvrir la preuve</AssistantCardSource></> : null}
      </AssistantCardNote>
      {!canDecide ? <AssistantCardNote>Un opérateur du métré de l&apos;affaire décide de ce poste.</AssistantCardNote> : null}
      {review?.notice ? <AssistantCardNote tone="plain" role="status">{review.notice}</AssistantCardNote> : null}
    </AssistantCard>
  );
}
