"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode, type SetStateAction } from "react";
import useSWR from "swr";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { OneLine } from "@/components/ui/one-line";
import { Workspace, WorkspaceNote } from "@/components/workspace";
import { ItemDetailPlanPane, type ItemDetailPlanResolution } from "./item-detail/ItemDetailPlanPane";
import { rememberItemDetailOpener } from "./item-detail/ItemDetailOpenerFocus";
import type { TakeoffAnalysisPointProof } from "@/lib/takeoff/analysis-settings-contract";
import { ATELIER_NO_LOCATION, atelierAnalysisReturnHref, atelierItemsReturnHref,
  TAKEOFF_ANALYSIS_POINT_PARAM } from "@/lib/takeoff/atelier-proof";
import { fetchItemDetailPlan, ItemDetailPlanError } from "@/lib/takeoff/item-detail-client";
import { itemDetailPlanErrorLabel } from "@/lib/takeoff/item-detail-labels";
import { fetchItemLine, fetchItemTable } from "@/lib/takeoff/item-table-client";
import { attestedTakeoffPlanHref, takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import { usePageTrail, type PageTrailItem } from "@/components/shell/page-trail";

import styles from "./AtelierTypography.module.css";
import { AtelierCountReview } from "./count-marks/AtelierCountReview";
import { isRightRefusal } from "./item-detail/useCompletions";
import { TakeoffVectorViewer, type TakeoffVectorViews } from "./review/TakeoffVectorViewer";
import { ATELIER_COUNT_PARAM, ATELIER_REVIEW_PARAM, ATELIER_REVIEW_VALUE, atelierCountProof, atelierProofs, createAtelierPlanVisits, createAtelierReviewNavigation, firstAtelierCountProof,
  readAtelierItemTableAddress, readAtelierOpeningItemId, returnToAtelierReview, type AtelierProof } from "./atelier-review-navigation";
import { AtelierCompactTrail, AtelierPosteFrame, AtelierPosteLink, AtelierPostePanel, AtelierPostsTable, AtelierSheetTabs, AtelierStrip,
  type AtelierSheet } from "./atelier/AtelierFrameParts";
import { useAtelierLayout, useAtelierPanels } from "./atelier/atelier-layout";
import { TakeoffToolViewContext } from "./takeoff-tool-view";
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

function WorkshopSourcePdf({ resolution, page, evidence, vectorState, atelierProof, workshopZoom }: {
  atelierProof?: { query: string; answerRevision: string; visitId: number }; workshopZoom?: { value: number; set: (zoom: number) => void };
  resolution: ItemDetailPlanResolution; page: number; evidence?: string | null; vectorState: "missing" | "unavailable";
}) {
  return <section aria-label="PDF source de la preuve" data-workshop-plan className={styles.sourcePdf}>
    <p role="status" className={`typo-data ${styles.sourceEvidence}`}>
      {vectorState === "missing" ? "Aucune lecture vectorielle sur cette page." : "La lecture vectorielle n’a pas pu être chargée."}
      {evidence && <> · {evidence}</>}
      {vectorState === "missing" && <span className="block">{ATELIER_NO_LOCATION}</span>}
    </p>
    <ItemDetailPlanPane resolution={resolution} page={page} pagesOfInterest={[page]} requestedMissing={false} fitFrame
      atelierProof={atelierProof} workshopZoom={workshopZoom}
      emptyMessage="Aucune référence de plan pour cette preuve." />
  </section>;
}

export function AffaireQuantityReview({ projectId, name, acceptedAmount, viewerKey, openerViewerKey, analysisProof, sdkPilot, sdkTestTransport }: {
  projectId: string; name: string; acceptedAmount: string | null; viewerKey: string; openerViewerKey: string; sdkPilot: boolean; sdkTestTransport: boolean; analysisProof?: TakeoffAnalysisPointProof | null;
}) {
  const params = useSearchParams();
  const fromAnalysis = analysisProof !== undefined;
  const proofPage = analysisProof?.page;
  const query = params.toString();
  const inReview = !fromAnalysis && params.get(ATELIER_REVIEW_PARAM) === ATELIER_REVIEW_VALUE;
  const address = useMemo(() => readAtelierItemTableAddress(new URLSearchParams(query)), [query]);
  const { data, error, mutate } = useSWR(fromAnalysis ? null : ["affaire-quantity-review", projectId, viewerKey, address], () =>
    fetchItemTable(projectId, address, true, { includeDpgfReference: true, includeProofPlanNames: true }));
  const rows = data?.page.lines ?? [];
  const countRequested = params.get(ATELIER_COUNT_PARAM) === "1";
  const tableSelection = rows.find(row => row.itemId === params.get("ligne"));
  const countItem = countRequested && address.scope.kind === "plan" ? tableSelection?.itemId : undefined;
  const { data: countDetail, error: countError, mutate: mutateCountDetail } = useSWR(countItem ? ["atelier-count-line", projectId, viewerKey, countItem] as const : null,
    ([, project, , item]) => fetchItemLine(project, item, true));
  const selected = countItem ? countDetail?.line : tableSelection;
  const selectedId = selected?.itemId;
  const reading = selected?.readings.find(entry => entry.answer?.answerId === params.get("lecture"));
  const page = proofPage?.number ?? Number(params.get("feuille"));
  const selectedAnswer = reading?.answer;
  const observation = selectedAnswer?.observations.find(entry => entry.page === page);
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
  const resolution = useWorkshopProofPlan(projectId, viewerKey, !hidden && !fromAnalysis && workshop && selectedId && reading && selectedAnswer && (observation || countMode)
    ? { itemId: selectedId, jobId: selectedAnswer.jobId, answerId: selectedAnswer.answerId, answerRevision: selectedAnswer.revision, planKey: reading.planKey } : null);
  const workshopPlan = resolution.state === "ready" ? resolution.view.plan : null;
  const planName = proofPage?.name ?? workshopPlan?.name;
  const proofChoice = (answerId: string, pageNumber: number, index: number) =>
    `${data?.proofPlanNames?.[answerId] ?? `Feuille ${index + 1}`} · p. ${pageNumber}`;
  const openingItemId = readAtelierOpeningItemId(params);
  const returnToItems = openingItemId ? atelierItemsReturnHref(projectId, params.toString(),
    { itemId: openingItemId, offset: data?.page.offset ?? address.offset }) : null;
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [unsavedCount, setUnsavedCount] = useState(false);
  const workspace = useRef<HTMLElement>(null);
  // The workshop's panels: open by default as the width allows, then as the member leaves them (atelier-layout.ts).
  const { panels, reset: resetPanels } = useAtelierPanels(useAtelierLayout(workspace, workshop));
  const ownsFullscreen = useRef(false);
  const fullscreenButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const blocksNavigation = useRef<(() => boolean) | null>(null);
  const toolViews = useContext(TakeoffToolViewContext);
  const [scope, setScope] = useState<AbortController | null>(null);
  const [visits] = useState(createAtelierPlanVisits);
  const [visit, setVisit] = useState(() => visits.update(query));
  const navigateReview = useCallback((next: string, replace: boolean) => {
    const previous = visits.read();
    const nextVisit = visits.update(next);
    setVisit(nextVisit);
    if (!previous && nextVisit) {
      resetPanels();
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
  const [vectorViewsByProof, setVectorViewsByProof] = useState<ReadonlyMap<string, TakeoffVectorViews>>(() => new Map());
  const [pdfZoomByProof, setPdfZoomByProof] = useState<ReadonlyMap<string, number>>(() => new Map());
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
  const navigation = useMemo(() => scope && inReview && data && !error && !hidden ? createAtelierReviewNavigation({ projectId, query, data, countLine: countDetail?.line,
    location: () => new URL(window.location.href),
    lifetime: () => scope.signal,
    navigate: navigateReview,
    visits,
    canLeavePlan: () => !blocksNavigation.current?.(),
  }) : null, [scope, inReview, projectId, query, data, error, hidden, countDetail, navigateReview, visits]);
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
  useEffect(() => {
    if (workshop) heading.current?.focus({ preventScroll: true });
    else if (selectedId) opener.current?.focus();
  }, [workshop, selectedId, reading?.answer?.answerId, page]);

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

  function allowCountNavigation() {
    const blocked = Boolean(countMode && blocksNavigation.current?.());
    setUnsavedCount(blocked);
    return !blocked;
  }
  function backToReview() {
    if (!allowCountNavigation()) return;
    navigateReview(returnToAtelierReview(query), false);
    resetPanels();
    setFullscreenError(false);
  }
  // The way back, in the middle of the trail: to the analyses, to the posts the workshop was opened from, or to the
  // review. Each keeps unsaved count decisions; the review is this page at another address, so it moves itself.
  const back: PageTrailItem | null = !workshop ? null
    : fromAnalysis ? { label: "Analyses", href: atelierAnalysisReturnHref(projectId, query), name: "Revenir aux analyses" }
    : returnToItems && openingItemId ? { label: "Postes", href: returnToItems, name: "Revenir aux postes", onNavigate: event => {
      if (!allowCountNavigation()) { event.preventDefault(); return; }
      rememberItemDetailOpener(projectId, openerViewerKey, new URL(returnToItems, window.location.origin).search, openingItemId, "label");
    } }
    : { label: "Revue", href: "?" + returnToAtelierReview(query), name: "Revenir à la revue de l’affaire", onNavigate: event => {
      event.preventDefault();
      backToReview();
    } };
  usePageTrail(hidden ? null : [
    { label: "Affaires", href: "/dashboard/affaires" },
    { label: name, href: `/dashboard/affaires/${projectId}` },
    ...(back ? [back] : []),
    { label: workshop ? "Atelier de métré" : "Revue de l’affaire" },
  ]);

  const loadMessage = error ? <p role="alert">Impossible de lire les postes de cette affaire.</p>
    : <p role="status">Chargement des postes…</p>;
  if (hidden) return <p role="alert" className={styles.readingStatus}>L’accès à cet atelier de métré est indisponible.</p>;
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
      atelierProofs(tableSelection, returnToItems && address.scope.kind === "plan" ? address.scope.planKey : undefined).forEach((target, index) => {
        const value = `${target.answerId}:${target.page}`;
        sheetTargets.set(value, target);
        sheets.push({ value, page: target.page,
          plan: (value === current ? planName : null) ?? data?.proofPlanNames?.[target.answerId] ?? `Feuille ${index + 1}` });
      });
    }
    if (planName && !sheets.some(sheet => sheet.value === current)) sheets.unshift({ value: current, plan: planName, page });
    const openSheet = (value: string) => {
      const target = sheetTargets.get(value);
      if (!target) return;
      if (!countMode) navigation?.open(target);
      else if (target.answerId === selectedAnswer?.answerId || allowCountNavigation()) navigation?.openCount(target);
    };
    const top = sheets.length > 0 ? <AtelierSheetTabs sheets={sheets} value={current} onSelect={openSheet} /> : undefined;
    const topEnd = <AtelierStrip name={name}
      count={countProof && workshopPlan?.planFileId && navigation ? { pressed: countMode, toggle: () => {
        if (!allowCountNavigation()) return;
        if (!countMode) { navigation.openCount(countProof); return; }
        const targets = tableSelection ? atelierProofs(tableSelection) : [];
        const original = targets.find(({ answerId, page: targetPage }) => answerId === countProof.answerId && targetPage === page)
          ?? targets.find(({ answerId }) => answerId === countProof.answerId);
        if (!original || !navigation.open(original)) navigateReview(returnToAtelierReview(query), false);
      } } : null}
      fullscreen={!fromAnalysis || proofPage ? { on: fullscreen, ref: fullscreenButton, toggle: () => void toggleFullscreen() } : null} />;
    const notice = <>
      {fullscreenError && <WorkspaceNote>Le plein écran est indisponible dans cette fenêtre.</WorkspaceNote>}
      {countMode && unsavedCount ? <WorkspaceNote tone="warning">Enregistrez les décisions de comptage avant de quitter cette revue.</WorkspaceNote> : null}
    </>;
    // A state without a plan to show keeps the frame: the sheets, the strip and the note that says why.
    const frame = (note: ReactNode) => <Workspace canvasLabel="Plan" canvas={null} top={top} topEnd={topEnd}
      notice={<>{notice}{note}</>} />;
    const poste = selected && !fromAnalysis ? <AtelierPostePanel line={selected} listOrigin={data?.listOrigin}
      wholeAffaire={address.scope.kind !== "plan"} sheet={planName ? `${planName} · p. ${page}` : null} /> : undefined;
    const posteHref = selected && selectedAnswer && reading ? takeoffItemDetailHref({ projectId, itemId: selected.itemId, answerId: selectedAnswer.answerId,
      jobId: selectedAnswer.jobId, planKey: reading.planKey, page, from: new URLSearchParams({ postePlan: reading.planKey }) }) + "#poste-detail-preuve" : null;
    const backLink = back?.href && <Link href={back.href} aria-label={back.name} scroll={false} onNavigate={back.onNavigate}>{back.label}</Link>;
    return (
      <section ref={workspace} aria-labelledby="titre-revue-atelier" data-layout="workbench" data-typography-workshop className={styles.workshop}
        onKeyDown={event => {
          if (event.key === "Escape" && !event.defaultPrevented && ownsFullscreen.current) {
            event.preventDefault();
            void document.exitFullscreen().catch(() => setFullscreenError(true));
          }
        }}>
        {pilot}
        <h1 id="titre-revue-atelier" ref={heading} tabIndex={-1} className="sr-only">Atelier de métré</h1>
        <AtelierCompactTrail>
          <Link href="/dashboard/affaires">Affaires</Link>
          <span aria-hidden="true">/</span>
          <Link href={`/dashboard/affaires/${projectId}`} title={name}><OneLine>{name}</OneLine></Link>
          <span aria-hidden="true">/</span>
          {backLink}
          <span aria-hidden="true">/</span>
          <span aria-current="page">Atelier de métré</span>
        </AtelierCompactTrail>
        <div className={styles.stage}>
          {fromAnalysis ? (analysisProof && proofPage
            ? <TakeoffVectorViewer key={params.get(TAKEOFF_ANALYSIS_POINT_PARAM)} jobId={proofPage.jobId} planSetId={null} sourcePage={page}
              sourcePlanFileId={proofPage.fileId} focusItemIds={proofPage.vectorItemIds} attestedPlan fill readOnly
              renderSourcePdf={vectorState => <WorkshopSourcePdf page={page} vectorState={vectorState} resolution={{ state: "ready", view: {
                plan: { key: proofPage.fileId, name: proofPage.name, planFileId: proofPage.fileId, generation: null,
                  contentSha256: null, pageCount: null, pagesRead: [page] },
                reading: null, document: { kind: "attested", href: attestedTakeoffPlanHref(proofPage.jobId, proofPage.fileId) },
              } }} />}
              workshop={{ root: workspace, panels, top, topEnd, notice, postLabel: analysisProof.label,
                posts: <p className={styles.postsNote}>{analysisProof.label}</p> }} />
            : frame(<WorkspaceNote>{analysisProof
              ? `${analysisProof.label} · ${analysisProof.unavailable ? "La feuille d’origine est indisponible." : "Aucun emplacement repéré pour ce poste."}`
              : "Ce poste n’est plus disponible dans cette lecture."}</WorkspaceNote>))
          : error || !data ? frame(<WorkspaceNote role={error ? "alert" : "status"} tone={error ? "danger" : "neutral"}>
            {error ? "Impossible de lire les postes de cette affaire." : "Chargement des postes…"}</WorkspaceNote>)
          : countItem && !countDetail ? frame(<WorkspaceNote role={countError ? "alert" : "status"} tone={countError ? "danger" : "neutral"}>
            {countError ? "Impossible de lire les plans du poste à compter." : "Chargement des plans du poste à compter…"}</WorkspaceNote>)
          : countMode && selected && selectedAnswer && reading && posteHref ? <AtelierCountReview key={selected.itemId} projectId={projectId} line={selected} reading={reading} answer={selectedAnswer}
            page={page} resolution={resolution} canReview={countDetail?.canReview ?? data.canReview} blocksNavigation={blocksNavigation} onRefused={countRefused}
            proof={visitId === undefined ? undefined : { query, answerRevision: selectedAnswer.revision, visitId }}
            confirmationHref={posteHref} frame={{ top, topEnd, notice, poste: poste && <AtelierPosteFrame panels={panels}>{poste}</AtelierPosteFrame> }}
            onPage={(answerId, nextPage) => {
              const next = atelierCountProof(selected, answerId, nextPage);
              if (next && (answerId === selectedAnswer.answerId || allowCountNavigation())) navigation?.openCount(next);
            }} onSaved={() => { setUnsavedCount(false); void mutate(); if (countItem) void mutateCountDetail(); }} />
          : resolution.state === "loading" ? frame(<WorkspaceNote>Chargement du plan de la réponse…</WorkspaceNote>)
          : resolution.state === "error" ? frame(<WorkspaceNote>{resolution.message}</WorkspaceNote>)
          : selected && selectedAnswer && observation && workshopPlan?.planFileId ? <TakeoffVectorViewer key={`${proofKey}:${workshopPlan.planFileId}:${visitId ?? ""}`}
            jobId={selectedAnswer.jobId} planSetId={null} sourcePage={page} sourcePlanFileId={workshopPlan.planFileId} sourceName={workshopPlan.name ?? undefined}
            renderSourcePdf={vectorState => <WorkshopSourcePdf resolution={resolution} vectorState={vectorState} page={page} evidence={observation.evidence}
              atelierProof={visitId === undefined ? undefined : { query, answerRevision: selectedAnswer.revision, visitId }}
              workshopZoom={{ value: pdfZoomByProof.get(proofKey) ?? 1, set: setPdfZoom }} />}
            workshop={{ root: workspace, panels, top, topEnd, notice, postLabel: selected.label, answerRevision: selectedAnswer.revision, visitId,
              vectorViews: vectorViewsByProof.get(proofKey) ?? EMPTY_VECTOR_VIEWS, setVectorViews, blocksNavigation, poste,
              posteFooter: posteHref ? <AtelierPosteLink href={posteHref} blocksNavigation={blocksNavigation} /> : undefined,
              posts: <AtelierPostsTable rows={rows} selected={{ itemId: selected.itemId, answerId: selectedAnswer.answerId, page }}
                sections={address.filter.sections} gapReview={address.filter.gap === "review"}
                planKey={returnToItems && address.scope.kind === "plan" ? address.scope.planKey : undefined}
                proofName={proofChoice} open={target => navigation?.open(target)} /> }}
            reviewQuery={query} proofSelection={{ id: params.get("preuve"), select: id => { navigation?.selectReceipt(id); } }} focusItemIds={selectedAnswer.observations.filter(entry => entry.page === page).flatMap(entry => entry.vectorItemId ? [entry.vectorItemId] : [])} attestedPlan fill />
          : frame(<WorkspaceNote>{reading?.answer ? "La réponse ne désigne pas cette page." : "Aucune réponse de cette analyse pour ce poste."}{" "}
            {returnToItems ? "Revenez aux postes pour choisir une autre lecture." : "Revenez à la revue pour choisir la feuille."}</WorkspaceNote>)}
        </div>
      </section>
    );
  }

  return <main aria-labelledby="titre-revue-atelier" className="mx-auto w-full max-w-[96rem] space-y-6 px-4 py-4">
    {pilot}
    <nav aria-label="Affaire" className="flex items-center gap-2 text-sm text-muted-foreground" data-repeated-by-header="">
      <Link className="underline" href={`/dashboard/affaires/${projectId}`}>{name}</Link>
      <span aria-hidden="true">/</span><span>Revue de l’affaire</span>
    </nav>
    <header className="flex items-center justify-between gap-4 border-b border-border pb-4">
      <h1 id="titre-revue-atelier" className="text-2xl font-semibold">Revue de l’affaire</h1>
      {acceptedAmount !== null && <p>Montant validé <strong>{acceptedAmount} HT</strong></p>}
    </header>
    {error || !data ? loadMessage : <>
        <div className="flex flex-wrap items-end gap-4">
          <label className="grid gap-1 text-sm">Lot
            <NativeSelect value={address.filter.sections?.[0] ?? ""} onChange={event => navigation?.filter(address.filter.gap === "review", event.target.value || null)}>
              <option value="">Tous les lots</option>{data.facets.sections?.map(lot => <option key={lot.value}>{lot.value}</option>)}
            </NativeSelect></label>
          <label className="grid gap-1 text-sm">Quantités
            <NativeSelect value={address.filter.gap ?? ""} onChange={event => navigation?.filter(event.target.value === "review")}>
              <option value="">Tous les postes</option><option value="review">Écarts à arbitrer</option>
            </NativeSelect></label>
        </div>
        <div className="overflow-auto rounded-control border border-border"><table aria-label="Quantités par lot et poste" className="w-full text-left text-sm">
          <thead className="bg-muted text-muted-foreground"><tr>{["Lot et poste", "DPGF", "Quantité observée", "Décision", "Feuille"].map(title => <th className="px-cell-x py-cell-y" key={title}>{title}</th>)}</tr></thead>
          <tbody>{rows.map(row => {
            const targets = atelierProofs(row);
            const firstCount = targets.length ? null : firstAtelierCountProof(row);
            return <tr key={row.itemId} className="border-t border-border">
            <td className="px-cell-x py-cell-y"><div className="text-xs text-muted-foreground">{row.sectionPath.join(" › ")}</div><strong>{row.label}</strong></td>
            <td className="px-cell-x py-cell-y">{row.reference ? row.reference.quantity + " " + (row.expectedUnit ?? "") : "—"}</td>
            <td className="px-cell-x py-cell-y">{row.observed ? row.observed.quantity + " " + row.observed.unit + (row.observed.partial ? " (partielle)" : "") : "—"}</td>
            <td className="px-cell-x py-cell-y">{row.decision === "pending" && row.gap?.requiresReview ? <Badge variant="warning">Écart à arbitrer</Badge> : row.retained ? (row.retained.partial ? "Quantité retenue partielle" : "Quantité retenue") : "—"}</td>
            <td className="px-cell-x py-cell-y">{targets.map((target, index) => {
              const marker = `${target.answerId}:${target.page}`;
              return <div key={marker} className="flex items-center gap-4">
                <span>{proofChoice(target.answerId, target.page, index)}</span>
                <Button size="sm" variant="outline" ref={selectedId === row.itemId && params.get("repere") === marker ? opener : undefined}
                  onClick={() => navigation?.open(target)}>Atelier de métré</Button>
              </div>;
            })}{firstCount && <Button size="sm" variant="outline" onClick={() => navigation?.openCount(firstCount)}
              aria-label={`Compter les symboles de « ${row.label} »`}>Comptage des symboles</Button>}</td>
          </tr>; })}</tbody></table>
          {rows.length === 0 && <p className="p-4">Aucun poste pour ces filtres.</p>}</div>
        {(data.page.offset > 0 || data.page.total > data.page.limit) && <nav aria-label="Pages des postes" className="flex gap-2">
          <Button disabled={!data.page.offset} onClick={() => navigation?.paginate(Math.max(0, data.page.offset - data.page.limit))}>Précédent</Button>
          <Button disabled={data.page.offset + data.page.limit >= data.page.total} onClick={() => navigation?.paginate(data.page.offset + data.page.limit)}>Suivant</Button></nav>}
        <Link className={buttonVariants({ variant: "link" })} href={`/dashboard/affaires/${projectId}/takeoff`}>Tous les métrés de l’affaire</Link>
      </>}
  </main>;
}
