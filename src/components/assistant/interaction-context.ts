"use client";

import { createContext } from "react";

import type {
  AssistantCctpReport, AssistantMaterialDraftBlocked, AssistantMaterialDraftView, AssistantWorkflow,
} from "@/lib/assistant/workflow-contract";

import type { TakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";
import type { PricingRoundController } from "@/components/estimates/editor/pricing-round-controller";
import type { ItemTemplateEditorRequest } from "@/lib/assistant/item-template-contract";
import type { CountSymbolSheetRequest } from "@/lib/assistant/count-symbol-contract";
import type { RoomOutlineSheetRequest } from "@/lib/assistant/room-outline-contract";
import type { SurfaceDeductionSurfaceRequest } from "@/lib/assistant/surface-deduction-contract";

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
   * Where the material draft card is drawn (TI-744): an element at the end of the conversation. A conversation drawn
   * again draws it again; its state stays with the chatbox.
   */
  materialCardSlot?(element: HTMLElement | null): void;
  /** A material draft card is open: the conversation shows even before its first message. */
  materialCardOpen?: boolean;
  /** Why the page would refuse a new material draft now: one is open, or an earlier save waits (TI-744). */
  materialDraftBlocked?(): AssistantMaterialDraftBlocked | undefined;
  /** The open draft as the card shows it, when a correction may apply to it: what a question carries (TI-744). */
  materialDraftView?(): AssistantMaterialDraftView | undefined;
  /** Told when the page's material draft may have changed (opened, corrected, settled): a voice session follows it. */
  subscribeMaterialDraft?(listener: () => void): () => void;
  /** The takeoff page's guided review of the gaps, on that page. */
  takeoffReview?: TakeoffReviewController | null;
  /** The estimate editor's pricing round, on that page (TI-746). */
  pricingRound?: PricingRoundController | null;
  /** The item templates' editor the page shows when the question leaves (TI-741): what a question carries. */
  itemTemplateEditor?(): ItemTemplateEditorRequest | undefined;
  /** The editable vector sheet shown by the takeoff viewer when the question leaves. */
  pipeSheet?(): string | undefined;
  pipeReading?: import("@/lib/assistant/pipe-proposal-contract").PipeFeedback | null;
  roomOutlineSheet?(): RoomOutlineSheetRequest | undefined;
  /** The measured surface selected in the takeoff viewer when the question leaves. */
  deductionSurface?(): SurfaceDeductionSurfaceRequest | undefined;
  /** The counting sheet the item detail shows when the question leaves. */
  countSymbolSheet?(): CountSymbolSheetRequest | undefined;
} | null>(null);
