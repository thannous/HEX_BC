"use client";

import { useSyncExternalStore } from "react";

import type { PricingRoundController } from "@/components/estimates/editor/pricing-round-controller";
import type { PricingRoundWorkflow } from "@/lib/assistant/pricing-round-contract";

/**
 * A request of the written assistant or of the voice for the estimate editor: run by the page's round only when it is
 * this estimate's (a late answer of another estimate, arrived after a change of page, acts on nothing). False: nothing ran.
 */
export function runPricingRoundWorkflow(round: PricingRoundController | null, workflow: PricingRoundWorkflow) {
  if (!round || round.versionId !== workflow.versionId) return false;
  void round.run(workflow.action);
  return true;
}

const noSubscription = () => () => undefined;

/** What the chatbox follows of the page's round: its view, and the run shown last (a new one draws the card again). */
export function usePricingRoundView(controller: PricingRoundController | null) {
  const subscribe = controller ? controller.store.subscribe : noSubscription;
  return useSyncExternalStore(subscribe, () => controller?.store.read() ?? null, () => null);
}
