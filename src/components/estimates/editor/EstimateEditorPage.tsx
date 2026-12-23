"use client";

import { estimateEditorRights } from "@/lib/estimates/editor-rights";
import { preliminaryOffer } from "@/lib/estimates/preliminary";
import { readEstimateV3TotalsRecap } from "@/lib/estimates/v3-editor";
import dynamic from "next/dynamic";
import Link from "next/link";
import { PasteProposalContext, ExclusionsProposalContext, type PasteProposal, type ExclusionsProposal } from "./proposal-context";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { EstimateChecklist } from "@/components/estimates/EstimateChecklist";
import { EstimateEditorSkeleton } from "@/components/estimates/EstimateEditorSkeleton";
import { EstimateSaveLabel } from "@/components/estimates/context/EstimateEditorContext";
import { EstimateEditorTable } from "@/components/estimates/EstimateEditorTable";
import { EstimateSettingsSummaryBar } from "@/components/estimates/EstimateSettingsSummaryBar";
import {
  EstimateLineFocusContext, EstimateLinesToPriceContext, GridSelectionContext, findDesktopEstimateRow, type GridSelection, type LineFocus, type LinesToPrice,
} from "@/components/estimates/editor/estimate-line-focus-context";
import { EstimateSendBlockers } from "@/components/estimates/EstimateSendBlockers";
import { EstimateEditorAlerts } from "@/components/estimates/editor/EstimateEditorAlerts";
import { EstimateEditorHistoryFeedback } from "@/components/estimates/editor/EstimateEditorHistoryFeedback";
import { editorHasPendingChanges, editorIsWritable } from "./editor-write-state";
import { EstimateEditorToolbar } from "@/components/estimates/editor/EstimateEditorToolbar";
import { EstimateV3GridProvider } from "@/components/estimates/v3/V3LineCells";
import { EmptyState } from "@/components/layout/empty-state";
import { Button, buttonVariants } from "@/components/ui/button";
import { useUserContext } from "@/lib/auth/user-context";
import type { SettingsSection } from "@/lib/estimates/editor-settings-state";
import { useEstimateEditorActivityController } from "@/hooks/useEstimateEditorActivityController";
import { useEstimateEditorHistoryController } from "@/hooks/useEstimateEditorHistoryController";
import { essentialColumns, GridColumnContext, type PublishedColumns } from "./grid-column-context";
import { GridOfferCacheContext, RetainOfferContext, type GridOfferCache, type ComparableLineRef, type RetainOfferRef } from "./selected-grid-offer";
import { EstimatePricingRound } from "./EstimatePricingRound";
import { useEstimateEditorState } from "@/hooks/useEstimateEditorState";
import { useDashboardAssistant, useAssistantScreen } from "@/components/assistant/dock-context";
import { CircleXIcon, FileSearchIcon } from "lucide-react";

const backToAffairesLink = (
  <Link
    href="/dashboard/affaires"
    className={buttonVariants({ variant: "outline", size: "lg" })}
  >
    Retour aux affaires
  </Link>
);

type EstimateEditorPageProps = {
  canReviewStudy?: boolean;
  canReadSendControl?: boolean;
  webMcpEnabled?: boolean;
  versionId: string;
  focusItemId?: string | null;
  autoOpenVersionZero?: boolean;
  autoOpenStructureDraft?: boolean;
  autoOpenSettingsSection?: SettingsSection | null;
};

// Dialogs and the settings drawer only open on demand: they load after hydration instead of
// weighing on the editor's initial bundle (performance budget in config/performance-budgets.json).
const ReviewDialog = dynamic(() => import("../review/ReviewDialog").then(module => module.ReviewDialog), { ssr: false });
const BeforeSendReview = dynamic(() => import("../review/BeforeSendReview").then(module => module.BeforeSendReview), { ssr: false });
const ReviewTools = dynamic(() => import("../review/ReviewTools").then(module => module.ReviewTools), { ssr: false });
const EstimatePageTools = dynamic(() => import("./EstimatePageTools").then(module => module.EstimatePageTools), { ssr: false });
const VersionZeroDraftDialog = dynamic(
  () =>
    import("@/components/estimates/VersionZeroDraftDialog").then((module) => ({
      default: module.VersionZeroDraftDialog,
    })),
  { ssr: false, loading: () => null }
);
const BulkSuggestDialog = dynamic(
  () =>
    import("@/components/estimates/BulkSuggestDialog").then((module) => ({
      default: module.BulkSuggestDialog,
    })),
  { ssr: false, loading: () => null }
);
const GeneratedOuvrageDialog = dynamic(
  () =>
    import("@/components/estimates/GeneratedOuvrageDialog").then((module) => ({
      default: module.GeneratedOuvrageDialog,
    })),
  { ssr: false, loading: () => null }
);
const EstimateStructureDraftDialog = dynamic(
  () =>
    import("@/components/estimates/EstimateStructureDraftDialog").then((module) => ({
      default: module.EstimateStructureDraftDialog,
    })),
  { ssr: false, loading: () => null }
);
const ImportFromEstimateDialog = dynamic(
  () =>
    import("@/components/estimates/ImportFromEstimateDialog").then((module) => ({
      default: module.ImportFromEstimateDialog,
    })),
  { ssr: false, loading: () => null }
);
const PriceReuseDialog = dynamic(
  () =>
    import("@/components/estimates/PriceReuseDialog").then((module) => ({
      default: module.PriceReuseDialog,
    })),
  { ssr: false, loading: () => null }
);
const PriceProposalDialog = dynamic(
  () => import("@/components/estimates/PriceProposalDialog").then((module) => ({ default: module.PriceProposalDialog })),
  { ssr: false, loading: () => null }
);
const EstimateSendGatingDialog = dynamic(
  () =>
    import("@/components/estimates/EstimateSendGatingDialog").then((module) => ({
      default: module.EstimateSendGatingDialog,
    })),
  { ssr: false, loading: () => null }
);
const SupplierPreselectionDialog = dynamic(
  () =>
    import("@/components/estimates/SupplierPreselectionDialog").then((module) => ({
      default: module.SupplierPreselectionDialog,
    })),
  { ssr: false, loading: () => null }
);
const EstimateEditorDrawer = dynamic(
  () =>
    import("@/components/estimates/editor/EstimateEditorDrawer").then((module) => ({
      default: module.EstimateEditorDrawer,
    })),
  { ssr: false, loading: () => null }
);

const MemoizedEstimateEditorAlerts = memo(EstimateEditorAlerts);
const MemoizedEstimateEditorDrawer = memo(EstimateEditorDrawer);
const MemoizedEstimateEditorTable = memo(EstimateEditorTable);

const COMPACT_EDITOR_LIST = '[data-testid="estimate-mobile-list"][data-mobile-view="compact"]';

type LineTarget = { versionId: string; itemId: string; focusAtOpening: number | null };

function findEditorRow(itemId: string) {
  const compactList = document.querySelector(COMPACT_EDITOR_LIST);
  return compactList
    ? compactList.querySelector<HTMLElement>(`[data-estimate-mobile-item-id="${CSS.escape(itemId)}"]`)
    : findDesktopEstimateRow(itemId);
}

function focusEditorRow(row: HTMLElement) {
  if (row.tabIndex < 0) row.tabIndex = -1;
  row.focus({ preventScroll: true });
}

export function EstimateEditorPage({
  versionId,
  canReadSendControl = false,
  canReviewStudy = canReadSendControl,
  webMcpEnabled = false,
  focusItemId = null,
  autoOpenVersionZero = false,
  autoOpenStructureDraft = false,
  autoOpenSettingsSection = null,
}: EstimateEditorPageProps) {
  const assistant = useDashboardAssistant();
  const { profile } = useUserContext();
  const [historyError, setHistoryError] = useState<{
    message: string;
    key: number;
  } | null>(null);
  const historyErrorSequenceRef = useRef(0);
  const reportHistoryError = useCallback((message: string | null) => {
    if (message === null) {
      setHistoryError(null);
      return;
    }
    historyErrorSequenceRef.current += 1;
    setHistoryError({ message, key: historyErrorSequenceRef.current });
  }, []);
  const historyController = useEstimateEditorHistoryController({
    scopeKey: `${profile?.id?.toLowerCase() ?? ""}:${profile?.tenant_id?.toLowerCase() ?? ""}:${versionId.toLowerCase()}`,
    reportError: reportHistoryError,
  });
  const activityController = useEstimateEditorActivityController({
    actorId: profile?.id ?? null,
    tenantId: profile?.tenant_id ?? null,
    routeVersionId: versionId,
    isAdmin: estimateEditorRights(profile).canReadJournal,
  });
  const model = useEstimateEditorState({
    versionId,
    focusItemId,
    autoOpenVersionZero,
    autoOpenStructureDraft,
    autoOpenSettingsSection,
    historyController,
    activityController,
    externalActionError: historyError,
  });
  const readyMeta = model.meta.kind === "ready" ? model.meta : null;
  const alertsProps = readyMeta?.alertsProps ?? null;
  const sendBlockersProps = readyMeta?.sendBlockersProps ?? null;
  const toolbarProps = readyMeta?.toolbarProps ?? null;
  const summaryBarProps = readyMeta?.summaryBarProps ?? null;
  const projectId = readyMeta?.projectId ?? null;
  useAssistantScreen(projectId ? { projectId, screen: { screen: "estimate_editor", versionId } } : null);
  const editorTableProps = readyMeta?.editorTableProps ?? null;
  const [review, setReview] = useState<string | null>(null);
  const [beforeSend, setBeforeSend] = useState<{ scope: string; open: boolean } | null>(null);
  const [studyConsultation, setStudyConsultation] = useState<{ scope: string; lines: string[] }>();
  const reviewAllowed = canReviewStudy && readyMeta?.v3Grid && toolbarProps?.status === "draft";
  const reviewToken = reviewAllowed && !editorHasPendingChanges(readyMeta) && !historyController.state.isExecuting &&
    historyController.state.feedback?.kind !== "pending" && !historyController.state.recovery &&
    toolbarProps.autoSaveStatus !== "error" && toolbarProps.autoSaveStatus !== "offline" ? readyMeta.getVersionToken() : null;
  const reviewScope = [profile?.tenant_id, profile?.id, projectId, versionId].join("/");
  const reviewKey = reviewToken && projectId ? reviewScope + "/" + reviewToken : null;
  const openBeforeSend = () => setBeforeSend({ scope: reviewScope, open: true });
  const proposalKey = canReadSendControl && reviewAllowed && projectId && editorIsWritable(readyMeta, profile?.tenant_role) &&
    readyMeta.getVersionToken() && toolbarProps.autoSaveStatus !== "error" && toolbarProps.autoSaveStatus !== "offline" &&
    !historyController.state.isExecuting && !historyController.state.recovery
    ? [profile?.tenant_id, profile?.id, projectId, versionId, readyMeta.getVersionToken()].join("/") : null;
  const liveReview = useRef<string | null>(null);
  useLayoutEffect(() => {
    liveReview.current = proposalKey;
    return () => { liveReview.current = null; };
  }, [proposalKey]);
  const pasteProposal = useRef<PasteProposal | null>(null);
  const [exclusions, setExclusions] = useState<ExclusionsProposal | null>(null);
  const gridColumns = useRef<PublishedColumns>(essentialColumns);
  const comparableLine = useRef<ComparableLineRef["current"]>(null);
  const offerCache = useRef<GridOfferCache>({});
  const retainOffer = useRef<RetainOfferRef["current"]>(null);
  const gridSelection = useRef<GridSelection | null>(null);
  const lineFocus = useRef<LineFocus | null>(null);
  const linesToPrice = useRef<LinesToPrice | null>(null);
  // A line can arrive after a link or a virtual scroll. A newer Ctrl+J keeps the keyboard,
  // even when the assistant was already open at the time of the link.
  const { isOpen, subscribeOpen } = assistant ?? {};
  const assistantOpenings = useRef(0);
  useEffect(() => subscribeOpen?.(() => {
    if (isOpen?.()) assistantOpenings.current += 1;
  }), [isOpen, subscribeOpen]);
  const lineTarget = useCallback((itemId: string, focus = true): LineTarget => ({
    versionId, itemId, focusAtOpening: focus ? assistantOpenings.current : null,
  }), [versionId]);
  const [scrollFocusTarget, setScrollFocusTarget] = useState<LineTarget | null>(null);
  const scrollFocusItemId = scrollFocusTarget?.versionId === versionId ? scrollFocusTarget.itemId : null;
  const editorItems = editorTableProps?.items;
  const isEditorReadOnly = editorTableProps?.isReadOnly ?? false;
  /** Shows a line; `focus: false` (the pricing round moved by an answer, TI-746) keeps the keyboard where it is. */
  const showLineWith = useCallback((itemId: string, focus: boolean) => {
    // The compact list and read-only grid do not use spreadsheet navigation.
    if (isEditorReadOnly || document.querySelector(COMPACT_EDITOR_LIST)) {
      if (!editorItems?.some((item) => item.id === itemId && item.item_type === "line")) return false;
      setScrollFocusTarget(lineTarget(itemId, focus));
      return true;
    }
    return lineFocus.current?.(itemId, { focus }) ?? false;
  }, [editorItems, isEditorReadOnly, lineTarget]);
  const showLine = useCallback((itemId: string) => showLineWith(itemId, true), [showLineWith]);
  const showRoundLine = useCallback((itemId: string, options?: { focus?: boolean }) => showLineWith(itemId, options?.focus !== false), [showLineWith]);
  const showLinesToPrice = useCallback((options: { focus: boolean }) => linesToPrice.current?.(options), []);
  const link = useRef<(LineTarget & { handled: boolean }) | null>(null);
  const { scrollToItem } = model.actions;
  useEffect(() => {
    if (!focusItemId) {
      link.current = null;
      return;
    }
    if (link.current?.versionId !== versionId || link.current.itemId !== focusItemId) {
      link.current = { ...lineTarget(focusItemId), handled: false };
    }
    if (link.current.handled) return;
    const target = editorItems?.find((item) => item.id === focusItemId);
    if (!target) return;

    if (target.item_type === "section") scrollToItem(target.id);
    else if (!showLineWith(target.id, link.current.focusAtOpening === assistantOpenings.current)) return;

    link.current.handled = true;
  }, [editorItems, focusItemId, lineTarget, scrollToItem, showLineWith, versionId]);

  const afterDialog = useRef<{ versionId: string; itemId: string } | null>(null);
  const isSendDialogOpen = readyMeta?.sendGatingDialogProps.isOpen ?? false;
  const closeSendDialog = readyMeta?.sendGatingDialogProps.onClose;
  const showLineFromDialog = useCallback((itemId: string) => {
    if (!lineFocus.current || !closeSendDialog) return false;
    afterDialog.current = { versionId, itemId };
    closeSendDialog();
    return true;
  }, [closeSendDialog, versionId]);
  useEffect(() => {
    if (isSendDialogOpen) return;
    const target = afterDialog.current;
    afterDialog.current = null;
    if (target?.versionId === versionId) showLine(target.itemId);
  }, [isSendDialogOpen, showLine, versionId]);
  const checklistProps = readyMeta?.checklistProps ?? null;
  const { feedback: historyFeedback, recovery: historyRecovery } = historyController.state;
  const historyActionFocusRef = useRef<{ versionId: string; element: HTMLElement } | null>(null);
  const runHistoryAction = useCallback((direction: "undo" | "redo") => {
    const element = document.activeElement;
    historyActionFocusRef.current = element instanceof HTMLElement && element !== document.body
      ? { versionId, element }
      : null;
    return historyController.actions[direction]();
  }, [historyController.actions, versionId]);
  const undoHistory = useCallback(() => runHistoryAction("undo"), [runHistoryAction]);
  const redoHistory = useCallback(() => runHistoryAction("redo"), [runHistoryAction]);
  useLayoutEffect(() => {
    if (historyController.state.isExecuting) return;
    const target = historyActionFocusRef.current;
    historyActionFocusRef.current = null;
    if (target?.versionId === versionId && target.element.isConnected &&
        !target.element.matches(":disabled") && document.activeElement === document.body) {
      target.element.focus({ preventScroll: true });
    }
  }, [historyController.state.isExecuting, versionId]);
  const locateHistoryItem = useCallback(() => {
    if (!historyRecovery?.itemId) return;
    const row = findEditorRow(historyRecovery.itemId);
    const rect = row?.getBoundingClientRect();
    if (row && rect && rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight) {
      focusEditorRow(row);
      return;
    }
    setScrollFocusTarget(lineTarget(historyRecovery.itemId));
  }, [historyRecovery, lineTarget]);
  const handleScrollFocus = useCallback(() => {
    if (!scrollFocusItemId || !scrollFocusTarget) return;
    const row = findEditorRow(scrollFocusItemId);
    if (row && scrollFocusTarget.focusAtOpening === assistantOpenings.current) focusEditorRow(row);
    setScrollFocusTarget(null);
  }, [scrollFocusItemId, scrollFocusTarget]);
  const drawerProps = readyMeta?.drawerProps ?? null;
  const missingSupplyCostCount = summaryBarProps?.missingSupplyCostCount;
  const v3Grid = readyMeta?.v3Grid ?? null;
  const onOpenSettings = summaryBarProps?.onOpenSettings;
  const onOpenVersionZero = toolbarProps?.isVersionZeroActionDisabled ? undefined : toolbarProps?.onOpenVersionZeroDialog;
  const alertsRegion = useMemo(
    () =>
      alertsProps ? (
        <div data-testid="estimate-editor-alerts-region">
          <MemoizedEstimateEditorAlerts {...alertsProps} />
        </div>
      ) : null,
    [alertsProps]
  );
  const { preliminary } = preliminaryOffer(
    (drawerProps?.v3Settings?.draft ?? drawerProps?.settings)?.exclusions
  );
  const ribbonHeader = useMemo(
    () =>
      toolbarProps && summaryBarProps ? (
        <EstimateEditorToolbar
          {...toolbarProps}
          preliminary={preliminary}
          sendBlockers={sendBlockersProps ? (
            <EstimateSendBlockers
              {...sendBlockersProps}
              versionId={versionId}
              versionStatus="draft"
              projectId={projectId}
              onShowLine={showLine}
              onOpenSettings={onOpenSettings}
              onOpenVersionZero={onOpenVersionZero}
              showForceNote
              collapsible
            />
          ) : null}
          onStudy={reviewAllowed ? () => setBeforeSend({ scope: reviewScope, open: true }) : undefined}
          onReview={canReadSendControl && reviewAllowed ? () => setReview(reviewKey) : undefined}
          reviewDisabled={!reviewKey}
          {...(toolbarProps.autoSaveStatus !== "error" && toolbarProps.autoSaveStatus !== "offline" && historyFeedback?.kind === "pending" ? {
            autoSaveStatus: "saving" as const,
            autoSaveStatusLabel: historyFeedback.message,
            autoSaveStatusClassName: "status-badge status-sent",
          } : toolbarProps.autoSaveStatus !== "error" && toolbarProps.autoSaveStatus !== "offline" && historyRecovery ? {
            autoSaveStatus: "error" as const,
            autoSaveStatusLabel: "Position à vérifier",
            autoSaveStatusClassName: "status-badge status-canceled",
          } : {})}
          projectId={projectId}
        />
      ) : null,
    [sendBlockersProps, versionId, showLine, onOpenSettings, onOpenVersionZero, historyFeedback, historyRecovery, preliminary, projectId, summaryBarProps, toolbarProps, reviewAllowed, reviewKey, reviewScope, canReadSendControl]
  );
  // Les totaux de la version sont lus au pied du tableau, là où ses colonnes s'additionnent.
  const totalsFooter = useMemo(
    () =>
      summaryBarProps ? (
        <div data-testid="estimate-editor-summary-bar">
          <EstimateSettingsSummaryBar {...summaryBarProps} />
        </div>
      ) : null,
    [summaryBarProps]
  );
  const v3Summary = summaryBarProps?.v3Summary;
  const mobileTotals = useMemo(() => (v3Summary ? readEstimateV3TotalsRecap(v3Summary) : undefined), [v3Summary]);
  const checklist = useMemo(
    () => (checklistProps ? (
      <EstimateChecklist {...checklistProps} viewer={profile?.tenant_id ? reviewScope : undefined} onShowLine={showLine}
        onOpenSettings={onOpenSettings} onOpenVersionZero={onOpenVersionZero} />
    ) : null),
    [checklistProps, profile?.tenant_id, reviewScope, showLine, onOpenSettings, onOpenVersionZero]
  );
  const flushDraftSaveRef = useRef(model.actions.flushDraftSave);
  useLayoutEffect(() => {
    flushDraftSaveRef.current = model.actions.flushDraftSave;
  }, [model.actions.flushDraftSave]);
  const handleFlushDraftSave = useCallback(() => {
    flushDraftSaveRef.current();
  }, []);
  // Lot 2, sous-lot 2.6 : une v3 fournit à la grille les lignes de son moteur (cellules v3).
  const tableRegion = useMemo(
    () =>
      editorTableProps ? (
        <EstimateV3GridProvider value={v3Grid}>
          <div data-testid="estimate-editor-table-region">
            <MemoizedEstimateEditorTable
              {...editorTableProps}
              comparableLine={comparableLine}
              headerRight={checklist}
              onUndo={undoHistory}
              onRedo={redoHistory}
              onFlushDraftSave={handleFlushDraftSave}
              reviewLines={studyConsultation?.scope === reviewScope ? studyConsultation.lines : undefined}
              closeReviewConsultation={() => setStudyConsultation(undefined)}
              onFocusLine={showLine}
              scrollToItemId={scrollFocusItemId ?? editorTableProps.scrollToItemId}
              revealScrollTarget={Boolean(scrollFocusItemId)}
              onScrollToItemHandled={scrollFocusItemId ? handleScrollFocus : editorTableProps.onScrollToItemHandled}
              ribbonHeaderNode={ribbonHeader}
              ribbonAlertsNode={alertsRegion}
              totalsFooterNode={totalsFooter}
              mobileTotals={mobileTotals}
            />
          </div>
        </EstimateV3GridProvider>
      ) : null,
    [alertsRegion, checklist, editorTableProps, handleFlushDraftSave, handleScrollFocus, scrollFocusItemId, redoHistory, ribbonHeader, showLine, totalsFooter, mobileTotals, undoHistory, v3Grid, studyConsultation, reviewScope]
  );
  useLayoutEffect(() => {
    if (!exclusions) return;
    if (!readyMeta?.drawerProps.isOpen || !exclusions.session.valid()) {
      exclusions.session.finish();
      setExclusions(null);
      return;
    }
    const clear = () => setExclusions(null);
    exclusions.session.signal.addEventListener("abort", clear);
    return () => exclusions.session.signal.removeEventListener("abort", clear);
  }, [readyMeta?.drawerProps.isOpen, exclusions, versionId, proposalKey]);

  const drawerRegion = useMemo(
    () =>
      drawerProps ? (
        <div data-testid="estimate-editor-drawer-region">
          {drawerProps.isOpen ? <MemoizedEstimateEditorDrawer {...drawerProps} missingSupplyCostCount={missingSupplyCostCount} /> : null}
        </div>
      ) : null,
    [drawerProps, missingSupplyCostCount]
  );

  if (model.meta.kind === "missing-version") {
    return (
      <div className="animate-fade-in">
        <EmptyState
          headingLevel={1}
          icon={<FileSearchIcon />}
          title="Version introuvable"
          description="Ce lien ne correspond à aucune version de chiffrage. Ouvrez le chiffrage depuis son affaire."
          action={backToAffairesLink}
        />
      </div>
    );
  }

  if (model.meta.kind === "loading") {
    return <EstimateEditorSkeleton />;
  }

  if (model.meta.kind === "error") {
    return (
      <div className="animate-fade-in">
        <EmptyState
          headingLevel={1}
          icon={<CircleXIcon />}
          title="Impossible d’ouvrir le chiffrage"
          description={<span role="alert">{model.meta.message}</span>}
          action={
            <>
              <Button
                type="button"
                variant="primary"
                size="lg"
                onClick={() => window.location.reload()}
              >
                Recharger la page
              </Button>
              {backToAffairesLink}
            </>
          }
        />
      </div>
    );
  }

  if (!readyMeta) {
    return null;
  }

  return (
    <div className="estimate-editor-workspace animate-fade-in" data-testid="estimate-editor-page">
      {reviewAllowed && canReadSendControl && projectId && webMcpEnabled &&
        <ReviewTools key={[profile?.id, profile?.tenant_id, versionId, projectId].join("/")} projectId={projectId} versionId={versionId} token={reviewToken} />}
      {reviewAllowed && projectId && profile?.tenant_id && beforeSend?.scope === reviewScope &&
        <BeforeSendReview key={reviewScope} projectId={projectId} versionId={versionId} token={reviewToken}
          owner={{ userId: profile.id, tenantId: profile.tenant_id }}
          canAskAssistant={canReadSendControl}
          explore={canReadSendControl ? () => setReview(reviewKey) : undefined}
          consult={editorIsWritable(readyMeta, profile.tenant_role) ? lines => setStudyConsultation({ scope: reviewScope, lines }) : undefined}
          open={beforeSend.open} items={readyMeta.editorTableProps.items} prepareAssistant={assistant?.prepareBeforeSend}
          close={() => setBeforeSend({ scope: reviewScope, open: false })} focus={showLine} />}
      {reviewToken && projectId && review && review === reviewKey &&
        <ReviewDialog key={reviewKey} projectId={projectId} versionId={versionId} token={reviewToken}
          beforeSend={profile?.tenant_id ? openBeforeSend : undefined}
          lines={readyMeta.editorTableProps.items.filter(item => item.item_type === "line").map(item => ({ id: item.id, title: item.title }))}
          close={() => setReview(null)} focus={id => { setReview(null); showLine(id); }}
          prepare={proposalKey === reviewKey && !readyMeta.drawerProps.isOpen && !exclusions ? text => {
            if (liveReview.current !== reviewKey || readyMeta.getVersionToken() !== reviewToken) return;
            const controller = new AbortController();
            setExclusions({ text, session: {
              token: reviewToken, signal: controller.signal, finish: () => controller.abort(),
              valid: () => !controller.signal.aborted && liveReview.current === reviewKey && readyMeta.getVersionToken() === reviewToken,
            } });
            setReview(null);
            readyMeta.summaryBarProps.onOpenSettings("exclusions");
          } : undefined}
          settings={() => { setReview(null); readyMeta.summaryBarProps.onOpenSettings("exclusions"); }} />}
      {(webMcpEnabled || (assistant && canReadSendControl)) && <EstimatePageTools comparableLine={comparableLine} gridSelection={gridSelection} onlySendControl={!webMcpEnabled} canReadSendControl={canReadSendControl} role={profile?.tenant_role} pasteProposal={pasteProposal} proposeExclusions={setExclusions} gridColumns={gridColumns} offerCache={offerCache} meta={readyMeta} versionId={versionId} showLine={showLine} />}
      {/* The pricing round reads the comparator's offers: the same owner-or-admin read (canReadSendControl). */}
      {canReadSendControl && (webMcpEnabled || assistant) && <EstimatePricingRound meta={readyMeta} versionId={versionId} role={profile?.tenant_role}
        retainOffer={retainOffer} showLine={showRoundLine} showLinesToPrice={showLinesToPrice} webMcpEnabled={webMcpEnabled} />}
      <EstimateLineFocusContext value={lineFocus}><EstimateLinesToPriceContext value={linesToPrice}>
        <GridSelectionContext value={webMcpEnabled ? gridSelection : null}>
          <GridColumnContext value={webMcpEnabled ? gridColumns : null}>
            <GridOfferCacheContext value={webMcpEnabled ? offerCache : null}><RetainOfferContext value={retainOffer}><PasteProposalContext value={pasteProposal}>
              <EstimateSaveLabel value={toolbarProps?.autoSaveStatusLabel ?? ""}>{tableRegion}</EstimateSaveLabel>
            </PasteProposalContext></RetainOfferContext></GridOfferCacheContext>
          </GridColumnContext>
        </GridSelectionContext>
      </EstimateLinesToPriceContext></EstimateLineFocusContext>
      <EstimateEditorHistoryFeedback
        feedback={historyFeedback}
        recovery={historyRecovery}
        canRetry={readyMeta.canRetryHistoryRecovery && !historyController.state.isExecuting}
        onRetry={undoHistory}
        onLocate={locateHistoryItem}
        onDismiss={historyController.actions.dismissNotice}
      />

      <ExclusionsProposalContext value={exclusions}>{drawerRegion}</ExclusionsProposalContext>
      <div data-testid="estimate-editor-bulk-suggest-dialog-region">
        {readyMeta.bulkSuggestDialogProps.isOpen ? (
          <BulkSuggestDialog {...readyMeta.bulkSuggestDialogProps} />
        ) : null}
      </div>
      <div data-testid="estimate-editor-supplier-preselection-dialog-region">
        {readyMeta.supplierPreselectionDialogProps.isOpen ? (
          <SupplierPreselectionDialog {...readyMeta.supplierPreselectionDialogProps} />
        ) : null}
      </div>
      {readyMeta.importFromEstimateDialogProps ? (
        <div data-testid="estimate-editor-import-from-estimate-dialog-region">
          <ImportFromEstimateDialog {...readyMeta.importFromEstimateDialogProps} />
        </div>
      ) : null}
      {readyMeta.priceReuseDialogProps ? (
        <div data-testid="estimate-editor-price-reuse-dialog-region">
          <PriceReuseDialog {...readyMeta.priceReuseDialogProps} />
        </div>
      ) : null}
      {readyMeta.priceProposalDialogProps ? (
        <div data-testid="estimate-editor-price-proposal-dialog-region">
          <PriceProposalDialog {...readyMeta.priceProposalDialogProps} />
        </div>
      ) : null}
      {readyMeta.estimateStructureDraftDialogProps ? (
        <div data-testid="estimate-editor-structure-draft-dialog-region">
          <EstimateStructureDraftDialog
            {...readyMeta.estimateStructureDraftDialogProps}
          />
        </div>
      ) : null}
      {readyMeta.generatedOuvrageDialogProps ? (
        <div data-testid="estimate-editor-generated-ouvrage-dialog-region">
          <GeneratedOuvrageDialog
            {...readyMeta.generatedOuvrageDialogProps}
          />
        </div>
      ) : null}
      {readyMeta.versionZeroDraftDialogProps ? (
        <div data-testid="estimate-editor-version-zero-dialog-region">
          <VersionZeroDraftDialog {...readyMeta.versionZeroDraftDialogProps} />
        </div>
      ) : null}
      <div data-testid="estimate-editor-send-gating-dialog-region">
        {readyMeta.sendGatingDialogProps.isOpen ? (
          <EstimateSendGatingDialog {...readyMeta.sendGatingDialogProps} onShowLine={showLineFromDialog}
            onOpenSettings={onOpenSettings} onOpenVersionZero={onOpenVersionZero}
            onBeforeGeneratePdf={toolbarProps?.onBeforeGeneratePdf} onPdfPrepared={toolbarProps?.onPdfPrepared}
            onPdfReady={toolbarProps?.onPdfReady}
            onReviewBeforeSend={reviewAllowed && projectId && profile?.tenant_id ? openBeforeSend : undefined} reviewDisabled={!reviewKey} />
        ) : null}
      </div>
    </div>
  );
}
