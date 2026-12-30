"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode, type SetStateAction } from "react";
import useSWR from "swr";

import { drawingLabels } from "@/lib/takeoff/drawing-view";
import { uiString } from "@/components/i18n/ui-copy";
import { canEditLength, RegisterCorrection, type LengthCorrection } from "./atelier/RegisterCorrection";
import { RegisterEvidence, RegisterHeading, RegisterModes } from "./atelier/AtelierRegister";
import { INITIAL_REGISTER_FILTER, registerMatches, registerSystem } from "./atelier/atelier-register";
import registerStyle from "./atelier/AtelierRegister.module.css";
import { AddManualPosteButton, fetchItemListSnapshot } from "@/components/takeoff/AddManualPosteDialog";
import { OneLine } from "@/components/ui/one-line";
import { Workspace, workspaceContent, WorkspaceNote } from "@/components/workspace";
import { IdenticalSymbolsLayer } from "./identical-symbols/IdenticalSymbolsLayer";
import { EntryDialog } from "./item-table/EntryDialog";
import { ItemDetailPlanPane, type ItemDetailPlanResolution } from "./item-detail/ItemDetailPlanPane";
import { rememberItemDetailOpener } from "./item-detail/ItemDetailOpenerFocus";
import { useAtelierRoomAsk } from "./useAtelierRoomAsk";
import type { TakeoffAnalysisPointProof } from "@/lib/takeoff/analysis-settings-contract";
import { ATELIER_NO_LOCATION, atelierAnalysisReturnHref, atelierItemsReturnHref,
  TAKEOFF_ANALYSIS_POINT_PARAM } from "@/lib/takeoff/atelier-proof";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { fetchItemDetailPlan, ItemDetailPlanError } from "@/lib/takeoff/item-detail-client";
import { itemDetailPlanErrorLabel } from "@/lib/takeoff/item-detail-labels";
import { canChooseEntryScope } from "@/lib/takeoff/item-entry-choice";
import { fetchItemLine, fetchItemTable, itemReviewStaleLines } from "@/lib/takeoff/item-table-client";
import { ITEM_INELIGIBILITY_LABELS } from "@/lib/takeoff/item-table-labels";
import { attestedTakeoffPlanHref, takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import { isSquareMetreUnit } from "@/lib/takeoff/vectors/room-outline-summary";

import { preparationReturnHref, previousPreparationView, rememberPreparationView } from "./preparation-atelier";
import styles from "./AtelierTypography.module.css";
import { usePreparationCount } from "./count-marks/PreparationCount";
import { CountComparisonModes } from "./count-marks/CountComparison";
import { AtelierCountReview } from "./count-marks/AtelierCountReview";
import { isRightRefusal } from "./item-detail/useCompletions";
import { TakeoffVectorViewer, type RoomOutlineReportPayload, type TakeoffVectorViews } from "./review/TakeoffVectorViewer";
import { ATELIER_COUNT_PARAM, ATELIER_REVIEW_PARAM, ATELIER_REVIEW_VALUE, atelierCountProof, atelierProofs, createAtelierPlanVisits, createAtelierReviewNavigation,
  manualSheets, readAtelierItemTableAddress, readAtelierOpeningItemId, returnToAtelierReview, type AtelierProof } from "./atelier-review-navigation";
import { AtelierCompactTrail, AtelierTopStart, AtelierPosteFrame, AtelierPosteLink, AtelierPostePanel, AtelierPostsTable, AtelierSheetTabs, AtelierStrip, atelierPostPick, useAtelierSheetFocus,
  type AtelierSheet } from "./atelier/AtelierFrameParts";
import { sheetDimensions } from "@/lib/takeoff/sheet-dimension";
import { VisibleSheetDimensionCheck } from "./atelier/SheetDimensionCheck";
import { AffaireReviewList } from "./atelier/AffaireReviewList";
import { useAtelierLayout, useAtelierPanels } from "./atelier/atelier-layout";
import { useLeaveGuard } from "./atelier/useLeaveGuard";
import { createTakeoffToolViewStore, TakeoffToolViewContext } from "./takeoff-tool-view";
import type { AtelierSdkPilotProps } from "./AtelierSdkPilot";

const EMPTY_VECTOR_VIEWS: TakeoffVectorViews = new Map();

function useWorkshopProofPlan(projectId: string, viewerKey: string,
  target: { itemId: string; jobId: string; answerId: string; answerRevision: string; planKey: string } | null): ItemDetailPlanResolution {
  const { data: view, error } = useSWR(target ? ["atelier-proof-plan", projectId, viewerKey, target] as const : null,
    ([, project, , request]) => fetchItemDetailPlan(project, { itemId: request.itemId, jobId: request.jobId, planKey: request.planKey, source: null }));
  if (!target) return { state: "none" };
  if (error) {
    const failure = error instanceof ItemDetailPlanError ? error : null;
    // SWR reads the plan again on its own here: no button, so no « Réessayez. ».
    return { state: "error", message: itemDetailPlanErrorLabel(failure?.code ?? null, failure?.status ?? null, false) };
  }
  if (!view) return { state: "loading" };
  if (view.reading?.answer?.answerId !== target.answerId || !view.plan.planFileId || view.document.kind === "dossier" ||
    (view.document.kind === "unavailable" && view.document.reason === "several_copies")) {
    return { state: "error", message: "Cette réponse ne désigne plus ce plan pour ce poste." };
  }
  return { state: "ready", view };
}

function WorkshopSourcePdf({ projectId, resolution, page, evidence, vectorState, atelierProof, workshopZoom, attestedJobId }: {
  projectId: string;
  /** The reading whose attested copy is shown, when the resolution names none (opened from an analysis point). */
  attestedJobId?: string;
  atelierProof?: { query: string; answerRevision: string; visitId: number }; workshopZoom?: { value: number; set: (zoom: number) => void };
  resolution: ItemDetailPlanResolution; page: number; evidence?: string | null; vectorState: "missing" | "unavailable";
}) {
  return <section aria-label="PDF source de la preuve" data-workshop-plan className={styles.sourcePdf}>
    <p role="status" className={`typo-data ${styles.sourceEvidence}`}>
      {vectorState === "missing" ? "Aucune lecture vectorielle sur cette page." : "La lecture vectorielle n'a pas pu être chargée."}
      {evidence && <> - {evidence}</>}
      {vectorState === "missing" && <span className="block">{ATELIER_NO_LOCATION}</span>}
    </p>
    <ItemDetailPlanPane resolution={resolution} page={page} pagesOfInterest={[page]} requestedMissing={false} fitFrame
      atelierProof={atelierProof} workshopZoom={workshopZoom} attestedJobId={attestedJobId}
      layer={(frame) => <IdenticalSymbolsLayer frame={frame} projectId={projectId} />}
      emptyMessage="Aucune référence de plan pour cette preuve." />
  </section>;
}

export function AffaireQuantityReview({ projectId, name, acceptedAmount, viewerKey, openerViewerKey, analysisProof, sdkPilot, sdkTestTransport }: {
  projectId: string; name: string; acceptedAmount: string | null; viewerKey: string; openerViewerKey: string; sdkPilot: boolean; sdkTestTransport: boolean; analysisProof?: TakeoffAnalysisPointProof | null;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const fromAnalysis = analysisProof !== undefined;
  const proofPage = analysisProof?.page;
  const query = params.toString();
  const inReview = !fromAnalysis && params.get(ATELIER_REVIEW_PARAM) === ATELIER_REVIEW_VALUE;
  const address = useMemo(() => readAtelierItemTableAddress(new URLSearchParams(query)), [query]);
  const [correction, setCorrection] = useState<LengthCorrection | null>(null);
  const [savedLength, setSavedLength] = useState<{ target: LengthCorrection; value: number } | null>(null);
  const pin = useRef<Pick<LengthCorrection, "projectId" | "itemId" | "listRevisionId"> | null>(null);
  const openItem = params.has("lecture") ? params.get("ligne") : null;
  const planScope = address.scope.kind === "plan" ? address.scope.planKey : null;
  useLayoutEffect(() => { pin.current = null; }, [projectId, viewerKey, openItem, planScope]);
  useLayoutEffect(() => {
    setCorrection(null);
    setSavedLength(null);
  }, [projectId, viewerKey, query]);
  const { data, error, mutate } = useSWR(fromAnalysis ? null : ["affaire-quantity-review", projectId, viewerKey, address], async () => {
    const options = { includeDpgfReference: true, includeProofPlanNames: true };
    const table = await fetchItemTable(projectId, address, true, options);
    // Resolving a gap may remove the current poste from the filtered page. Keep the same
    // sheet open with fresh data, without putting the poste back into the list of gaps.
    const target = pin.current;
    if (!target || target.projectId !== projectId || table.list?.revisionId !== target.listRevisionId
      || table.page.lines.some(line => line.itemId === target.itemId)) return { ...table, pinned: undefined };
    const focused = await fetchItemTable(projectId, {
      scope: address.scope, filter: {}, focusItemId: target.itemId, offset: 0, limit: address.limit,
    }, true, options);
    const pinned = focused.list?.revisionId === target.listRevisionId && focused.canReview === table.canReview
      ? focused.page.lines.find(line => line.itemId === target.itemId) : undefined;
    return { ...table, pinned, proofPlanNames: { ...focused.proofPlanNames, ...table.proofPlanNames } };
  });
  const rows = data?.page.lines ?? [];
  const countRequested = params.get(ATELIER_COUNT_PARAM) === "1";
  const tableSelection = rows.find(row => row.itemId === params.get("ligne"))
    ?? (data?.pinned?.itemId === openItem ? data?.pinned : undefined);
  const countItem = countRequested && address.scope.kind === "plan" ? tableSelection?.itemId : undefined;
  const { data: countDetail, error: countError, mutate: mutateCountDetail } = useSWR(countItem ? ["atelier-count-line", projectId, viewerKey, countItem] as const : null,
    ([, project, , item]) => fetchItemLine(project, item, true));
  const selected = countItem ? countDetail?.line : tableSelection;
  const selectedId = selected?.itemId;
  // In a plan's scope the gap to the DPGF is still the affaire's: the post is read once more over the whole affaire.
  const affaireItem = !fromAnalysis && params.has("lecture") && address.scope.kind === "plan" ? selectedId : undefined;
  const { data: affaireDetail, mutate: mutateAffaire } = useSWR(affaireItem ? ["atelier-affaire-line", projectId, viewerKey, affaireItem] as const : null,
    ([, project, , item]) => fetchItemLine(project, item));
  const reading = selected?.readings.find(entry => entry.answer?.answerId === params.get("lecture"));
  const page = proofPage?.number ?? Number(params.get("feuille"));
  const selectedAnswer = reading?.answer;
  const observation = selectedAnswer?.observations.find(entry => entry.page === page);
  const fromPreparation = !fromAnalysis && Boolean(preparationReturnHref(projectId, params));
  const readableSheet = observation || (fromPreparation && selectedAnswer && manualSheets(selectedAnswer).includes(page));
  const workshop = fromAnalysis || params.has("lecture");
  const countProof = selected && selectedAnswer ? atelierCountProof(selected, selectedAnswer.answerId, page) : null;
  const countMode = countRequested && countProof !== null;
  const [rightsWithdrawn, setRightsWithdrawn] = useState(false);
  const countRefused = useCallback((failure: unknown) => {
    if (!isRightRefusal(failure)) return false;
    setRightsWithdrawn(true);
    return true;
  }, []);
  const hidden = rightsWithdrawn || isRightRefusal(error) || isRightRefusal(countError);
  const resolution = useWorkshopProofPlan(projectId, viewerKey, !hidden && !fromAnalysis && workshop && selectedId && reading && selectedAnswer && (readableSheet || countMode)
    ? { itemId: selectedId, jobId: selectedAnswer.jobId, answerId: selectedAnswer.answerId, answerRevision: selectedAnswer.revision, planKey: reading.planKey } : null);
  const workshopPlan = resolution.state === "ready" ? resolution.view.plan : null;
  const planName = proofPage?.name ?? workshopPlan?.name;
  const proofChoice = (answerId: string, pageNumber: number, index: number) =>
    `${data?.proofPlanNames?.[answerId] ?? `Feuille ${index + 1}`} - p. ${pageNumber}`;
  const openingItemId = readAtelierOpeningItemId(params);
  const returnToItems = openingItemId ? atelierItemsReturnHref(projectId, params.toString(),
    { itemId: openingItemId, offset: data?.page.offset ?? address.offset }) : null;
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const workspace = useRef<HTMLElement>(null);
  // The workshop's panels: open by default as the width allows, then as the member leaves them (atelier-layout.ts).
  const register = workshop && !fromAnalysis && !countMode;
  const { panels, reset: resetPanels } = useAtelierPanels(useAtelierLayout(workspace, workshop), register);
  const enterMeasure = useRef(fromPreparation && params.get("mesurer") === "1");
  useLayoutEffect(() => {
    if (!enterMeasure.current || !register || !workshopPlan) return;
    enterMeasure.current = false;
    panels.set("settings", true);
  }, [register, workshopPlan, panels]);
  const owner = JSON.stringify([viewerKey, projectId, params.get("depuisPreparation"), planScope]);
  const [previousView] = useState(() => fromPreparation && params.get("reprendreAtelier") === "1"
    ? previousPreparationView(owner) : undefined);
  const countPosition = usePreparationCount(previousView?.count, fromPreparation && countRequested && openItem
    ? { owner, itemId: openItem, answerId: params.get("lecture")!, page } : null);
  const [filters, setFilters] = useState(previousView?.filters ?? INITIAL_REGISTER_FILTER);
  const [showQuantities, setShowQuantities] = useState(false);
  const [pickedByProof, setPickedByProof] = useState<ReadonlyMap<string, string>>(() => new Map());
  const revision = data?.list?.revisionId;
  const { data: snapshot, error: snapshotError } = useSWR(register && !hidden && !error && revision
    ? ["atelier-systems", projectId, viewerKey, revision] : null, () => fetchItemListSnapshot(projectId), { revalidateOnFocus: false });
  const registerItems = revision && snapshot?.current?.id === revision ? snapshot.current.items : undefined;
  const registerIndex = useMemo(() => new Map(registerItems?.map(item => [item.id, item])), [registerItems]);
  const correcting = correction && correction.projectId === projectId && correction.itemId === selectedId
    && correction.answerId === selectedAnswer?.answerId && correction.revision === selectedAnswer.revision
    && correction.listRevisionId === revision && data?.canReview && !hidden && !error && !reading?.sent;
  useLayoutEffect(() => {
    if (correction && !correcting) setCorrection(null);
  }, [correction, correcting]);
  const ownsFullscreen = useRef(false);
  const fullscreenButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  // Every way out of the sheet shown (its tabs, the posts, the trail's way back, the count's switch) goes through one
  // guard: unsaved count decisions, or on the plan a trace, a scale check or a deduction under way, hold it (F9). Its
  // note goes when what held the leave ends.
  const { guard: blocksNavigation, allowLeave, held: leaveHeld, clear: clearLeaveHeld } = useLeaveGuard();
  const sharedViews = useContext(TakeoffToolViewContext);
  const toolViews = useMemo(() => sharedViews ?? createTakeoffToolViewStore(), [sharedViews]);
  const [scope, setScope] = useState<AbortController | null>(null);
  // « Mesurer une pièce » asked for by the address (the shortcut of the poste's screen), once.
  const roomAsk = useAtelierRoomAsk(params);
  const [visits] = useState(createAtelierPlanVisits);
  const [visit, setVisit] = useState(() => visits.update(query));
  const navigateReview = useCallback((next: string, replace: boolean) => {
    const previous = visits.read();
    const nextVisit = visits.update(next);
    setVisit(nextVisit);
    if (!previous && nextVisit) {
      resetPanels();
      setShowQuantities(false);
      setFilters(INITIAL_REGISTER_FILTER);
      setFullscreenError(false);
    }
    if (replace) window.history.replaceState(null, "", "?" + next);
    else window.history.pushState(null, "", "?" + next);
  }, [visits, resetPanels]);
  useLayoutEffect(() => {
    let lifetime = new AbortController();
    setScope(lifetime);
    const restore = () => setVisit(visits.update(new URLSearchParams(window.location.search).toString(), true));
    const suspend = () => { visits.dispose(); lifetime.abort(); };
    const show = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      lifetime = new AbortController();
      setScope(lifetime);
      restore();
    };
    window.addEventListener("popstate", restore);
    window.addEventListener("pagehide", suspend);
    window.addEventListener("pageshow", show);
    return () => {
      window.removeEventListener("popstate", restore);
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", show);
      suspend();
    };
  }, [visits]);
  useLayoutEffect(() => { setVisit(visits.update(query)); }, [visits, query]);
  useLayoutEffect(() => {
    if (scope && inReview) return toolViews?.publish("atelierScope", scope.signal);
  }, [scope, inReview, toolViews]);
  const proofKey = [selectedId, selectedAnswer?.answerId, selectedAnswer?.revision, reading?.planKey, page].join(":");
  const [roomReportDraft, setRoomReportDraft] = useState<{
    id: string;
    proofKey: string;
    areaM2: number;
    unit: string;
    proof: string;
  } | null>(null);
  const [roomReportNotice, setRoomReportNotice] = useState<{
    proofKey: string;
    tone: "success" | "info" | "danger";
    text: string;
  } | null>(null);
  const [roomReportLocked, setRoomReportLocked] = useState(false);
  const [vectorViewsByProof, setVectorViewsByProof] = useState<ReadonlyMap<string, TakeoffVectorViews>>(() => previousView?.vectors ?? new Map());
  const [pdfZoomByProof, setPdfZoomByProof] = useState<ReadonlyMap<string, number>>(() => previousView?.zoom ?? new Map());
  const setVectorViews = useCallback((update: SetStateAction<TakeoffVectorViews>) => {
    setVectorViewsByProof(current => {
      const previous = current.get(proofKey) ?? EMPTY_VECTOR_VIEWS;
      const next = typeof update === "function" ? update(previous) : update;
      return next === previous ? current : new Map(current).set(proofKey, next);
    });
  }, [proofKey]);
  const setPdfZoom = useCallback((zoom: number) => {
    setPdfZoomByProof(current => (current.get(proofKey) ?? 1) === zoom ? current : new Map(current).set(proofKey, zoom));
  }, [proofKey]);
  const navigation = useMemo(() => scope && inReview && data && !error && !hidden ? createAtelierReviewNavigation({ projectId, query, data, countLine: countDetail?.line, pinnedLine: data.pinned,
    location: () => new URL(window.location.href),
    lifetime: () => scope.signal,
    navigate: navigateReview,
    visits,
    canLeavePlan: () => !correction && !blocksNavigation.current?.(),
  }) : null, [scope, inReview, projectId, query, data, error, hidden, countDetail, navigateReview, visits, blocksNavigation, correction]);
  useLayoutEffect(() => {
    if (navigation) return toolViews?.publish("atelier", navigation);
  }, [toolViews, navigation]);
  const [Pilot, setPilot] = useState<ComponentType<AtelierSdkPilotProps> | null>(null);
  const loadPilot = sdkPilot && !!navigation;
  useEffect(() => {
    if (!loadPilot) return;
    let active = true;
    void import("./AtelierSdkPilot").then(({ AtelierSdkPilot }) => {
      if (active) setPilot(() => AtelierSdkPilot);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [loadPilot]);
  const pilot = sdkPilot && Pilot && navigation && <Pilot navigation={navigation} testTransport={sdkTestTransport} />;
  const visitId = visit?.query === query ? visit.id : undefined;
  const unavailable = resolution.state === "error" ? resolution.message : null;
  const answerRevision = selectedAnswer?.revision;
  useEffect(() => {
    if (unavailable && visitId !== undefined && answerRevision !== undefined) {
      return toolViews?.publish("atelierPlan", { query, answerRevision, visitId, name: null, painted: false, unavailable });
    }
  }, [toolViews, query, answerRevision, visitId, unavailable]);
  // The keyboard as another sheet shows: back to « Liste des postes » for a sheet picked there, once its list is shown, else to the
  // workshop's heading (useAtelierSheetFocus); out of the workshop, to the post's opener.
  const shownAnswerId = reading?.answer?.answerId;
  const sheetFocus = useAtelierSheetFocus(heading, {
    workshop, shown: atelierPostPick({ itemId: selectedId ?? "", answerId: shownAnswerId ?? "", page }),
    waiting: !fromAnalysis && ((!data && !error) || (Boolean(countItem) && !countDetail && !countError) || resolution.state === "loading"),
    postsShown: !fromAnalysis && !countMode && resolution.state === "ready" && Boolean(readableSheet && workshopPlan?.planFileId),
  });
  useEffect(() => {
    if (!workshop && selectedId) opener.current?.focus();
  }, [workshop, selectedId, shownAnswerId, page]);

  useEffect(() => {
    if (!workshop) return;

    function syncFullscreen() {
      if (!ownsFullscreen.current) return;
      const current = document.fullscreenElement === document.documentElement;
      ownsFullscreen.current = current;
      setFullscreen(current);
      fullscreenButton.current?.focus({ preventScroll: true });
    }

    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => {
      document.removeEventListener("fullscreenchange", syncFullscreen);
      if (ownsFullscreen.current) {
        ownsFullscreen.current = false;
        setFullscreen(false);
        if (document.fullscreenElement === document.documentElement) void document.exitFullscreen().catch(() => undefined);
      }
    };
  }, [workshop]);

  async function toggleFullscreen() {
    setFullscreenError(false);
    try {
      if (ownsFullscreen.current) {
        await document.exitFullscreen();
      } else {
        ownsFullscreen.current = true;
        await document.documentElement.requestFullscreen();
      }
    } catch {
      ownsFullscreen.current = document.fullscreenElement === document.documentElement;
      setFullscreenError(true);
    }
  }

  function backToReview() {
    if (!allowLeave()) return;
    navigateReview(returnToAtelierReview(query), false);
    resetPanels();
    setFullscreenError(false);
  }
  // The way back, in the middle of the trail: to the analyses, to the posts the workshop was opened from, or to the
  // review. Each keeps unsaved count decisions; the review is this page at another address, so it moves itself.
  // The way back at the start of the workshop's trail: its link's name says where it leads (« Revue » → « Revenir à la
  // revue de l’affaire »); following it may keep the page where it is (work not saved) or move it itself.
  const savedObject = fromPreparation ? selectedAnswer?.observations.find(entry =>
    entry.page === page && entry.vectorItemId === params.get("objetAtelier"))?.vectorItemId : null;
  const selectedVector = pickedByProof.get(proofKey) ?? savedObject ?? null;
  const preparation = fromPreparation && preparationReturnHref(projectId, params, selectedVector);
  const back: { label: string; href: string; name: string; onNavigate?: (event: { preventDefault: () => void }) => void } | null
    = !workshop ? null
    : fromAnalysis ? { label: "Analyses", href: atelierAnalysisReturnHref(projectId, query), name: "Revenir aux analyses" }
    : preparation ? { label: "Préparation", href: preparation, name: "Revenir à la préparation du métré",
      onNavigate: event => {
        if (correction || !allowLeave()) { event.preventDefault(); return; }
        rememberPreparationView(owner, { filters, vectors: vectorViewsByProof, zoom: pdfZoomByProof,
          count: countMode ? countPosition.selection.current.selected : undefined });
      } }
    : returnToItems && openingItemId ? { label: "Postes", href: returnToItems, name: "Revenir aux postes", onNavigate: event => {
      if (!allowLeave()) { event.preventDefault(); return; }
      rememberItemDetailOpener(projectId, openerViewerKey, new URL(returnToItems, window.location.origin).search, openingItemId, "label");
    } }
    : { label: "Revue", href: "?" + returnToAtelierReview(query), name: "Revenir à la revue de l'affaire", onNavigate: event => {
      event.preventDefault();
      backToReview();
    } };
  if (hidden) return <p role="alert" className={styles.readingStatus}>L&apos;accès à cet atelier de métré est indisponible.</p>;
  if (workshop) {
    // The sheets of the post: the pages its answers read (the count's pages in the count), the one shown selected.
    const current = `${selectedAnswer?.answerId ?? "analyse"}:${page}`;
    const sheetTargets = new Map<string, AtelierProof>();
    const sheets: AtelierSheet[] = [];
    if (fromAnalysis) {
      if (proofPage) sheets.push({ value: current, plan: proofPage.name, page });
    } else if (countMode && selected) {
      for (const { answer, planName: plan } of selected.readings) {
        if (!answer) continue;
        for (const sheetPage of [...new Set([...answer.searchedPages, ...answer.unreadablePages])].sort((a, b) => a - b)) {
          const target = atelierCountProof(selected, answer.answerId, sheetPage);
          if (!target) continue;
          sheetTargets.set(`${answer.answerId}:${sheetPage}`, target);
          sheets.push({ value: `${answer.answerId}:${sheetPage}`, plan, page: sheetPage });
        }
      }
    } else if (tableSelection) {
      atelierProofs(tableSelection, returnToItems && address.scope.kind === "plan" ? address.scope.planKey : undefined, fromPreparation).forEach((target, index) => {
        const value = `${target.answerId}:${target.page}`;
        sheetTargets.set(value, target);
        const answer = tableSelection.readings.find(entry => entry.answer?.answerId === target.answerId)?.answer;
        const drawing = answer?.drawingPages?.find(entry => entry.page === target.page);
        sheets.push({ value, page: target.page, kind: drawing && drawingLabels[drawing.kind],
          plan: (value === current ? planName : null) ?? data?.proofPlanNames?.[target.answerId] ?? `Feuille ${index + 1}` });
      });
    }
    if (planName && !sheets.some(sheet => sheet.value === current)) sheets.unshift({ value: current, plan: planName, page });
    const openSheet = (value: string) => {
      const target = sheetTargets.get(value);
      if (!target) return;
      if (!countMode) { if (allowLeave()) navigation?.open(target); }
      else if (target.answerId === selectedAnswer?.answerId || allowLeave()) navigation?.openCount(target);
    };
    const backLink = back?.href && <Link href={back.href} aria-label={back.name} scroll={false} onNavigate={back.onNavigate}>{back.label}</Link>;
    // The workshop's trail starts its top row, before the sheets: no line of its own over the plan, and gone with the
    // row's start in « Plan seul ». After the plan in the tree: from the title, the keyboard reaches the plan first.
    const trail = <AtelierCompactTrail>
      <Link href="/dashboard/affaires">Affaires</Link>
      <span aria-hidden="true">/</span>
      <Link href={`/dashboard/affaires/${projectId}`} title={name}><OneLine>{name}</OneLine></Link>
      <span aria-hidden="true">/</span>
      {backLink}
      <span aria-hidden="true">/</span>
      <span aria-current="page">Atelier de métré</span>
    </AtelierCompactTrail>;
    const top = <AtelierTopStart trail={trail}
      sheets={sheets.length > 0 ? <AtelierSheetTabs sheets={sheets} value={current} onSelect={openSheet} /> : null} />;
    // From the count, « Vue du plan » opens the sheet the answer observed the post on, this page first. An answer that
    // opened by hand has its attested sheets even before the first observation.
    const countTargets = countMode && tableSelection && countProof ? atelierProofs(tableSelection, undefined, fromPreparation) : [];
    const planView = countTargets.find(({ answerId, page: targetPage }) => answerId === countProof?.answerId && targetPage === page)
      ?? countTargets.find(({ answerId }) => answerId === countProof?.answerId);
    const add = !fromAnalysis && data?.canReview ? (
        <AddManualPosteButton
          projectId={projectId}
          compact
          size="sm"
          variant="ghost"
          onAdded={() => { void mutate(); }}
          onOpenPoste={(itemId) => {
            if (allowLeave()) router.push(takeoffItemDetailHref({ projectId, itemId }));
          }}
        />
      ) : undefined;
    const strip = (extraAction: ReactNode) => <AtelierStrip name={name} extraAction={extraAction}
      count={countProof && workshopPlan?.planFileId && navigation && (!countMode || planView) ? { pressed: countMode, toggle: () => {
        if (!allowLeave()) return;
        if (!countMode) navigation.openCount(countProof);
        else if (planView) navigation.open(planView);
      } } : null}
      fullscreen={!fromAnalysis || proofPage ? { on: fullscreen, ref: fullscreenButton, toggle: () => void toggleFullscreen() } : null} />;
    const topEnd = strip(countMode ? <><CountComparisonModes />{add}</> : add);
    // Never report a replacement reading as corrected, even if the old row was saved.
    const confirmedLength = savedLength && selectedAnswer?.answerId === savedLength.target.answerId
      && selectedAnswer.revision === savedLength.target.revision && reading?.planKey === savedLength.target.planKey
      && revision === savedLength.target.listRevisionId && !error
      && selectedAnswer.observations.some(o => o.page === page && o.role === "contribution"
        && o.observationId === savedLength.target.observation.observationId
        && o.takeoffItemId === savedLength.target.observation.takeoffItemId && !o.row?.isExcluded
        && o.row?.unit === savedLength.target.observation.row?.unit && o.row?.quantity === savedLength.value);
    const notice = <>
      {savedLength && (confirmedLength ? <WorkspaceNote role="status">Longueur enregistrée. Le relevé reste à vérifier.</WorkspaceNote>
        : <WorkspaceNote role="alert" tone="warning">La correction ne peut pas être confirmée sur la lecture en cours. Vérifiez le poste avant de poursuivre.</WorkspaceNote>)}
      {fullscreenError && <WorkspaceNote>Le plein écran est indisponible dans cette fenêtre.</WorkspaceNote>}
      {leaveHeld ? <WorkspaceNote tone="warning">{countMode ? "Enregistrez les décisions de comptage avant de quitter cette revue."
        : "Validez ou annulez d'abord ce qui est en cours sur le plan (suivi de conduite, contrôle d'échelle ou déduction)."}</WorkspaceNote> : null}
    </>;
    // A state without a plan to show keeps the frame: the sheets, the strip and the note that says why.
    const frame = (note: ReactNode) => <Workspace canvasLabel="Plan" canvas={null} top={top} topEnd={topEnd}
      notice={<>{notice}{note}</>} />;
    const activeRoomReport = roomReportDraft?.proofKey === proofKey ? roomReportDraft : null;
    const activeRoomNotice = roomReportNotice?.proofKey === proofKey ? roomReportNotice : null;
    const activeRoomReportLocked = activeRoomReport !== null && roomReportLocked;
    const posteUnit = selected ? (selected.expectedUnit ?? selected.retained?.unit ?? selected.observed?.unit ?? null) : null;
    const roomReportDisabledReason = !selected || !data
      ? null
      : activeRoomReportLocked
        ? uiString("Une saisie de report est en cours sur ce poste.")
        : !data.canReview
          ? uiString("Lecture seule : un opérateur du métré de l'affaire décide de ce poste.")
          : reading?.sent
            ? uiString("Ce plan est déjà envoyé au devis.")
            : !isSquareMetreUnit(posteUnit)
              ? uiString("Unité du poste incompatible ({unit}) : le report attend des m².").replace("{unit}", posteUnit ?? "")
              : !canChooseEntryScope(selected)
                ? uiString("Ce poste n'admet pas de saisie manuelle sur cette portée.")
                : null;
    const roomReportTarget = selected && !fromAnalysis ? {
      posteLabel: selected.label,
      unit: posteUnit,
      canReport: roomReportDisabledReason === null,
      disabledReason: roomReportDisabledReason,
      onReport: (payload: RoomOutlineReportPayload) => {
        if (activeRoomReportLocked) return;
        setRoomReportNotice(null);
        setRoomReportDraft({
          id: crypto.randomUUID(),
          proofKey,
          areaM2: payload.areaM2,
          unit: posteUnit?.trim() || "m²",
          proof: payload.proof,
        });
        panels.set("poste", true);
      },
    } : undefined;
    const dimension = selected && !countMode && selectedAnswer && workshopPlan?.planFileId
      ? sheetDimensions(selected).find(d => d.answerId === selectedAnswer.answerId && d.revision === selectedAnswer.revision && d.page === page)
      : null;
    const poste = selected && !fromAnalysis ? (
      <>
        <AtelierPostePanel line={selected} showQuantities={!register || showQuantities} listOrigin={data?.listOrigin} affaireLine={affaireDetail?.line}
          wholeAffaire={address.scope.kind !== "plan"} sheet={planName ? `${planName} - p. ${page}` : null}
          shown={selectedAnswer ? { answerId: selectedAnswer.answerId, page } : null} />
        {dimension && visitId !== undefined && <VisibleSheetDimensionCheck key={proofKey} sheet={dimension}
          store={toolViews} query={query} visitId={visitId} />}
        {activeRoomNotice && (
          <div className={workspaceContent.body}>
            <p role={activeRoomNotice.tone === "danger" ? "alert" : "status"}
              className={activeRoomNotice.tone === "danger" ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
              {activeRoomNotice.text}
            </p>
          </div>
        )}
        {activeRoomReport && (
          <div className={workspaceContent.body}>
            <EntryDialog
              key={activeRoomReport.id}
              projectId={projectId}
              viewScope={reading ? { kind: "plan", planKey: reading.planKey } : address.scope}
              inline
              values={[{ line: selected, quantity: activeRoomReport.areaM2, unit: activeRoomReport.unit }]}
              initial={{
                planKey: reading?.planKey,
                category: "documented_calculation",
                note: activeRoomReport.proof,
              }}
              onLockChange={setRoomReportLocked}
              onRefused={countRefused}
              onClose={() => {
                setRoomReportLocked(false);
                setRoomReportDraft((current) => (current?.id === activeRoomReport.id ? null : current));
              }}
              onFinished={(result, batch, failure) => {
                setRoomReportLocked(false);
                setRoomReportDraft((current) => (current?.id === activeRoomReport.id ? null : current));
                if (isRightRefusal(failure) && countRefused(failure)) return;
                const uncertain = batch.rows.some(row => row.state === "État inconnu");
                if (failure || uncertain) {
                  const message = isTakeoffApiError(failure) && failure.code === "TAKEOFF_DPGF_REFERENCE_CHANGED"
                    ? failure.message
                    : itemReviewStaleLines(failure)
                      ? uiString("Le poste a changé. Vérifiez la saisie après relecture.")
                      : uiString("La saisie n'a pas été confirmée. Vérifiez le poste après relecture.");
                  setRoomReportNotice({ proofKey, tone: "danger", text: message });
                } else if (result.applied.length > 0) {
                  setRoomReportNotice({ proofKey, tone: "success", text: uiString("Quantité reportée et enregistrée sur le poste.") });
                } else {
                  const skipped = result.skipped[0];
                  setRoomReportNotice({
                    proofKey,
                    tone: "info",
                    text: skipped
                      ? uiString("Rien n'a été appliqué : {reason}.").replace("{reason}", uiString(ITEM_INELIGIBILITY_LABELS[skipped.reason]))
                      : uiString("Rien n'a été appliqué."),
                  });
                }
                void mutate();
              }}
            />
          </div>
        )}
      </>
    ) : undefined;
    const posteHref = selected && selectedAnswer && reading ? takeoffItemDetailHref({ projectId, itemId: selected.itemId, answerId: selectedAnswer.answerId,
      jobId: selectedAnswer.jobId, planKey: reading.planKey, page, from: new URLSearchParams({ postePlan: reading.planKey }) }) + "#poste-detail-preuve" : null;
    const remember = (key: string, id: string) => setPickedByProof(previous => new Map(previous).set(key, id));
    const registerStatus = snapshotError || (snapshot && snapshot.current?.id !== revision)
      ? "Réseaux indisponibles pour cette révision." : !snapshot && revision ? "Lecture des réseaux…" : undefined;
    return (
      <section ref={workspace} aria-labelledby="titre-revue-atelier" data-layout="workbench" data-typography-workshop className={register ? `${styles.workshop} ${registerStyle.workbench}` : styles.workshop}
        onKeyDown={event => {
          if (event.key === "Escape" && !correction && !event.defaultPrevented && ownsFullscreen.current) {
            event.preventDefault();
            void document.exitFullscreen().catch(() => setFullscreenError(true));
          }
        }}>
        {pilot}
        <h1 id="titre-revue-atelier" ref={heading} tabIndex={-1} className="sr-only">Atelier de métré</h1>
        {correcting && correction && <RegisterCorrection target={correction} onRefused={countRefused}
            onClose={(result, value) => {
              setCorrection(null);
              if (result === "cancel") return;
              pin.current = correction;
              void mutate().then(() => {
                if (pin.current === correction && value !== undefined && visits.read()?.query === query) {
                  setSavedLength({ target: correction, value });
                }
              });
              if (affaireItem) void mutateAffaire();
            }} />}
        <div className={styles.stage}>
          {fromAnalysis ? (analysisProof && proofPage
            ? <TakeoffVectorViewer key={params.get(TAKEOFF_ANALYSIS_POINT_PARAM)} jobId={proofPage.jobId} planSetId={null} projectId={projectId} sourcePage={page}
              sourcePlanFileId={proofPage.fileId} focusItemIds={proofPage.vectorItemIds} attestedPlan fill readOnly
              questionsAt={{ projectId, jobId: proofPage.jobId }}
              renderSourcePdf={vectorState => <WorkshopSourcePdf projectId={projectId} page={page} vectorState={vectorState}
                attestedJobId={proofPage.jobId} resolution={{ state: "ready", view: {
                plan: { key: proofPage.fileId, name: proofPage.name, planFileId: proofPage.fileId, generation: null,
                  contentSha256: null, pageCount: null, pagesRead: [page] },
                reading: null, document: { kind: "attested", href: attestedTakeoffPlanHref(proofPage.jobId, proofPage.fileId) },
              } }} />}
              workshop={{ root: workspace, panels, top, topEnd, notice, postLabel: analysisProof.label,
                posts: <p className={styles.postsNote}>{analysisProof.label}</p> }} />
            : frame(<WorkspaceNote>{analysisProof
              ? `${analysisProof.label} - ${analysisProof.unavailable ? "La feuille d'origine est indisponible." : "Aucun emplacement repéré pour ce poste."}`
              : "Ce poste n'est plus disponible dans cette lecture."}</WorkspaceNote>))
          : error || !data ? frame(<WorkspaceNote role={error ? "alert" : "status"} tone={error ? "danger" : "neutral"}>
            {error ? "Impossible de lire les postes de cette affaire." : "Chargement des postes…"}</WorkspaceNote>)
          : countItem && !countDetail ? frame(<WorkspaceNote role={countError ? "alert" : "status"} tone={countError ? "danger" : "neutral"}>
            {countError ? "Impossible de lire les plans du poste à compter." : "Chargement des plans du poste à compter…"}</WorkspaceNote>)
          : countMode && selected && selectedAnswer && reading && posteHref ? <AtelierCountReview key={selected.itemId} projectId={projectId} line={selected} reading={reading} answer={selectedAnswer}
            position={countPosition.address ? countPosition : undefined}
            page={page} resolution={resolution} canReview={countDetail?.canReview ?? data.canReview} blocksNavigation={blocksNavigation} onRefused={countRefused}
            proof={visitId === undefined ? undefined : { query, answerRevision: selectedAnswer.revision, visitId }}
            confirmationHref={posteHref} frame={{ top, topEnd, notice, poste: poste && <AtelierPosteFrame panels={panels}
              footer={<AtelierPosteLink href={posteHref} blocksNavigation={blocksNavigation} />}>{poste}</AtelierPosteFrame> }}
            onPage={(answerId, nextPage) => {
              const next = atelierCountProof(selected, answerId, nextPage);
              if (next && (answerId === selectedAnswer.answerId || allowLeave())) navigation?.openCount(next);
            }} onSaved={() => { clearLeaveHeld(); void mutate(); if (countItem) void mutateCountDetail(); }} />
          : resolution.state === "loading" ? frame(<WorkspaceNote>Chargement du plan de la réponse…</WorkspaceNote>)
          : resolution.state === "error" ? frame(<WorkspaceNote>{resolution.message}</WorkspaceNote>)
          : selected && selectedAnswer && readableSheet && workshopPlan?.planFileId ? <TakeoffToolViewContext.Provider value={toolViews}>
            <TakeoffVectorViewer key={`${proofKey}:${workshopPlan.planFileId}:${visitId ?? ""}`}
            jobId={selectedAnswer.jobId} planSetId={null} projectId={projectId} sourcePage={page} sourcePlanFileId={workshopPlan.planFileId} sourceName={workshopPlan.name ?? undefined}
            renderSourcePdf={vectorState => <WorkshopSourcePdf projectId={projectId} resolution={resolution} vectorState={vectorState} page={page} evidence={showQuantities ? observation?.evidence ?? null : null}
              atelierProof={visitId === undefined ? undefined : { query, answerRevision: selectedAnswer.revision, visitId }}
              workshopZoom={{ value: pdfZoomByProof.get(proofKey) ?? 1, set: setPdfZoom }} />}
            workshop={{ root: workspace, panels, top: trail, topEnd, notice, postLabel: selected.label, answerRevision: selectedAnswer.revision, visitId,
              register: posteHref && reading ? {
                itemId: selected.itemId,
                head: <RegisterHeading line={selected} system={registerSystem(registerIndex.get(selected.itemId)).name}
                  sheets={sheets} current={current} onSelect={openSheet} href={posteHref} allowLeave={allowLeave} />,
                add,
                strip: vector => strip(<RegisterModes panels={panels} show={showQuantities} change={setShowQuantities}
                  measure={() => {
                    if (vector) panels.set("settings", true);
                    else if (allowLeave()) router.push(posteHref);
                  }} />),
                showQuantities,
                current: selectedVector,
                remember: id => remember(proofKey, id),
                observations: selectedAnswer.observations.filter(entry => entry.page === page),
                matches: id => registerMatches(data.pinned === selected ? [selected, ...rows] : rows, selectedAnswer.jobId, page, reading.planKey, id),
                open: (target, id) => {
                  if (!navigation || !allowLeave() || !navigation.open(target)) return;
                  const key = [target.itemId, target.answerId, target.answerRevision, reading.planKey, target.page].join(":");
                  // An explicit choice from the drawing requests a new focus on that trace.
                  // Ordinary tab changes keep their stored zoom and position.
                  setVectorViewsByProof(previous => {
                    if (!previous.has(key)) return previous;
                    const next = new Map(previous);
                    next.delete(key);
                    return next;
                  });
                  remember(key, id);
                  setFilters(INITIAL_REGISTER_FILTER);
                },
                evidence: (ids, inspect) => <RegisterEvidence answer={selectedAnswer} page={page} show={showQuantities} ids={ids}
                  current={selectedVector} inspect={inspect} projectId={projectId} allowLeave={allowLeave}
                  canCorrect={data.canReview && !reading.sent}
                  correctLength={revision && canEditLength(selected, reading) ? (row, number, linked) => {
                    setSavedLength(null);
                    setCorrection({ projectId, itemId: selected.itemId, listRevisionId: revision, label: selected.label,
                      planKey: reading.planKey, planName: planName ?? "Plan affiché", jobId: selectedAnswer.jobId,
                      answerId: selectedAnswer.answerId, revision: selectedAnswer.revision, observation: row, number, linked });
                  } : undefined} />,
              } : undefined,
              vectorViews: vectorViewsByProof.get(proofKey) ?? EMPTY_VECTOR_VIEWS, setVectorViews, blocksNavigation, poste,
              posteFooter: posteHref ? <AtelierPosteLink href={posteHref} blocksNavigation={blocksNavigation} /> : undefined,
              posts: <AtelierPostsTable rows={rows} selected={{ itemId: selected.itemId, answerId: selectedAnswer.answerId, page }}
                register={{ includeManual: fromPreparation, index: registerIndex, showQuantities, filters, change: setFilters, total: data.page.total,
                  status: registerStatus, onDetail: itemId => {
                    if (allowLeave()) router.push(takeoffItemDetailHref({ projectId, itemId }));
                  } }}
                sections={address.filter.sections} gapReview={address.filter.gap === "review"}
                planKey={returnToItems && address.scope.kind === "plan" ? address.scope.planKey : undefined}
                proofName={proofChoice} picked={sheetFocus.picked} open={target => sheetFocus.pick(target, () => {
                  if (!navigation || !allowLeave()) return false;
                  navigation.open(target);
                  return true;
                })} /> }}
            roomReportTarget={roomReportTarget}
            reviewQuery={query} proofSelection={{ id: params.get("preuve"), select: id => { navigation?.selectReceipt(id); } }} focusItemIds={selectedAnswer.observations.filter(entry => entry.page === page).flatMap(entry => entry.vectorItemId ? [entry.vectorItemId] : [])}
            questionsAt={{ projectId, jobId: selectedAnswer.jobId }}
            onRoomOutlineSaved={() => { void mutate(); }} roomAsked={roomAsk.asked} onRoomAskSettled={roomAsk.settle} attestedPlan fill />
          </TakeoffToolViewContext.Provider>
          : frame(<WorkspaceNote>{reading?.answer ? "La réponse ne désigne pas cette page." : "Aucune réponse de cette analyse pour ce poste."}{" "}
            {returnToItems ? "Revenez aux postes pour choisir une autre lecture." : "Revenez à la revue pour choisir la feuille."}</WorkspaceNote>)}
        </div>
      </section>
    );
  }

  return <AffaireReviewList viewer={viewerKey} projectId={projectId} name={name} acceptedAmount={acceptedAmount} data={data} error={error} address={address}
    navigation={navigation} opener={{ itemId: selectedId ?? null, ref: opener }} sheetName={proofChoice} pilot={pilot}
    canAddPoste={Boolean(data?.canReview)}
    onPosteAdded={() => { void mutate(); }}
    onOpenPoste={(itemId) => router.push(takeoffItemDetailHref({ projectId, itemId }))} />;
}
