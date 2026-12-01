"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";

import type { TakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";
import { TAKEOFF_TOOL_GESTURES, type TakeoffToolGesture } from "@/components/takeoff/takeoff-tool-view";
import { Button } from "@/components/ui/button";
import { TAKEOFF_REVIEW_GESTURE_LABELS } from "@/lib/assistant/takeoff-review-contract";
import { ITEM_DECISION_LABELS, ITEM_STATE_LABELS, formatItemPercent, formatItemQuantity } from "@/lib/takeoff/item-table-labels";

import { AssistantCard, AssistantCardButton } from "./AssistantCard";

const MUTED = "text-[11.5px] text-(--workbook-composer-muted)";
const noSubscription = () => () => undefined;

/**
 * What the chatbox follows of the page's review, without reading anything: the gaps still to verify as the page shows
 * them (null until it shows them) and the review run last (a new one draws the card again).
 */
export function useTakeoffReviewState(controller: TakeoffReviewController | null) {
  const subscribe = controller ? controller.store.subscribe : noSubscription;
  const gaps = useSyncExternalStore(subscribe, () => controller?.gapCount() ?? null, () => null);
  const reviewId = useSyncExternalStore(subscribe, () => controller?.store.read().review?.id ?? null, () => null);
  return { gaps, reviewId };
}
const LINK = "h-auto cursor-pointer rounded-none p-0 align-baseline font-[inherit] text-[length:inherit] text-(color:--workbook-composer-send) underline underline-offset-2 active:not-aria-[haspopup]:scale-100";
const BUTTON_LABELS: Record<TakeoffToolGesture, string> = {
  accept_measured: TAKEOFF_REVIEW_GESTURE_LABELS.accept_measured, set_aside: "Écarter…", enter_quantity: TAKEOFF_REVIEW_GESTURE_LABELS.enter_quantity,
};

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-[10px] border border-(--workbook-composer-border) px-2.5 py-1.5">
      <dt className={MUTED}>{label}</dt>
      <dd className="text-[15px] font-[650] tabular-nums [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}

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
    return <AssistantCard label={label} title={label}><p role="status" className={MUTED}>Ouverture de la revue des écarts…</p></AssistantCard>;
  }
  if (!shown) {
    const message = review?.message ?? (typeof detail === "string" ? detail : null);
    return (
      <AssistantCard label={label} title={label} titleRef={title}
        footer={<AssistantCardButton type="button" onClick={() => void controller.start()}>Reprendre la revue</AssistantCardButton>}>
        <p role={message ? "alert" : undefined}>{message ?? "Aucune fiche de poste n’est affichée."}</p>
      </AssistantCard>
    );
  }

  const { line, decision, planName, planIdentity, canDecide, offered } = shown;
  const lot = line.sectionPath[0] ?? null;
  const unit = line.expectedUnit;
  const count = queue ? `${queue.index + 1} / ${queue.total}` : null;
  const gap = line.gap && decision.shown
    ? `${line.gap.quantity > 0 ? "+" : ""}${formatItemQuantity(line.gap.quantity, unit)}${line.gap.percent === null ? "" : ` · ${formatItemPercent(line.gap.percent)}`}`
    : "—";
  const gestures = canDecide ? TAKEOFF_TOOL_GESTURES.filter((gesture) => offered.includes(gesture)) : [];
  return (
    <AssistantCard label={`Poste à vérifier${count ? ` ${count}` : ""}`} titleRef={title} title={line.label} details={lot}
      meta={count ? <>{queue?.gaps ? "Poste à vérifier" : "Poste"} <span className="tabular-nums">{count}</span></> : null}
      footer={<>
        {gestures.map((gesture, index) => (
          <AssistantCardButton key={gesture} type="button" primary={index === 0}
            onClick={() => void controller.run({ type: "prepare", gesture, prefill: {} })}>{BUTTON_LABELS[gesture]}</AssistantCardButton>
        ))}
        {last ? <p className="py-[5px] text-[12.5px] text-(--workbook-composer-muted) min-[520px]:ms-auto">Aucun autre poste à vérifier.</p>
          : <AssistantCardButton type="button" push onClick={() => void controller.run({ type: "next" })}>Poste suivant →</AssistantCardButton>}
      </>}>
      <dl className="mb-2 grid grid-cols-1 gap-2 min-[520px]:grid-cols-3">
        <Fact label="DPGF" value={line.reference ? formatItemQuantity(line.reference.quantity, unit) : "—"} />
        <Fact label="Mesuré" value={line.observed ? `${formatItemQuantity(line.observed.quantity, line.observed.unit)}${line.observed.partial ? " (partiel)" : ""}` : "—"} />
        <Fact label="Écart" value={gap} />
      </dl>
      <p className={MUTED}>
        {ITEM_STATE_LABELS[line.state]} · {decision.shown ? ITEM_DECISION_LABELS[line.decision] : decision.message}
      </p>
      <p className={MUTED}>
        Preuve : {planName ? `plan « ${planName} », page ${planIdentity.page}` : "aucun plan"}
        {planName ? <> · <Button type="button" variant="link" size="xs" className={LINK} onClick={() => shown.actions.evidence()}>Ouvrir la preuve</Button></> : null}
      </p>
      {!canDecide ? <p className={MUTED}>Un opérateur du métré de l’affaire décide de ce poste.</p> : null}
      {review?.notice ? <p role="status" className="pt-1.5">{review.notice}</p> : null}
    </AssistantCard>
  );
}
