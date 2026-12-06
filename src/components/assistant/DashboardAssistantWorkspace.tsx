"use client";

import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft, ArrowUpRight, Minus, Sparkles } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { AssistantAiSettingsProvider, useAssistantAiSettings } from "@/components/ai/AssistantAiSettings";
import { readAssistantCctpFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { Button } from "@/components/ui/button";
import { useIsApplePlatform } from "@/hooks/useIsApplePlatform";
import { cn } from "@/lib/utils";
import { registerAssistantOpener } from "@/lib/assistant/assistant-opener";
import { assistantModeLabel, isAssistantShortcut, modalDialogOpen, type AssistantConversationMode } from "@/lib/assistant/dock-presentation";
import { assistantPageForPath } from "@/lib/assistant/page-context";
import { assistantContextForPath, type AssistantSessionContext, type WorkbookSnapshot } from "@/lib/assistant/session-context";
import {
  assistantWorkflowScope, type AssistantCctpReview as CctpWorkflow, type AssistantMaterialCorrection, type AssistantMaterialDraftBlocked,
  type AssistantMaterialDraftView, type AssistantWorkflow,
} from "@/lib/assistant/workflow-contract";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

import { assistantPageWebMcpTools } from "./assistant-page-webmcp";
import { useAssistantWorkflowWebMcpTools } from "./assistant-workflow-webmcp";
import { AssistantContextTabs, type AssistantContextTab } from "./AssistantContextTabs";
import { AssistantEntry } from "./AssistantEntry";
import { AssistantInteractionContext } from "./interaction-context";
import type { MaterialDraftMemory } from "./AssistantMaterialDraft";
import { applyMaterialCorrection, draftView, initialKeptDraft, type KeptDraft } from "./material-draft-form";
import { materialReceiptKey, rememberedAttempt } from "./material-draft-receipt";
import { runTakeoffWorkflow } from "./takeoff-review-state";
import { runPricingRoundWorkflow } from "./pricing-round-state";
import {
  AssistantDockContext, type AssistantScope, type Registration, type RegisteredEstimateSelection, type RegisteredEstimateTools,
  type RegisteredItemTemplatePage, type RegisteredPricingRound, type RegisteredTakeoffReview, type WorkbookStatus,
} from "./dock-context";
import shellStyles from "../DashboardShell.module.css";

type ConversationMode = AssistantConversationMode;

const WORKBOOK_PATH = "/dashboard/products/import-workbook";
const MATERIAL_PENDING_NOTICE = "Votre nouvelle demande n’a pas été ouverte : un enregistrement précédent attend. Retrouvez la demande ou abandonnez l’enregistrement d’abord.";
const AssistantPanel = dynamic(() => import("./AssistantPanel"), { ssr: false });
const AssistantSessionPanel = dynamic(() => import("./AssistantSessionPanel"), { ssr: false });
const AssistantCctpReview = dynamic(() => import("./AssistantCctpReview"), { ssr: false });
const AssistantMaterialDraft = dynamic(() => import("./AssistantMaterialDraft"), { ssr: false });

/** Whether a control can take the focus back: in the page, and neither hidden nor laid out of sight by a stylesheet. */
function onScreen(control: HTMLElement | null): control is HTMLElement {
  return control !== null && control.isConnected && control.closest("[hidden]") === null
    && (typeof control.checkVisibility !== "function" || control.checkVisibility());
}

export default function DashboardAssistantWorkspace({ userId, tenantId, children }: {
  userId: string; tenantId: string; children: ReactNode;
}) {
  return (
    <AssistantAiSettingsProvider userId={userId} tenantId={tenantId}>
      <DashboardAssistant userId={userId} tenantId={tenantId}>{children}</DashboardAssistant>
    </AssistantAiSettingsProvider>
  );
}

function DashboardAssistant({ userId, tenantId, children }: { userId: string; tenantId: string; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const settings = useAssistantAiSettings();
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  const [mode, setMode] = useState<ConversationMode>("page");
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
  const [pageVoice, setPageVoice] = useState(false);
  const [projectVoice, setProjectVoice] = useState(false);
  const isMac = useIsApplePlatform();
  const [projectPanel, setProjectPanel] = useState<AssistantScope | null>(null);
  const [activeThreads, setActiveThreads] = useState<Record<string, string | null>>({});
  const [workbookStatus, setWorkbookStatus] = useState<WorkbookStatus | null>(null);
  const [workbookControls, setWorkbookControls] = useState<HTMLDivElement | null>(null);
  const [headerTarget, setHeaderTarget] = useState<HTMLDivElement | null>(null);
  // A tool screen's places: over its canvas for the dock, beside its toolbar for the entry (Workspace).
  const [workspacePlace, setWorkspacePlace] = useState<HTMLElement | null>(null);
  const [workspaceEntry, setWorkspaceEntry] = useState<HTMLElement | null>(null);
  const [laidOn, setLaidOn] = useState<HTMLElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const entry = useRef<HTMLButtonElement>(null);
  // Where the focus goes back when the chatbox folds: the control that opened it, the header's by default.
  const opener = useRef<HTMLButtonElement | null>(null);
  const location = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const lastWorkbookUrl = useRef(WORKBOOK_PATH);

  const routeContext = useMemo(() => assistantContextForPath(pathname), [pathname]);
  const registered = registration?.pathname === pathname ? registration.scope : null;
  const currentProject = useMemo(() => registered ?? (routeContext.kind === "project"
    ? { projectId: routeContext.projectId, screen: routeContext.screen } : null), [registered, routeContext]);
  const context: AssistantSessionContext = mode === "help" ? { kind: "help" }
    : registered ? { kind: "project", ...registered } : routeContext;
  const routePage = useMemo(() => assistantPageForPath(pathname), [pathname]);
  const onHome = routePage === "home";
  const onWorkbook = pathname === WORKBOOK_PATH;
  const workbookAvailable = onWorkbook && workbookStatus !== null;
  const canShow = !pathname.endsWith("/print") && pathname.startsWith("/dashboard");
  useWebMcpTools(canShow, assistantPageWebMcpTools);
  // The same rule as the server's: the open estimate, and the affaire whose material draft this page can open.
  const { versionId, materialProjectId } = assistantWorkflowScope(registered ? { kind: "project", ...registered } : routeContext, routePage);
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
   * A correction said or written to the chatbox (TI-744): applied to the open draft of this affaire, all or nothing, by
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
    // The material draft is a card of the chatbox: it opens the chatbox to be seen.
    if (workflow.kind === "material") {
      setVisited(true);
      setOpen(true);
    }
    return !pending;
  }, [workflowScope, materialHere, takeoffReview, pricingRound, itemTemplatePage, correctMaterialDraft]);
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
  // Where each panel's conversation ends: the card is drawn in the visible one. Drawn elsewhere, it is mounted
  // again, so what the member corrected is kept here, by card, for the time of the card.
  const [cardSlots, setCardSlots] = useState<Partial<Record<"page" | "project", HTMLElement>>>({});
  const materialCardSlot = useCallback((panel: "page" | "project", element: HTMLElement | null) => {
    setCardSlots((current) => current[panel] === (element ?? undefined) ? current : { ...current, [panel]: element ?? undefined });
  }, []);
  // The open estimate's CCTP requirements still to arbitrate: the review's first page, read when the chatbox opens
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
    estimateTools: tools && tools.versionId === versionId ? tools : null, cctp, takeoffReview, itemTemplateEditor,
    pricingRound: pricingRound && pricingRound.versionId === versionId ? pricingRound : null,
    materialCardSlot, materialCardOpen, materialDraftBlocked, materialDraftView, subscribeMaterialDraft,
  }), [selection, materialProjectId, showWorkflow, tools, versionId, cctp, takeoffReview, pricingRound, itemTemplateEditor, materialCardSlot, materialCardOpen,
    materialDraftBlocked, materialDraftView, subscribeMaterialDraft]);
  const materialCorrectable = useSyncExternalStore(subscribeMaterialDraft, () => Boolean(materialDraftView()), () => false);
  useAssistantWorkflowWebMcpTools({
    enabled: canShow, pathname, userId, tenantId, versionId,
    hasSelectedLine: Boolean(selection?.selectedForWebMcp && selection.versionId === versionId),
    materialProjectId, getSelectedLine, showWorkflow,
    materialDraftView: materialCorrectable ? materialDraftView : undefined,
  });
  const showProject = mode === "project" && currentProject?.projectId === projectPanel?.projectId && projectPanel !== null;
  const showWorkbook = mode === "workbook" && workbookAvailable;
  const visibleMode = showProject ? "project" : showWorkbook ? "workbook" : mode === "help" ? "help" : "page";

  const register = useCallback((value: Registration) => {
    setRegistration(value);
    return () => setRegistration((current) => current === value ? null : current);
  }, []);

  useEffect(() => {
    if (onWorkbook) lastWorkbookUrl.current = window.location.pathname + window.location.search;
  }, [onWorkbook]);

  // From 64rem a tool screen offers a place over its canvas, above its toolbar and between its panels: the dock floats
  // there and reserves nothing, so the plan never moves as it opens or folds. It stays where it is in the page (the
  // screen's keys and its own state are untouched) and only takes the place's rectangle: read at once, again whenever
  // the place or the window is resized, and on every frame while the chatbox is open, since a place can move without
  // changing size (a panel folding, the shell stepping aside in « Plan seul »). A place the frame does not show (under
  // 64rem) is none; one the page no longer holds is dropped.
  useLayoutEffect(() => {
    const place = workspacePlace;
    const anchor = location.current;
    if (!place || !anchor) return;
    let laid = "";
    const lay = () => {
      if (!place.isConnected) {
        setWorkspacePlace((current) => (current === place ? null : current));
        return;
      }
      const box = place.getBoundingClientRect();
      const shown = box.width > 0 && box.height > 0;
      const next = shown ? `${box.left} ${box.bottom} ${box.width} ${box.height}` : "";
      if (next === laid) return;
      laid = next;
      if (shown) {
        anchor.style.setProperty("--assistant-dock-left", `${box.left}px`);
        anchor.style.setProperty("--assistant-dock-bottom", `${box.bottom}px`);
        anchor.style.setProperty("--assistant-dock-inline-size", `${box.width}px`);
        anchor.style.setProperty("--assistant-dock-max-block-size", `${box.height}px`);
      }
      setLaidOn(shown ? place : null);
    };
    let frame = 0;
    const follow = () => {
      lay();
      frame = requestAnimationFrame(follow);
    };
    if (open) follow();
    else lay();
    const observer = new ResizeObserver(lay);
    observer.observe(place);
    window.addEventListener("resize", lay);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", lay);
      setLaidOn(null);
    };
  }, [workspacePlace, open]);
  const docked = canShow && workspacePlace !== null && laidOn === workspacePlace;

  // Elsewhere the dock is a bar at the bottom of the page, which keeps its height free under the content.
  useEffect(() => {
    const anchor = location.current;
    if (!canShow || !anchor) return;
    const main = document.getElementById("dashboard-main-content");
    if (!main) return;
    const update = () => main.style.setProperty("--assistant-dock-reserve",
      docked ? "0px" : Math.ceil(anchor.getBoundingClientRect().height) + "px");
    const resize = new ResizeObserver(update);
    resize.observe(anchor);
    update();
    return () => {
      resize.disconnect();
      main.style.removeProperty("--assistant-dock-reserve");
    };
  }, [canShow, docked]);

  function openPanel(next?: ConversationMode) {
    if (!visited || !settings?.options) settings?.refresh();
    if (next) chooseMode(next);
    else if (!visited && currentProject) chooseMode("project");
    setVisited(true);
    setOpen(true);
  }

  function collapse() {
    setOpen(false);
    // The control that opened it, else the header's; whichever is not on screen (the header in « Plan seul », the
    // tool screen's entry under 64rem) gives way to the other, so the focus never falls to the page.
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

  /** The button, Ctrl+J and the quick search all open the chatbox through this function. */
  function openAssistant() {
    opener.current = null;
    openPanel();
    focusComposer();
  }

  /** The header's button and the tool screen's entry: the focus comes back to the one used, once the chatbox folds. */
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
    openPanel("workbook");
    if (!onWorkbook) router.push(lastWorkbookUrl.current);
  }

  function prepareWorkbookExclusion(snapshot: WorkbookSnapshot, criterion: string) {
    if (!onWorkbook || !workbookStatus || workbookStatus.snapshot !== snapshot || workbookStatus.running) return;
    workbookStatus.prepare(criterion);
    openPanel("workbook");
  }

  function previewWorkbookReliabilityZero(snapshot: WorkbookSnapshot) {
    if (!onWorkbook || !workbookStatus || workbookStatus.snapshot !== snapshot || workbookStatus.running) return false;
    if (!workbookStatus.previewReliabilityZero()) return false;
    chooseMode("workbook");
    return true;
  }

  const chooseMode = useCallback((next: ConversationMode) => {
    if (next === "project" && currentProject) setProjectPanel(currentProject);
    setMode(next);
  }, [currentProject]);

  const tabs = useMemo(() => {
    const available: AssistantContextTab[] = [{ id: "page", label: assistantModeLabel("page", routePage) }];
    if (currentProject) available.push({ id: "project", label: assistantModeLabel("project") });
    available.push({ id: "help", label: assistantModeLabel("help") });
    if (workbookAvailable) available.push({ id: "workbook", label: assistantModeLabel("workbook") });
    return available;
  }, [routePage, currentProject, workbookAvailable]);
  const workbookActive = open && showWorkbook;
  // The page asks for the analysis from its own button: the latest panel state opens it.
  const openWorkbookPanel = useRef(() => undefined as void);
  openWorkbookPanel.current = () => openPanel("workbook");
  const openWorkbook = useCallback(() => openWorkbookPanel.current(), []);
  const dock = useMemo(() => ({
    register, setEstimateSelection, registerEstimateTools, registerTakeoffReview, registerPricingRound, registerItemTemplatePage, setHeaderTarget, setWorkbookStatus,
    setWorkspacePlace, setWorkspaceEntry, workbookControls, workbookActive, openWorkbook,
  }), [register, setEstimateSelection, registerEstimateTools, registerTakeoffReview, registerPricingRound, registerItemTemplatePage, workbookControls, workbookActive,
    openWorkbook]);
  const materialSlot = cardSlots[showProject ? "project" : "page"];
  const voiceActive = (pageVoice && !showProject && !showWorkbook) || (projectVoice && showProject);
  const workbookUpdate = workbookStatus?.running ? "Analyse en cours" : workbookStatus?.result ? "Analyse terminée" : null;

  return (
    <AssistantDockContext.Provider value={dock}>
      {children}
      {activeWorkflow?.workflow.kind === "cctp" ? (
        <AssistantCctpReview key={activeWorkflow.id} owner={{ userId, tenantId }} workflow={activeWorkflow.workflow} onClose={closeWorkflow} />
      ) : null}
      {canShow && headerTarget ? createPortal(
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon"
          aria-expanded={open}
          aria-controls="mergeone-assistant"
          aria-label="Assistant MergeOne"
          aria-keyshortcuts={isMac ? "Meta+J" : "Control+J"}
          aria-describedby={workbookUpdate ? "mergeone-assistant-workbook-status" : undefined}
          title={workbookUpdate ? `Assistant MergeOne · ${workbookUpdate}` : "Assistant MergeOne"}
          data-testid="assistant-toggle"
          onClick={() => toggleFrom(trigger.current)}
          className={shellStyles.action}
        >
          {/* A quiet action of the header, as its neighbours: the name and the workbook status are read, not shown. */}
          <Sparkles aria-hidden="true" className="text-(--workbook-composer-send)" />
          {workbookUpdate ? (
            <span className={shellStyles.unread}>
              <span id="mergeone-assistant-workbook-status" className="sr-only">
                {workbookUpdate}
              </span>
            </span>
          ) : null}
        </Button>,
        headerTarget,
      ) : null}
      {canShow && workspaceEntry ? createPortal(
        <AssistantEntry open={open} shortcut={isMac ? "⌘ J" : "Ctrl J"} keyShortcuts={isMac ? "Meta+J" : "Control+J"} buttonRef={entry}
          onToggle={() => toggleFrom(entry.current)} />,
        workspaceEntry,
      ) : null}
      <div ref={location} hidden={!canShow || !open} data-docked={docked || undefined}
        className={cn("no-print pointer-events-none fixed z-40", docked
          // Over the tool screen's canvas: the place's width and position, growing up from its bottom edge.
          ? "left-(--assistant-dock-left) top-(--assistant-dock-bottom) w-(--assistant-dock-inline-size) -translate-y-full"
          : "end-0 start-(--shell-inline-start) bottom-(--shell-bottom-offset) px-2 pb-[max(var(--space-2),env(safe-area-inset-bottom))] sm:px-6")}>
        <div className="pointer-events-auto mx-auto w-full max-w-4xl">
          {/* The atelier's floating panel: paper, hairline, radius 16 and the medium shadow. Over a tool screen it never
              runs past its place: a short window scrolls it, its header held at the top. */}
          <section ref={panel} id="mergeone-assistant" aria-label="Assistant MergeOne" tabIndex={-1}
            className={cn("rounded-card border border-(--workbook-composer-border) bg-(--workbook-composer-surface) text-sm leading-reading text-(--workbook-composer-text) shadow-md",
              docked ? "max-h-(--assistant-dock-max-block-size) overflow-y-auto overscroll-contain" : "overflow-hidden")}
            onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) collapse(); }}>
            <header hidden={voiceActive} className={cn("flex min-w-0 flex-wrap items-center gap-2 border-b border-(--workbook-composer-border) px-4 py-2 text-(--workbook-composer-text)",
              docked && "sticky top-0 z-10 bg-(--workbook-composer-surface)")}>
              <p className="me-auto flex items-center gap-2 font-semibold">
                <Sparkles aria-hidden="true" className="size-[15px] text-(--workbook-composer-send)" />
                {/* On a phone the icon alone leaves the tabs and the fold button on one row. */}
                <span className="max-sm:sr-only">Assistant MergeOne</span>
              </p>
              <AssistantContextTabs tabs={tabs} active={visibleMode} onSelect={chooseMode} />
              <kbd title="Raccourci clavier pour ouvrir ou réduire l’assistant" aria-hidden="true"
                className="hidden rounded-tag border border-(--workbook-composer-border) px-1 py-px font-mono text-micro text-(--workbook-composer-muted) sm:inline">
                {isMac ? "⌘ J" : "Ctrl J"}
              </kbd>
              {showWorkbook ? (
                <Button type="button" variant="ghost" size="xs" onClick={() => chooseMode("page")}
                  className="text-(--workbook-composer-text) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text)"
                  leftIcon={<ArrowLeft aria-hidden="true" />}>Conversation</Button>
              ) : null}
              {!showWorkbook && workbookStatus && workbookUpdate ? (
                <Button type="button" variant="ghost" size="xs" onClick={goToWorkbook}
                  className="text-(--workbook-composer-text) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text)"
                  rightIcon={<ArrowUpRight aria-hidden="true" />}>{workbookStatus.label}</Button>
              ) : null}
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Réduire l’assistant" onClick={collapse}
                className="text-(--workbook-composer-text) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text)">
                <Minus aria-hidden="true" />
              </Button>
            </header>
            {/* The material draft card, in the visible conversation, as the other cards of the chatbox. */}
            {materialCard && materialSlot ? createPortal(
              <AssistantMaterialDraft key={materialCard.id} owner={{ userId, tenantId }} workflow={materialCard.workflow}
                notice={materialCard.notice} onSaved={() => markMaterialSaved(materialCard.id)} memory={materialMemory(materialCard.id)}
                onClose={() => { closeWorkflow(); focusComposer(); }} />,
              materialSlot,
            ) : null}
            <AssistantInteractionContext.Provider value={interaction}>
              {visited || onHome ? <AssistantSessionPanel context={context} userId={userId} tenantId={tenantId} pathname={pathname}
                onHome={onHome} openHome={() => openPanel("page")}
                workbookSnapshot={onWorkbook && !workbookStatus?.running ? workbookStatus?.snapshot : undefined}
                onWorkbookExclusion={prepareWorkbookExclusion}
                onWorkbookReliabilityZero={previewWorkbookReliabilityZero}
                visible={open && !showProject && !showWorkbook && canShow} onVoiceActiveChange={setPageVoice} /> : null}
              {projectPanel ? (
                <div hidden={!showProject}>
                  <AssistantPanel key={projectPanel.projectId}
                    scope={showProject && currentProject ? currentProject : projectPanel}
                    owner={{ userId, tenantId }}
                    activeThreadId={activeThreads[projectPanel.projectId] ?? null}
                    onActiveThreadChange={(threadId) => setActiveThreads((current) => ({ ...current, [projectPanel.projectId]: threadId }))}
                    voiceContext={open && showProject && canShow ? pathname : null}
                    onVoiceActiveChange={setProjectVoice}
                    onClose={collapse} embedded />
                </div>
              ) : null}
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
