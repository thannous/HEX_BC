"use client";

import { useSyncExternalStore } from "react";

import type { TakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";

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
  return { gaps, reviewId, itemId };
}
