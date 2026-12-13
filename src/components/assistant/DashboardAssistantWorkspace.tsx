"use client";

import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft, ArrowUpRight, Sparkles } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

import { AssistantAiSettingsProvider, useAssistantAiSettings } from "@/components/ai/AssistantAiSettings";
import { readAssistantCctpFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { Button } from "@/components/ui/button";
import { useIsApplePlatform } from "@/hooks/useIsApplePlatform";
import { useIsNarrowViewport } from "@/hooks/useIsTablet";
import { useIsHydrated } from "@/hooks/useIsHydrated";
import { useKeyboardInset } from "@/hooks/useKeyboardInset";
import { isToolWorkspaceRoute } from "@/lib/navigation/dashboard-navigation-mode";
import { cn } from "@/lib/utils";
import { registerAssistantOpener } from "@/lib/assistant/assistant-opener";
import { isAssistantShortcut, modalDialogOpen } from "@/lib/assistant/dock-presentation";
import { assistantPageForPath } from "@/lib/assistant/page-context";
import { assistantContextForPath, type AssistantSessionContext, type WorkbookSnapshot } from "@/lib/assistant/session-context";
import {
  assistantWorkflowScope, type AssistantCctpReview as CctpWorkflow, type AssistantMaterialCorrection, type AssistantMaterialDraftBlocked,
  type AssistantMaterialDraftView, type AssistantWorkflow,
} from "@/lib/assistant/workflow-contract";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

import { AssistantBusinessActions, type BusinessActionsHandle } from "./AssistantBusinessActions";
import { assistantPageWebMcpTools } from "./assistant-page-webmcp";
import { useAssistantWorkflowWebMcpTools } from "./assistant-workflow-webmcp";
import { ASSISTANT_ANSWER_WAITING, AssistantEntry, AssistantStatusEntry } from "./AssistantEntry";
import { usePageBottomRoom } from "./page-bottom-room";
import { AssistantInteractionContext } from "./interaction-context";
import type { MaterialDraftMemory } from "./AssistantMaterialDraft";
import { applyMaterialCorrection, draftView, initialKeptDraft, type KeptDraft } from "./material-draft-form";
import { materialReceiptKey, rememberedAttempt } from "./material-draft-receipt";
import { runTakeoffWorkflow } from "./takeoff-review-state";
import { runPricingRoundWorkflow } from "./pricing-round-state";
import {
  AssistantDockContext, type Registration, type RegisteredEstimateSelection, type RegisteredEstimateTools,
  type RegisteredCountSymbolPage, type RegisteredItemTemplatePage, type RegisteredPricingRound, type RegisteredRoomOutlinePage, type RegisteredPipePage,
  type RegisteredSurfaceDeductionPage, type RegisteredTakeoffReview, type WorkbookStatus,
} from "./dock-context";
import shellStyles from "../DashboardShell.module.css";

const WORKBOOK_PATH = "/dashboard/products/import-workbook";
const MATERIAL_PENDING_NOTICE = "Votre nouvelle demande n’a pas été ouverte : un enregistrement précédent attend. Retrouvez la demande ou abandonnez l’enregistrement d’abord.";
const AssistantConversation = dynamic(() => import("./AssistantConversation"), { ssr: false });
const AssistantCctpReview = dynamic(() => import("./AssistantCctpReview"), { ssr: false });
const AssistantMaterialDraft = dynamic(() => import("./AssistantMaterialDraft"), { ssr: false });

/** Whether a control can take the focus back: in the page, and neither hidden nor laid out of sight by a stylesheet. */
function onScreen(control: HTMLElement | null): control is HTMLElement {
  return control !== null && control.isConnected && control.closest("[hidden]") === null
    && (typeof control.checkVisibility !== "function" || control.checkVisibility());
}

export default function DashboardAssistantWorkspace({ userId, tenantId, children, webMcp = false }: {
  userId: string; tenantId: string; webMcp?: boolean; children: ReactNode;
}) {
  return (
    <AssistantAiSettingsProvider userId={userId} tenantId={tenantId}>
      <DashboardAssistant userId={userId} tenantId={tenantId} webMcp={webMcp}>{children}</DashboardAssistant>
    </AssistantAiSettingsProvider>
  );
}

function DashboardAssistant({ userId, tenantId, children, webMcp }: { userId: string; tenantId: string; children: ReactNode; webMcp: boolean }) {
  const business = useRef<BusinessActionsHandle>(null);
  const pathname = usePathname();
  const router = useRouter();
  const settings = useAssistantAiSettings();
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  // The workbook's controls take the conversation's place while the import page asks for them.
  const [workbookShown, setWorkbookShown] = useState(false);
  const [registration, setRegistration] = useState<Registration | null>(null);
  const [estimateSelection, setSelection] = useState<RegisteredEstimateSelection | null>(null);
  // A WebMCP read can finish after the grid reports a selection, before React renders it.
  const latestEstimateSelection = useRef<RegisteredEstimateSelection | null>(null);
  const setEstimateSelection = useCallback((value: RegisteredEstimateSelection) => {
    const current = latestEstimateSelection.current;
    if (current?.pathname === value.pathname && current.versionId === value.versionId &&
      current.lineId === value.lineId && current.label === value.label && current.selectedForWebMcp === value.selectedForWebMcp) return;
    latestEstimateSelection.current = value;
    setSelection(value);
  }, []);
  const selection = estimateSelection?.pathname === pathname ? estimateSelection : null;
  const getSelectedLine = useCallback(() => {
    const current = latestEstimateSelection.current;
    return current?.pathname === pathname && current.selectedForWebMcp ? current : null;
  }, [pathname]);
  const [estimateTools, setEstimateTools] = useState<RegisteredEstimateTools | null>(null);
  const registerEstimateTools = useCallback((value: RegisteredEstimateTools) => {
    setEstimateTools(value);
    return () => setEstimateTools((current) => current === value ? null : current);
  }, []);
  const tools = estimateTools?.pathname === pathname ? estimateTools : null;
  const [takeoffRegistration, setTakeoffReview] = useState<RegisteredTakeoffReview | null>(null);
  const registerTakeoffReview = useCallback((value: RegisteredTakeoffReview) => {
    setTakeoffReview(value);
    return () => setTakeoffReview((current) => current === value ? null : current);
  }, []);
  const takeoffReview = takeoffRegistration?.pathname === pathname ? takeoffRegistration.controller : null;
  const [pricingRegistration, setPricingRound] = useState<RegisteredPricingRound | null>(null);
  const registerPricingRound = useCallback((value: RegisteredPricingRound) => {
    setPricingRound(value);
    return () => setPricingRound((current) => current === value ? null : current);
  }, []);
  const pricingRound = pricingRegistration?.pathname === pathname ? pricingRegistration.controller : null;
  const [itemTemplateRegistration, setItemTemplatePage] = useState<RegisteredItemTemplatePage | null>(null);
  const registerItemTemplatePage = useCallback((value: RegisteredItemTemplatePage) => {
    setItemTemplatePage(value);
    return () => setItemTemplatePage((current) => current === value ? null : current);
  }, []);
  const itemTemplatePage = itemTemplateRegistration?.pathname === pathname ? itemTemplateRegistration : null;
  const itemTemplateEditor = useCallback(() => itemTemplatePage?.editor?.(), [itemTemplatePage]);
  const [pipeRegistration, setPipePage] = useState<RegisteredPipePage | null>(null);
  const registerPipePage = useCallback((value: RegisteredPipePage) => {
    setPipePage(value);
    return () => setPipePage(current => current === value ? null : current);
  }, []);
  const pipePage = pipeRegistration?.pathname === pathname ? pipeRegistration : null;
  const pipeSheet = useCallback(() => pipePage?.sheet, [pipePage]);
  const [roomOutlineRegistration, setRoomOutlinePage] = useState<RegisteredRoomOutlinePage | null>(null);
  const registerRoomOutlinePage = useCallback((value: RegisteredRoomOutlinePage) => {
    setRoomOutlinePage(value);
    return () => setRoomOutlinePage((current) => current === value ? null : current);
  }, []);
  const roomOutlinePage = roomOutlineRegistration?.pathname === pathname ? roomOutlineRegistration : null;
  const roomOutlineSheet = useCallback(() => roomOutlinePage?.sheet(), [roomOutlinePage]);
  const [surfaceDeductionRegistration, setSurfaceDeductionPage] = useState<RegisteredSurfaceDeductionPage | null>(null);
  const registerSurfaceDeductionPage = useCallback((value: RegisteredSurfaceDeductionPage) => {
    setSurfaceDeductionPage(value);
    return () => setSurfaceDeductionPage((current) => current === value ? null : current);
  }, []);
  const surfaceDeductionPage = surfaceDeductionRegistration?.pathname === pathname ? surfaceDeductionRegistration : null;
  const deductionSurface = useCallback(() => surfaceDeductionPage?.surface(), [surfaceDeductionPage]);
  const [countSymbolRegistration, setCountSymbolPage] = useState<RegisteredCountSymbolPage | null>(null);
  const registerCountSymbolPage = useCallback((value: RegisteredCountSymbolPage) => {
    setCountSymbolPage(value);
    return () => setCountSymbolPage((current) => current === value ? null : current);
  }, []);
  const countSymbolPage = countSymbolRegistration?.pathname === pathname ? countSymbolRegistration : null;
  const countSymbolSheet = useCallback(() => countSymbolPage?.sheet(), [countSymbolPage]);
  const isMac = useIsApplePlatform();
  const hydrated = useIsHydrated();
  const [workbookStatus, setWorkbookStatus] = useState<WorkbookStatus | null>(null);
  const [workbookControls, setWorkbookControls] = useState<HTMLDivElement | null>(null);
  const [shellTarget, setShellTarget] = useState<HTMLDivElement | null>(null);
  // The folded assistant's entry: in the status bar (AppStatusBar), or beside a tool screen's toolbar in « Plan seul ».
  const [statusTarget, setStatusTarget] = useState<HTMLDivElement | null>(null);
  // A tool screen's places: over its canvas for the dock, beside its toolbar for the entry (Workspace).
  const [workspacePlace, setWorkspacePlace] = useState<HTMLElement | null>(null);
  const [workspaceEntry, setWorkspaceEntry] = useState<HTMLElement | null>(null);
  const [laidOn, setLaidOn] = useState<HTMLElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const entry = useRef<HTMLButtonElement>(null);
  // The entry leaves the toolbar with the focus (« Plan seul » ends): the focus follows it to the status bar.
  const entryFocusMoves = useRef(false);
  const offerWorkspaceEntry = useCallback((value: HTMLElement | null) => {
    // The frame withdraws its place before the place leaves the page: the entry still holds the focus then.
    if (!value && entry.current !== null && entry.current === document.activeElement) entryFocusMoves.current = true;
    setWorkspaceEntry(value);
  }, []);
  const narrow = useIsNarrowViewport();
  // An answer ended while the assistant was folded: its entries carry a dot until it opens.
  const [answerWaiting, setAnswerWaiting] = useState(false);
  if (open && answerWaiting) setAnswerWaiting(false);
  const shownOpen = useRef(open);
  useEffect(() => { shownOpen.current = open; }, [open]);
  const answered = useCallback(() => { if (!shownOpen.current) setAnswerWaiting(true); }, []);
  // Where the focus goes back when the assistant folds: the control that opened it, the rail's by default.
  const opener = useRef<HTMLButtonElement | null>(null);
  const location = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const lastWorkbookUrl = useRef(WORKBOOK_PATH);

  const routeContext = useMemo(() => assistantContextForPath(pathname), [pathname]);
  const registered = registration?.pathname === pathname ? registration.scope : null;
  // What the page is about: its registration (the screen and its affaire), else its address. The label narrows it.
  const context: AssistantSessionContext = useMemo(() => registered ? { kind: "project", ...registered } : routeContext,
    [registered, routeContext]);
  const routePage = useMemo(() => assistantPageForPath(pathname), [pathname]);
  const onHome = routePage === "home";
  const onWorkbook = pathname === WORKBOOK_PATH;
  const workbookAvailable = onWorkbook && workbookStatus !== null;
  const canShow = !pathname.endsWith("/print") && pathname.startsWith("/dashboard");
  useWebMcpTools(canShow, assistantPageWebMcpTools);
  // The same rule as the server's: the open estimate, and the affaire whose material draft this page can open.
  const { versionId, materialProjectId } = assistantWorkflowScope(context, routePage);
  const workflowScope = useMemo(() => ({ pathname, userId, tenantId, versionId, materialProjectId }),
    [pathname, userId, tenantId, versionId, materialProjectId]);
  type Presentation = { scope: typeof workflowScope; id: string; workflow: AssistantWorkflow; notice?: string; saved?: boolean };
  /**
   * A material draft belongs to its affaire, for this member and this company: it follows them across the affaire's
   * pages that offer the dictation (TI-744). A CCTP review stays with its page.
   */
  const materialHere = useCallback((shown: Presentation | null) => shown?.workflow.kind === "material"
    && shown.scope.userId === workflowScope.userId && shown.scope.tenantId === workflowScope.tenantId
    && shown.workflow.projectId === workflowScope.materialProjectId, [workflowScope]);
  const presented = useRef<Presentation | null>(null);
  const [presentation, setPresentation] = useState<Presentation | null>(null);
  // What the page's material draft is (open, waiting, its lines) changes with the card: who follows it is told (TI-744).
  const materialListeners = useRef(new Set<() => void>());
  const notifyMaterial = useCallback(() => materialListeners.current.forEach((listener) => listener()), []);
  const subscribeMaterialDraft = useCallback((listener: () => void) => {
    materialListeners.current.add(listener);
    return () => { materialListeners.current.delete(listener); };
  }, []);
  const materialKept = useRef(new Map<string, unknown>());
  const materialMemories = useRef(new Map<string, MaterialDraftMemory & { publish(value: KeptDraft): void }>());
  /**
   * One memory per card, the same object for all its drawings: how a save ended, and a correction the page applied,
   * reach the card drawn now.
   */
  const materialMemory = useCallback((id: string) => {
    const known = materialMemories.current.get(id);
    if (known) return known;
    const listeners = new Set<() => void>();
    const publish = (value: KeptDraft) => {
      materialKept.current.set(id, value);
      listeners.forEach((listener) => listener());
      notifyMaterial();
    };
    const memory = {
      read: () => materialKept.current.get(id),
      write: (value: KeptDraft) => {
        materialKept.current.set(id, value);
        notifyMaterial();
      },
      settle: (outcome: Partial<KeptDraft>) => publish({ ...(materialKept.current.get(id) as KeptDraft), ...outcome }),
      publish,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
    materialMemories.current.set(id, memory);
    return memory;
  }, [notifyMaterial]);
  /**
   * A correction said or written to the assistant (TI-744): applied to the open draft of this affaire, all or nothing, by
   * `applyMaterialCorrection`, which also says on the card why nothing changed. Nothing is saved.
   */
  const correctMaterialDraft = useCallback((correction: AssistantMaterialCorrection) => {
    const shown = presented.current;
    if (shown?.workflow.kind !== "material" || !materialHere(shown) || correction.projectId !== shown.workflow.projectId) return false;
    const memory = materialMemory(shown.id);
    const waiting = rememberedAttempt(materialReceiptKey(workflowScope, shown.workflow.projectId), shown.workflow.projectId);
    // A card not drawn yet starts as it will be drawn, a card of recovery included: nothing recorded here undoes its save.
    const kept = (memory.read() as KeptDraft | undefined) ?? initialKeptDraft(shown.workflow, waiting);
    const pending = Boolean(waiting);
    const result = applyMaterialCorrection(kept, correction, {
      id: shown.id, projectId: shown.workflow.projectId, saved: Boolean(shown.saved), pending,
    });
    memory.publish(result.kept);
    setVisited(true);
    setOpen(true);
    return result.applied;
  }, [materialHere, materialMemory, workflowScope]);
  const showWorkflow = useCallback((workflow: AssistantWorkflow) => {
    if (window.location.pathname !== workflowScope.pathname) return false;
    if (workflow.kind === "material_correction") return correctMaterialDraft(workflow);
    // The takeoff page acts itself, in its own views: nothing is presented over it.
    if (workflow.kind === "takeoff") return runTakeoffWorkflow(takeoffReview, workflow);
    // The estimate editor's pricing round too: its card follows the page's round, and only the member applies.
    if (workflow.kind === "pricing_round") return workflow.versionId === workflowScope.versionId && runPricingRoundWorkflow(pricingRound, workflow);
    // The item templates' requests too: the page's own dialog or editor, which the member then confirms or saves.
    if (workflow.kind === "item_template_preview" || workflow.kind === "item_template_lines") return itemTemplatePage?.run(workflow) ?? false;
    // Room outline proposals open an editable draft directly on the displayed plan sheet; nothing is saved.
    if (workflow.kind === "pipe_trace_proposal" || workflow.kind === "pipe_trace_action") return workflow.sheet === pipePage?.sheet && pipePage.run(workflow);
    if (workflow.kind === "room_outline_proposal") return roomOutlinePage?.run(workflow) ?? false;
    // Deduction proposals open an editable draft on the selected surface; nothing is saved.
    if (workflow.kind === "surface_deduction_proposal") return surfaceDeductionPage?.run(workflow) ?? false;
    // Symbol proposals only frame the example on the counting sheet; the member starts the search.
    if (workflow.kind === "count_symbol_proposal") return countSymbolPage?.run(workflow) ?? false;
    if (workflow.kind === "cctp" ? workflow.versionId !== workflowScope.versionId
      : workflow.projectId !== workflowScope.materialProjectId) return false;
    const shown = presented.current;
    if (shown && materialHere(shown) && !shown.saved) {
      const waiting = workflow.kind === "material"
        && rememberedAttempt(materialReceiptKey(workflowScope, workflow.projectId), workflow.projectId);
      const current = { ...shown, notice: waiting ? MATERIAL_PENDING_NOTICE : "Terminez ce brouillon avant de reformuler la nouvelle demande." };
      presented.current = current;
      setPresentation(current);
      return false;
    }
    // An earlier save whose outcome is unknown comes first: its card opens, the new dictation does not.
    const pending = workflow.kind === "material"
      && rememberedAttempt(materialReceiptKey(workflowScope, workflow.projectId), workflow.projectId);
    const next = { scope: workflowScope, id: crypto.randomUUID(), workflow, ...(pending ? { notice: MATERIAL_PENDING_NOTICE } : {}) };
    presented.current = next;
    setPresentation(next);
    // The material draft is a card of the conversation: it opens the assistant to be seen.
    if (workflow.kind === "material") {
      setVisited(true);
      setOpen(true);
    }
    return !pending;
  }, [workflowScope, materialHere, takeoffReview, pricingRound, itemTemplatePage, pipePage, roomOutlinePage, surfaceDeductionPage, countSymbolPage,
    correctMaterialDraft]);
  const materialDraftBlocked = useCallback((): AssistantMaterialDraftBlocked | undefined => {
    const projectId = workflowScope.materialProjectId;
    if (!projectId) return undefined;
    // An earlier save waiting comes first, even with its card shown: that is what the member must settle.
    if (rememberedAttempt(materialReceiptKey(workflowScope, projectId), projectId)) return "pending";
    const shown = presented.current;
    return materialHere(shown) && !shown?.saved ? "open" : undefined;
  }, [workflowScope, materialHere]);
  /** The open draft this page shows, as a question carries it to be corrected: none once saved, or while a save waits. */
  const materialDraftView = useCallback((): AssistantMaterialDraftView | undefined => {
    const shown = presented.current;
    if (materialDraftBlocked() !== "open" || shown?.workflow.kind !== "material") return undefined;
    return draftView(shown.id, ((materialKept.current.get(shown.id) as KeptDraft | undefined) ?? initialKeptDraft(shown.workflow)).form);
  }, [materialDraftBlocked]);
  useEffect(notifyMaterial, [presentation, materialDraftView, notifyMaterial]);
  const activeWorkflow = canShow && (presentation?.scope === workflowScope || materialHere(presentation)) ? presentation : null;
  // Leaving the affaire (or changing member or company) drops its material draft, as before; nothing is saved.
  const routeAffaire = registered?.projectId
    ?? (routeContext.kind === "project" || routeContext.kind === "materials" ? routeContext.projectId : undefined);
  useEffect(() => {
    const shown = presented.current;
    if (shown?.workflow.kind !== "material") return;
    if (shown.workflow.projectId === routeAffaire && shown.scope.userId === userId && shown.scope.tenantId === tenantId) return;
    presented.current = null;
    setPresentation(null);
    materialKept.current.clear();
    materialMemories.current.clear();
  }, [routeAffaire, userId, tenantId]);
  // An earlier save whose outcome is unknown, its card gone (a reload, a return to the affaire): its card of recovery
  // comes back on its own, built from what the tab kept, without the model. It only offers to find the request, send
  // it again or abandon it; nothing is sent without one of those gestures.
  useEffect(() => {
    // A presentation that does not apply here (a CCTP review left on its estimate) does not hold the recovery back.
    if (!canShow || !materialProjectId || activeWorkflow) return;
    const attempt = rememberedAttempt(materialReceiptKey({ userId, tenantId }, materialProjectId), materialProjectId);
    if (!attempt) return;
    const next = { scope: workflowScope, id: crypto.randomUUID(), workflow: {
      kind: "material" as const, projectId: materialProjectId, draft: {
        lines: attempt.lines.map((line) => ({ ...line, check: { quantity: "found" as const, dimension: line.dimension ? "found" as const : "none" as const } })),
        urgent: attempt.urgent, neededOn: attempt.neededOn, technicianId: attempt.technicianId, technicianName: null,
      },
    } };
    presented.current = next;
    setPresentation(next);
  }, [canShow, materialProjectId, activeWorkflow, userId, tenantId, workflowScope]);
  const materialCard = activeWorkflow?.workflow.kind === "material" ? { ...activeWorkflow, workflow: activeWorkflow.workflow } : null;
  const materialCardOpen = Boolean(materialCard);
  /**
   * A saved draft leaves room for the next dictation: the card that saved it, and none other. A save that ends once the
   * member has moved on to another draft (another affaire) marks nothing.
   */
  const markMaterialSaved = useCallback((id: string) => {
    if (presented.current?.id === id && presented.current.workflow.kind === "material") presented.current = { ...presented.current, saved: true };
  }, []);
  function closeWorkflow() {
    if (!activeWorkflow || presented.current?.id !== activeWorkflow.id) return;
    presented.current = null;
    setPresentation(null);
    materialKept.current.clear();
    materialMemories.current.clear();
  }
  // Where the conversation ends: the card is drawn there. Drawn again, it is mounted again, so what the member
  // corrected is kept here, by card, for the time of the card.
  const [materialSlot, materialCardSlot] = useState<HTMLElement | null>(null);
  // The open estimate's CCTP requirements still to arbitrate: the review's first page, read when the assistant opens
  // on it, again once the review closes and again on coming back to the estimate. A refused read shows no chip.
  const reviewOpen = activeWorkflow?.workflow.kind === "cctp";
  const cctpKey = open && canShow && versionId ? [userId, tenantId, pathname, versionId].join("|") : null;
  const [cctpRead, setCctpRead] = useState<{ key: string; report: CctpWorkflow["report"] | null } | null>(null);
  useEffect(() => {
    if (!cctpKey || !versionId || reviewOpen) return;
    let cancelled = false;
    void readAssistantCctpFromPage({ userId, tenantId }, versionId, {}).then(
      (result) => { if (!cancelled) setCctpRead({ key: cctpKey, report: result.ok ? result.data : null }); },
      () => { if (!cancelled) setCctpRead({ key: cctpKey, report: null }); },
    );
    return () => { cancelled = true; };
  }, [cctpKey, versionId, reviewOpen, userId, tenantId]);
  const cctpReport = cctpRead?.key === cctpKey ? cctpRead.report : null;
  const cctp = useMemo(() => cctpReport && versionId ? { versionId, report: cctpReport } : null, [cctpReport, versionId]);
  const interaction = useMemo(() => ({
    selection, materialDraftOnPage: Boolean(materialProjectId), showWorkflow,
    estimateTools: tools && tools.versionId === versionId ? tools : null, cctp, takeoffReview, itemTemplateEditor, pipeSheet, pipeReading: pipePage?.reading, roomOutlineSheet,
    deductionSurface, countSymbolSheet,
    pricingRound: pricingRound && pricingRound.versionId === versionId ? pricingRound : null,
    materialCardSlot, materialCardOpen, materialDraftBlocked, materialDraftView, subscribeMaterialDraft,
  }), [selection, materialProjectId, showWorkflow, tools, versionId, cctp, takeoffReview, pricingRound, itemTemplateEditor, pipeSheet, pipePage, roomOutlineSheet,
    deductionSurface, countSymbolSheet, materialCardSlot, materialCardOpen,
    materialDraftBlocked, materialDraftView, subscribeMaterialDraft]);
  const materialCorrectable = useSyncExternalStore(subscribeMaterialDraft, () => Boolean(materialDraftView()), () => false);
  useAssistantWorkflowWebMcpTools({
    enabled: canShow, pathname, userId, tenantId, versionId,
    hasSelectedLine: Boolean(selection?.selectedForWebMcp && selection.versionId === versionId),
    materialProjectId, getSelectedLine, showWorkflow,
    materialDraftView: materialCorrectable ? materialDraftView : undefined,
  });
  const showWorkbook = workbookShown && workbookAvailable;

  const register = useCallback((value: Registration) => {
    setRegistration(value);
    return () => setRegistration((current) => current === value ? null : current);
  }, []);

  useEffect(() => {
    if (onWorkbook) lastWorkbookUrl.current = window.location.pathname + window.location.search;
  }, [onWorkbook]);

  // A tool screen offers a place over its canvas, above its toolbar and between its panels: the dock floats there and
  // reserves nothing, so the plan never moves as it opens or folds (under 64rem the place is a sheet's, and the plan is
  // fitted above the room the dock tells it). It stays where it is in the page (the screen's keys and its own state are
  // untouched) and only takes the place's rectangle, cut at the on-screen keyboard: read at once, again whenever the
  // place, the window or the visual viewport is resized, and on every frame while the assistant is open, since a place
  // can move without changing size (a panel folding, the shell stepping aside in « Plan seul »). A place the frame does
  // not show is none; one the page no longer holds is dropped.
  useLayoutEffect(() => {
    const place = workspacePlace;
    const anchor = location.current;
    const shown = panel.current;
    if (!place || !anchor || !shown) return;
    let laid = "";
    const lay = () => {
      if (!place.isConnected) {
        setWorkspacePlace((current) => (current === place ? null : current));
        return;
      }
      const box = place.getBoundingClientRect();
      const viewport = window.visualViewport;
      const bottom = Math.min(box.bottom, viewport ? viewport.offsetTop + viewport.height : box.bottom);
      // Under 64rem the panel is one of the frame's sheets, capped as they are (its room in the place says how much).
      const sheetCap = Number.parseFloat(getComputedStyle(place.querySelector("[data-workspace-assistant-room]") ?? place).maxHeight);
      const height = Math.min(bottom - box.top, Number.isFinite(sheetCap) ? sheetCap : Infinity);
      const visible = box.width > 0 && height > 0;
      const next = visible ? `${box.left} ${bottom} ${box.width} ${height}` : "";
      if (next === laid) return;
      laid = next;
      if (visible) {
        anchor.style.setProperty("--assistant-dock-left", `${box.left}px`);
        anchor.style.setProperty("--assistant-dock-bottom", `${bottom}px`);
        anchor.style.setProperty("--assistant-dock-inline-size", `${box.width}px`);
        anchor.style.setProperty("--assistant-dock-max-block-size", `${height}px`);
      }
      setLaidOn(visible ? place : null);
    };
    // The room the open panel holds, for the frame's sheets under 64rem.
    const hold = () => place.style.setProperty("--assistant-sheet-block-size",
      open ? `${Math.ceil(shown.getBoundingClientRect().height)}px` : "0px");
    let frame = 0;
    const follow = () => {
      lay();
      frame = requestAnimationFrame(follow);
    };
    if (open) follow();
    else lay();
    hold();
    const observer = new ResizeObserver(lay);
    observer.observe(place);
    const room = new ResizeObserver(hold);
    room.observe(shown);
    window.addEventListener("resize", lay);
    window.visualViewport?.addEventListener("resize", lay);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      room.disconnect();
      window.removeEventListener("resize", lay);
      window.visualViewport?.removeEventListener("resize", lay);
      place.style.removeProperty("--assistant-sheet-block-size");
      setLaidOn(null);
    };
  }, [workspacePlace, open]);
  const docked = canShow && workspacePlace !== null && laidOn === workspacePlace;
  // Over a page rather than a frame's place: the panel floats at the page's bottom (a sheet under 64rem).
  const floating = canShow && !docked;
  // A tool route owns the window's height and never scrolls: no room there.
  const overPage = floating && !isToolWorkspaceRoute(pathname);
  const floatingParts = useMemo(() => [location], []);
  usePageBottomRoom({ enabled: overPage, open, wide: !narrow, panel, anchors: floatingParts, pathname });
  useEffect(() => {
    if (workspaceEntry || !entryFocusMoves.current) return;
    entryFocusMoves.current = false;
    // Once the shell is back: the status bar's entry from 64rem, the bottom bar's button under it.
    requestAnimationFrame(() => [entry.current, trigger.current].find(onScreen)?.focus({ preventScroll: true }));
  }, [workspaceEntry]);

  /** Opens the assistant on what it showed last; on the workbook's controls when the import page asks for them. */
  function openPanel(workbook = false) {
    if (!visited || !settings?.options) settings?.refresh();
    if (workbook) setWorkbookShown(true);
    setVisited(true);
    setOpen(true);
  }

  function collapse() {
    setOpen(false);
    // The control that opened it, else the rail's; whichever is not on screen (the rail in « Plan seul », the status
    // bar's entry under 64rem) gives way to the other, so the focus never falls to the page.
    requestAnimationFrame(() => [opener.current, trigger.current, entry.current].find(onScreen)?.focus({ preventScroll: true }));
  }

  /** Puts the cursor in the visible composer once its conversation has rendered. */
  function focusComposer(frames = 120) {
    requestAnimationFrame(() => {
      const field = Array.from(panel.current?.querySelectorAll<HTMLTextAreaElement>("textarea") ?? [])
        .find((element) => !element.disabled && !element.closest("[hidden]"));
      field?.focus({ preventScroll: true });
      if ((!field || document.activeElement !== field) && frames > 0) focusComposer(frames - 1);
    });
  }

  /** The button, Ctrl+J and the quick search all open the assistant through this function. */
  function openAssistant() {
    opener.current = null;
    openPanel();
    focusComposer();
  }

  /** The rail's button and the entry: the focus comes back to the one used, once the assistant folds. */
  function toggleFrom(control: HTMLButtonElement | null) {
    if (open) {
      opener.current = control;
      collapse();
    } else {
      openAssistant();
      opener.current = control;
    }
  }
  const openLatest = useRef(openAssistant);
  const [beforeSend, setBeforeSend] = useState<{ projectId: string; versionId: string }>();
  const prepareBeforeSend = useCallback((projectId: string, versionId: string) => {
    setBeforeSend({ projectId, versionId });
    openLatest.current();
  }, []);
  const toggle = useRef(() => undefined as void);
  useEffect(() => {
    openLatest.current = openAssistant;
    toggle.current = () => { if (open) collapse(); else openAssistant(); };
  });
  useEffect(() => {
    if (!canShow) return;
    const unregister = registerAssistantOpener(() => openLatest.current());
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isAssistantShortcut(event) || event.repeat || event.defaultPrevented || event.isComposing || modalDialogOpen()) return;
      event.preventDefault();
      toggle.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      unregister();
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [canShow]);

  function goToWorkbook() {
    openPanel(true);
    if (!onWorkbook) router.push(lastWorkbookUrl.current);
  }

  function prepareWorkbookExclusion(snapshot: WorkbookSnapshot, criterion: string) {
    if (!onWorkbook || !workbookStatus || workbookStatus.snapshot !== snapshot || workbookStatus.running) return;
    workbookStatus.prepare(criterion);
    openPanel(true);
  }

  function previewWorkbookReliabilityZero(snapshot: WorkbookSnapshot) {
    if (!onWorkbook || !workbookStatus || workbookStatus.snapshot !== snapshot || workbookStatus.running) return false;
    if (!workbookStatus.previewReliabilityZero()) return false;
    setWorkbookShown(true);
    return true;
  }

  const workbookActive = open && showWorkbook;
  // The page asks for the analysis from its own button: the latest panel state opens it.
  const openWorkbookPanel = useRef(() => undefined as void);
  openWorkbookPanel.current = () => openPanel(true);
  const openWorkbook = useCallback(() => openWorkbookPanel.current(), []);
  // Whether the assistant is open, for a tool screen's frame, told without a new context value.
  const openListeners = useRef(new Set<() => void>());
  const openNow = useRef(false);
  useEffect(() => {
    openNow.current = open && canShow;
    openListeners.current.forEach((listener) => listener());
  }, [open, canShow]);
  const subscribeOpen = useCallback((listener: () => void) => {
    openListeners.current.add(listener);
    return () => { openListeners.current.delete(listener); };
  }, []);
  const isOpen = useCallback(() => openNow.current, []);
  // The frame folds the assistant when the member opens one of its panels: the focus stays on that panel.
  const foldLatest = useRef(() => undefined as void);
  foldLatest.current = () => {
    setOpen(false);
    // The focus the member gave elsewhere stays there; one left in the hidden panel goes where an ordinary fold sends it.
    requestAnimationFrame(() => {
      const focused = document.activeElement;
      if (focused === null || focused === document.body || panel.current?.contains(focused)) {
        [opener.current, trigger.current, entry.current].find(onScreen)?.focus({ preventScroll: true });
      }
    });
  };
  const fold = useCallback(() => foldLatest.current(), []);
  const openProposal = useRef<(id: string) => void>(() => undefined);
  openProposal.current = (id: string) => {
    if (canShow && id === versionId && !showWorkbook && !materialCardOpen && !modalDialogOpen()) openPanel();
  };
  const showPricingProposal = useCallback((id: string) => openProposal.current(id), []);
  const dock = useMemo(() => ({
    showPricingProposal,
    prepareBeforeSend: canShow ? prepareBeforeSend : undefined,
    register, setEstimateSelection, registerEstimateTools, registerTakeoffReview, registerPricingRound, registerItemTemplatePage, registerPipePage, registerRoomOutlinePage,
    registerSurfaceDeductionPage, registerCountSymbolPage, setShellTarget, setStatusTarget, setWorkbookStatus,
    setWorkspacePlace, setWorkspaceEntry: offerWorkspaceEntry, workbookControls, workbookActive, openWorkbook, subscribeOpen, isOpen, fold,
  }), [register, setEstimateSelection, registerEstimateTools, registerTakeoffReview, registerPricingRound, registerItemTemplatePage, registerPipePage, registerRoomOutlinePage,
    registerSurfaceDeductionPage, registerCountSymbolPage, offerWorkspaceEntry, workbookControls, workbookActive,
    openWorkbook, subscribeOpen, isOpen, fold, canShow, prepareBeforeSend, showPricingProposal]);
  const workbookUpdate = workbookStatus?.running ? "Analyse en cours" : workbookStatus?.result ? "Analyse terminée" : null;
  // What the rail's dot says, each in its own words: an answer waits, the workbook's analysis runs or ended.
  const railStatus = [answerWaiting ? ASSISTANT_ANSWER_WAITING : null, workbookUpdate].filter((status) => status !== null);
  // The shortcut's hint shows once the platform is known: never « Ctrl J » first on a Mac.
  const shortcut = hydrated ? isMac ? "⌘ J" : "Ctrl J" : null;
  const keyShortcuts = isMac ? "Meta+J" : "Control+J";

  return (
    <AssistantDockContext.Provider value={dock}>
      {children}
      {activeWorkflow?.workflow.kind === "cctp" ? (
        <AssistantCctpReview key={activeWorkflow.id} owner={{ userId, tenantId }} workflow={activeWorkflow.workflow} onClose={closeWorkflow} />
      ) : null}
      {canShow && shellTarget ? createPortal(
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon"
          aria-expanded={open}
          aria-controls="mergeone-assistant"
          aria-label="Assistant MergeOne"
          aria-keyshortcuts={keyShortcuts}
          aria-describedby={railStatus.length ? "mergeone-assistant-status" : undefined}
          title={["Assistant MergeOne", ...railStatus].join(" · ")}
          data-testid="assistant-toggle"
          onClick={() => toggleFrom(trigger.current)}
          className={shellStyles.action}
        >
          {/* A quiet action of the rail, as its neighbours: the name and the statuses are read, a dot shows them; the
              rail's full form shows its label. */}
          <Sparkles aria-hidden="true" />
          <span className={shellStyles.railLabel}>Assistant MergeOne</span>
          {railStatus.length ? (
            <span className={shellStyles.unread}>
              <span id="mergeone-assistant-status" className="sr-only">{railStatus.join(" · ")}</span>
            </span>
          ) : null}
        </Button>,
        shellTarget,
      ) : null}
      {/* One entry: beside the toolbar while a tool screen offers that place (« Plan seul », the status bar gone with
          the shell), else in the status bar, which shows it from 64rem. */}
      {canShow && workspaceEntry ? createPortal(
        <AssistantEntry open={open} shortcut={shortcut} keyShortcuts={keyShortcuts} waiting={answerWaiting} buttonRef={entry}
          onToggle={() => toggleFrom(entry.current)} />,
        workspaceEntry,
      ) : canShow && statusTarget ? createPortal(
        <AssistantStatusEntry open={open} shortcut={shortcut} keyShortcuts={keyShortcuts} waiting={answerWaiting} buttonRef={entry}
          onToggle={() => toggleFrom(entry.current)} />,
        statusTarget,
      ) : null}
      {/* The open sheet follows the on-screen keyboard; nothing listens to it otherwise. */}
      {floating && narrow && open ? <SheetAboveKeyboard sheet={location} /> : null}
      <div ref={location} hidden={!canShow || !open} data-docked={docked || undefined}
        className={cn("no-print pointer-events-none fixed z-(--z-assistant)", docked
          // Over the tool screen's canvas: the place's width and position, growing up from its bottom edge.
          ? "left-(--assistant-dock-left) top-(--assistant-dock-bottom) w-(--assistant-dock-inline-size) -translate-y-full"
          // Over a page: a sheet above the bottom bar under 64rem, or above the keyboard when it rises higher, the bar
          // left in reach to fold it; from 64rem at the bottom centre of the page, above its bottom band.
          : "inset-x-0 bottom-[max(var(--assistant-keyboard-inset,0px),var(--shell-bottom-offset))] lg:start-(--shell-inline-start) lg:end-(--shell-gutter) lg:bottom-[calc(max(var(--shell-bottom-offset),var(--assistant-band-top,0px))+var(--space-2))] lg:px-2")}>
        <div className="pointer-events-auto mx-auto w-full lg:max-w-(--assistant-panel-max-inline-size)">
          {/* The atelier's floating panel: paper, hairline, radius 16 and the medium shadow. It never runs past its
              room: the conversation scrolls inside it. */}
          <section ref={panel} id="mergeone-assistant" aria-label="Assistant MergeOne" tabIndex={-1}
            className={cn("flex flex-col overflow-y-auto overscroll-contain rounded-card border border-(--workbook-composer-border) bg-(--workbook-composer-surface) text-sm leading-reading text-(--workbook-composer-text) shadow-md",
              docked ? "max-h-(--assistant-dock-max-block-size)"
                : "max-h-[calc(100dvh-max(var(--assistant-keyboard-inset,0px),var(--shell-bottom-offset)))] max-lg:rounded-b-none max-lg:border-x-0 max-lg:border-b-0 lg:max-h-[calc(100dvh-var(--shell-gutter)-max(var(--shell-bottom-offset),var(--assistant-band-top,0px))-2*var(--space-2))]")}
            // Escape in a popup of the panel (the conversations menu, « Réglages IA ») is the popup's: from inside it, through the
            // portal, or from its trigger while it is open.
            onKeyDown={(event) => {
              const from = event.target as Element;
              if (event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.contains(from)) return;
              if (from.closest("[aria-haspopup][aria-expanded='true']")) return;
              collapse();
            }}>
            {/* A sheet's grip, as the frame's other sheets under 64rem. */}
            {floating ? <span aria-hidden="true" className="mx-auto mt-2 block h-1 w-9 shrink-0 rounded-full bg-(--border-strong) lg:hidden" /> : null}
            {/* The material draft card, in the conversation, as the other cards of the assistant. */}
            {materialCard && materialSlot ? createPortal(
              <AssistantMaterialDraft key={materialCard.id} owner={{ userId, tenantId }} workflow={materialCard.workflow}
                notice={materialCard.notice} onSaved={() => markMaterialSaved(materialCard.id)} memory={materialMemory(materialCard.id)}
                onClose={() => { closeWorkflow(); focusComposer(); }} />,
              materialSlot,
            ) : null}
            <AssistantBusinessActions handle={business} owner={{ userId, tenantId }} webMcp={webMcp} screen={{
              pathname, enabled: canShow, blocked: materialCardOpen || showWorkbook, show: () => openPanel(),
              round: interaction.pricingRound, review: takeoffReview,
              scope: {
                projectId: context.kind === "project" || context.kind === "materials" ? context.projectId : undefined,
                versionId: versionId ?? undefined, lineId: selection?.selectedForWebMcp ? selection.lineId ?? undefined : undefined,
              },
            }} />
            <AssistantInteractionContext.Provider value={interaction}>
              {visited || onHome ? <AssistantConversation business={business} context={context} userId={userId} tenantId={tenantId} pathname={pathname}
                beforeSend={beforeSend}
                onHome={onHome} openHome={() => openPanel()}
                workbookSnapshot={onWorkbook && !workbookStatus?.running ? workbookStatus?.snapshot : undefined}
                onWorkbookExclusion={prepareWorkbookExclusion}
                onWorkbookReliabilityZero={previewWorkbookReliabilityZero}
                visible={open && canShow} covered={showWorkbook} onCollapse={collapse} onAnswered={answered} docked={docked} narrow={narrow}
                headerActions={showWorkbook ? (
                  <Button type="button" variant="ghost" size="xs" onClick={() => setWorkbookShown(false)}
                    className="text-(--workbook-composer-text) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text)"
                    leftIcon={<ArrowLeft aria-hidden="true" />}>Conversation</Button>
                ) : workbookStatus && workbookUpdate ? (
                  <Button type="button" variant="ghost" size="xs" onClick={goToWorkbook}
                    className="text-(--workbook-composer-text) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text)"
                    rightIcon={<ArrowUpRight aria-hidden="true" />}>{workbookStatus.label}</Button>
                ) : null} /> : null}
            </AssistantInteractionContext.Provider>
            <div hidden={!showWorkbook}>
              <div ref={setWorkbookControls} className="min-w-0" />
            </div>
          </section>
        </div>
      </div>
    </AssistantDockContext.Provider>
  );
}

/**
 * The open sheet's rise above the on-screen keyboard, written on the sheet itself: the visual viewport is listened to
 * only while the sheet is open, and only this renders when it moves.
 */
function SheetAboveKeyboard({ sheet }: { sheet: RefObject<HTMLElement | null> }) {
  const keyboard = useKeyboardInset();
  useLayoutEffect(() => {
    const element = sheet.current;
    element?.style.setProperty("--assistant-keyboard-inset", `${keyboard}px`);
    return () => { element?.style.removeProperty("--assistant-keyboard-inset"); };
  }, [sheet, keyboard]);
  return null;
}
