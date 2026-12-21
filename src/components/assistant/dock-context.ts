"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";

import type { ItemTemplateEditorRequest, ItemTemplateWorkflow } from "@/lib/assistant/item-template-contract";
import type { CountSymbolSheetRequest, CountSymbolWorkflow } from "@/lib/assistant/count-symbol-contract";
import type { PipeActionWorkflow, PipeFeedback, PipeProposalWorkflow } from "@/lib/assistant/pipe-proposal-contract";
import type { RoomOutlineSheetRequest, RoomOutlineWorkflow } from "@/lib/assistant/room-outline-contract";
import type { SurfaceDeductionSurfaceRequest, SurfaceDeductionWorkflow } from "@/lib/assistant/surface-deduction-contract";
import type { AssistantScreen } from "@/lib/assistant/prompt";
import type { WorkbookSnapshot } from "@/lib/assistant/session-context";
import type { TakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";
import type { PricingRoundController } from "@/components/estimates/editor/pricing-round-controller";

export type AssistantScope = { projectId: string; screen: AssistantScreen };
/** The selected line of the estimate editor, with its designation for the composer's context chip. */
export type EstimateSelection = { versionId: string; lineId: string | null; label?: string | null };
export type RegisteredEstimateSelection = EstimateSelection & { pathname: string; selectedForWebMcp: boolean };
/** What the estimate editor lets the assistant do on the page, from what it already holds. */
export type EstimateTools = {
  versionId: string;
  /** Lines to price: « Prix manquant » and « Non chiffrée » (TI-746). */
  missingPrices: number;
  /** Applies the editor's filter of the lines to price and focuses the first of them. */
  showMissingPrices(): void;
  /** Shows a line of the draft in the grid, whatever hides it (collapsed section, search, quality filter), and focuses it. */
  showLine?(lineId: string): boolean;
  /** The blockers of the send check the editor already read; `count: null` until it answers, null when there is none. */
  sendBlockers?: { count: number | null } | null;
  canCompareSuppliers(lineId: string): boolean;
  compareSuppliers(lineId: string): void;
};
export type RegisteredEstimateTools = EstimateTools & { pathname: string };
export type Registration = { pathname: string; scope: AssistantScope };
/** The guided review of the gaps of the takeoff page shown (TI-745): its views and its moves. */
export type RegisteredTakeoffReview = { pathname: string; controller: TakeoffReviewController };
/** The estimate editor's pricing round (TI-746): its lines to price, its proposals and the member's « Appliquer ». */
export type RegisteredPricingRound = { pathname: string; controller: PricingRoundController };
/**
 * What a page lets the assistant do with the item templates (TI-741): the takeoff page opens the preview of an
 * application, the templates page adds items to the editor it shows. Neither saves anything.
 */
export type ItemTemplatePage = {
  /** The editor the page shows (`templateId` null: a template not saved yet) and its families, or none. */
  editor?(): ItemTemplateEditorRequest | undefined;
  /** Runs a request of the written assistant or of the voice; false when it does not apply to this page. */
  run(workflow: ItemTemplateWorkflow): boolean;
};
export type RegisteredItemTemplatePage = ItemTemplatePage & { pathname: string };
/** What the open vector viewer exposes to the integrated assistant to propose editable room outline drafts. */
export type RoomOutlinePage = {
  sheet(): RoomOutlineSheetRequest | undefined;
  run(workflow: RoomOutlineWorkflow): boolean;
};
export type RegisteredPipePage = { pathname: string; sheet: string; reading: PipeFeedback | null; run(workflow: PipeProposalWorkflow | PipeActionWorkflow): boolean };
export type RegisteredRoomOutlinePage = RoomOutlinePage & { pathname: string };
/** What the open vector viewer exposes to the integrated assistant to propose editable deduction drafts on the selected surface. */
export type SurfaceDeductionPage = {
  surface(): SurfaceDeductionSurfaceRequest | undefined;
  run(workflow: SurfaceDeductionWorkflow): boolean;
};
export type RegisteredSurfaceDeductionPage = SurfaceDeductionPage & { pathname: string };
/** What the counting sheet exposes to the integrated assistant to frame an example symbol in draft (never searches). */
export type CountSymbolPage = {
  sheet(): CountSymbolSheetRequest | undefined;
  run(workflow: CountSymbolWorkflow): boolean;
};
export type RegisteredCountSymbolPage = CountSymbolPage & { pathname: string };
export type WorkbookStatus = {
  running: boolean;
  result: boolean;
  label: string;
  snapshot: WorkbookSnapshot;
  prepare(criterion: string): void;
  previewReliabilityZero(): boolean;
};

type DockContext = {
  /** Browser tools are opt-in, including outside of the takeoff route. */
  webMcp?: boolean;
  register(value: Registration): () => void;
  /** Opens the composer with the generic review question. No quote contents and no automatic turn. */
  prepareBeforeSend?(projectId: string, versionId: string): void;
  setEstimateSelection?(value: RegisteredEstimateSelection): void;
  /** Declares the editor's tools for its page; the returned function withdraws them. */
  registerEstimateTools?(value: RegisteredEstimateTools): () => void;
  /** Declares the takeoff page's guided review; the returned function withdraws it. */
  registerTakeoffReview?(value: RegisteredTakeoffReview): () => void;
  /** Declares the estimate editor's pricing round; the returned function withdraws it. */
  registerPricingRound?(value: RegisteredPricingRound): () => void;
  /** Declares what the page does with the item templates; the returned function withdraws it. */
  registerItemTemplatePage?(value: RegisteredItemTemplatePage): () => void;
  /** Declares the editable vector sheet shown on the takeoff/review screen; the returned function withdraws it. */
  registerPipePage?(value: RegisteredPipePage): () => void;
  registerRoomOutlinePage?(value: RegisteredRoomOutlinePage): () => void;
  /** Declares the measured surface selected in the takeoff viewer; the returned function withdraws it. */
  registerSurfaceDeductionPage?(value: RegisteredSurfaceDeductionPage): () => void;
  /** Declares the counting sheet of the item detail; the returned function withdraws it. */
  registerCountSymbolPage?(value: RegisteredCountSymbolPage): () => void;
  workbookControls: HTMLDivElement | null;
  workbookActive: boolean;
  /** Where the shell's rail lays the assistant's entry, at its foot from 64rem and in the bottom bar under it. */
  setShellTarget(value: HTMLDivElement | null): void;
  /** Where the shell's status bar lays the folded assistant's entry, shown from 64rem. */
  setStatusTarget(value: HTMLDivElement | null): void;
  /**
   * A tool screen's frame (Workspace) offers the dock its place over the canvas, above the toolbar and between the
   * panels, and in « Plan seul », where the status bar steps aside, a place beside the toolbar for the assistant's
   * entry. Both are stable setters, as `setShellTarget`: the dock lays itself there after mount, and the page's tree
   * never renders again for it.
   */
  setWorkspacePlace(value: HTMLElement | null): void;
  setWorkspaceEntry(value: HTMLElement | null): void;
  setWorkbookStatus(value: WorkbookStatus | null): void;
  /**
   * Whether the assistant is open, followed without a new context value (a tool screen's frame under 64rem counts it
   * among its sheets), and how the frame folds it, the focus left where it is.
   */
  subscribeOpen?(listener: () => void): () => void;
  isOpen?(): boolean;
  fold?(): void;
  /** A browser agent has prepared a simulation. Reveal the card without taking keyboard focus. */
  showPricingProposal?(versionId: string): void;
  /** Opens the assistant on the analysis of the workbook the import page holds. */
  openWorkbook(): void;
};
export const AssistantDockContext = createContext<DockContext | null>(null);

export function useDashboardAssistant() {
  return useContext(AssistantDockContext);
}

/** A late cleanup from the previous page must leave its replacement registered. */
export function usePageRegistration<T extends { pathname: string }>(pathname: string) {
  const [active, setActive] = useState<T | null>(null);
  const register = useCallback((value: T) => {
    setActive(value);
    return () => setActive(current => current === value ? null : current);
  }, []);
  return [active?.pathname === pathname ? active : null, register] as const;
}

export function useAssistantScreen(scope: AssistantScope | null) {
  const register = useDashboardAssistant()?.register;
  const pathname = usePathname();
  const serialized = scope ? JSON.stringify(scope) : null;
  useEffect(() => {
    if (!register || !serialized) return;
    return register({ pathname, scope: JSON.parse(serialized) as AssistantScope });
  }, [register, serialized, pathname]);
}
