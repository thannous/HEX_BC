"use client";

import { createContext } from "react";

import type { AssistantCctpReport, AssistantMaterialDraftBlocked, AssistantWorkflow } from "@/lib/assistant/workflow-contract";

import type { TakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";

import type { EstimateSelection, EstimateTools } from "./dock-context";

export const AssistantInteractionContext = createContext<{
  selection: EstimateSelection | null;
  materialDraftOnPage: boolean;
  showWorkflow(workflow: AssistantWorkflow): boolean;
  /** The editor's tools on this page, when it declared them. */
  estimateTools?: EstimateTools | null;
  /** The open estimate's CCTP requirements still to arbitrate (first page of the review), when readable. */
  cctp?: { versionId: string; report: AssistantCctpReport } | null;
  /**
   * Where the material draft card is drawn (TI-744): an element at the end of each panel's conversation. The card
   * shows in the visible panel's; its state stays with the chatbox.
   */
  materialCardSlot?(panel: "page" | "project", element: HTMLElement | null): void;
  /** A material draft card is open: the conversation shows even before its first message. */
  materialCardOpen?: boolean;
  /** Why the page would refuse a new material draft now: one is open, or an earlier save waits (TI-744). */
  materialDraftBlocked?(): AssistantMaterialDraftBlocked | undefined;
  /** The takeoff page's guided review of the gaps, on that page. */
  takeoffReview?: TakeoffReviewController | null;
} | null>(null);
