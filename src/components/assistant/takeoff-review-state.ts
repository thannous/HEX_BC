"use client";

import { useSyncExternalStore } from "react";

import type { TakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";
import type { TakeoffReviewWorkflow } from "@/lib/assistant/takeoff-review-contract";

/**
 * A request of the written assistant or of the voice for the takeoff page: run by the page's review only when it is this
 * affaire's (a late answer of another affaire, arrived after a change of page, acts on nothing). False: nothing ran.
 */
export function runTakeoffWorkflow(review: TakeoffReviewController | null, workflow: TakeoffReviewWorkflow) {
  if (!review || review.projectId !== workflow.projectId) return false;
  void review.run(workflow.action);
  return true;
}

const noSubscription = () => () => undefined;

/**
 * What the chatbox follows of the page's review, without reading anything: the gaps still to verify as the page shows
 * them (null until it shows them) and the review run last (a new one draws the card again).
 */
export function useTakeoffReviewState(controller: TakeoffReviewController | null) {
  const subscribe = controller ? controller.store.subscribe : noSubscription;
  const gaps = useSyncExternalStore(subscribe, () => controller?.gapCount() ?? null, () => null);
  const reviewId = useSyncExternalStore(subscribe, () => controller?.store.read().review?.id ?? null, () => null);
  // The item whose detail is shown: a written or spoken request carries it, and the page opens nothing on another one.
  const itemId = useSyncExternalStore(subscribe, () => {
    const shown = controller?.shownDetail();
    return shown && typeof shown !== "string" ? shown.line.itemId : null;
  }, () => null);
  const planRef = useSyncExternalStore(subscribe, () => controller?.planRef() ?? null, () => null);
  return { gaps, reviewId, itemId, planRef };
}
