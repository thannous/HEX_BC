"use client";

import { useLayoutEffect, useMemo, type ReactNode, type RefObject } from "react";

import { DefinitionList } from "@/components/ui/definition-list";
import { Spinner } from "@/components/ui/spinner";
import {
  useWorkspacePanel, useWorkspacePanelState, Workspace, workspaceContent, WorkspaceNote, WorkspacePanel,
} from "@/components/workspace";
import { PreparationCount, type CountPosition } from "./PreparationCount";
import { CountComparisonScope } from "./CountComparison";
import { CountMarksLayer } from "./CountMarksLayer";
import { CountMarksPanel } from "./CountMarksPanel";
import { CountMarksScope, useCountMarks } from "./CountMarksScope";
import { CountSymbolReviewReader } from "./CountSymbolReview";
import { CountSymbolReviewProvider } from "./CountSymbolReviewQueue";
import { CountSymbolSearchLayer, CountSymbolSearchScope, useCountSymbolSearch } from "./CountSymbolSearch";
import { IdenticalSymbolsLayer } from "../identical-symbols/IdenticalSymbolsLayer";
import { ItemDetailPlanFrame, ItemDetailPlanMessage, useItemDetailPlan, type ItemDetailPlanResolution } from "../item-detail/ItemDetailPlanPane";
import { ItemDetailPlanBars, ItemDetailPlanToolbar } from "../item-detail/ItemDetailWorkspaceParts";
import { useWorkspaceFreeArea } from "../workshop/useWorkspaceFreeArea";
import { countPages } from "../atelier-review-navigation";
import styles from "../AtelierTypography.module.css";
import type { ItemDetailAnswer, ItemDetailLine, ItemDetailReading } from "@/lib/takeoff/item-detail";
import { formatItemQuantity } from "@/lib/takeoff/item-table-labels";
import { takeoffVectorReadingResponseSchema } from "@/lib/takeoff/vectors/read-contracts";
import { sameCountPage } from "@/lib/takeoff/count-marks-view";
import { MetreDxfDownload } from "../review/MetreDxfDownload";
import { DoorScheduleReview } from "../review/DoorScheduleReview";

function CountNavigationGuard({ blocksNavigation }: { blocksNavigation: RefObject<(() => boolean) | null> }) {
  const marks = useCountMarks();
  const busy = Boolean(marks?.saving || marks?.draft?.entries.length);
  useLayoutEffect(() => {
    const blocked = () => busy;
    blocksNavigation.current = blocked;
    return () => { if (blocksNavigation.current === blocked) blocksNavigation.current = null; };
  }, [blocksNavigation, busy]);
  return null;
}

function CountReferenceComparison({ line }: { line: ItemDetailLine }) {
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const report = search?.result?.report;
  if (!line.reference || !report || search.checkingScope || search.previousSearch) return null;
  const [plan] = report.plans;
  const fullSinglePlan = line.coverage.expected === 1 && report.plans.length === 1 && plan?.answerId === marks?.answer?.answerId
    && !report.unreadPlans?.length && !report.omittedPlans && !plan.omitted && plan.pages.length > 0
    && plan.pages.every(({ page, status }) => {
      const state = marks?.summary?.pages.find((entry) => entry.page === page)?.state;
      return ["vector", "raster", "limited", "unreadable", "limit"].includes(status)
        && (state === "verified" || state === "no_mark_retained");
    });
  const verified = search.verifiedTotal ?? (fullSinglePlan ? marks?.summary?.quantity : null);
  if (verified == null) return null;
  const reference = line.reference.quantity;
  const difference = verified - reference;
  const format = (count: number) => formatItemQuantity(count, line.expectedUnit);
  return (
    <div role="group" aria-label="Rapprochement du comptage avec la DPGF" data-testid="symbol-count-dpgf" className={styles.countComparison}>
      <DefinitionList items={[
        { term: "Comptage vérifié", value: format(verified) },
        { term: "Référence DPGF", value: format(reference) },
        { term: "Écart", value: `${difference > 0 ? "+" : ""}${format(difference)}`, tone: difference === 0 ? "default" : "warning" },
      ]} />
    </div>
  );
}

/**
 * The count's own panel in the end column: the count beside the DPGF, then the marks, edge to edge (the marks' list
 * draws its own insets). It folds as the marks' list.
 */
function CountPanel({ line, answer, sent, confirmationHref }: { line: ItemDetailLine; answer: ItemDetailAnswer | null; sent: boolean;
  confirmationHref: string | null }) {
  const marks = useCountMarks();
  // The marks' scope holds the choice and counts every ask to open it; the frame's fold stays here, apart from it.
  const outsideScope = useWorkspacePanelState(false);
  const control = useWorkspacePanel(marks?.panel ?? outsideScope);
  const loaded = marks?.loaded, jobId = marks?.answer?.jobId, geometry = loaded?.view.geometry;
  const verified = loaded?.view.summary.pages.find(entry => entry.page === loaded.page)?.state === "verified";
  const exportable = verified && marks?.status === "ready" && !marks.pointingBlocked && !marks.readFailed && !marks.reloading
    && !marks.draft?.entries.length && loaded && !loaded.nextAfter && !["comparison", "replaced"].includes(loaded.view.edit.reason ?? "");
  return <WorkspacePanel title="Comptage" control={control}
    bodyClassName={workspaceContent.flush}>
    <CountReferenceComparison line={line} />
    {exportable && geometry && jobId && <MetreDxfDownload key={[jobId, loaded.page, loaded.view.revision].join("/")}
      label="Exporter les repères vérifiés (DXF)" prepare={async () => {
        const response = await fetch(`/api/takeoff/jobs/${encodeURIComponent(jobId)}/vector-pages`, { cache: "no-store" });
        if (!response.ok) throw new Error("Impossible de lire l'échelle de la feuille.");
        const reading = takeoffVectorReadingResponseSchema.parse((await response.json()).data);
        const page = reading.pages.find(entry => entry.plan_file_id === geometry.plan_file_id && entry.source_page === loaded.page);
        if (!page || !sameCountPage(geometry, { width: page.reading.size_pt[0], height: page.reading.size_pt[1] })
            || geometry.rotation !== page.reading.rotate) throw new Error("Aucune échelle vérifiée pour cette feuille de comptage.");
        return [page, { count: { label: line.label, points: loaded.marks.filter(mark => mark.state === "retained") } }];
      }} />}
    {exportable && loaded && /porte|door/i.test(line.label) && <details><summary>Rapprocher la nomenclature des portes</summary>
      <DoorScheduleReview key={loaded.marks.filter(m=>m.state==="retained").map(m=>m.markId).join(",")} references={loaded.marks.filter(m=>m.state==="retained").map(m=>m.markId)} marks={loaded.marks.filter(m=>m.state==="retained").map(()=>line.label)} source={line.label+" - p. "+loaded.page}/>
    </details>}
    <CountMarksPanel sent={sent} className={styles.countPanel} confirmationHref={confirmationHref}
      measured={answer?.outcome === "measured" && answer.quantity ? { quantity: answer.quantity.quantity, unit: answer.quantity.unit } : null} />
  </WorkspacePanel>;
}

/**
 * The plan of the sheet on the whole canvas, fitted in what the panels leave free, the scope's tools in the frame's
 * bottom toolbar: the detail screen's plan, toolbar and free area (item-detail/, workshop/), composed in the workshop's
 * frame with its top row, notes and the post's panel.
 */
function CountWorkspace({ projectId, line, reading, page, scopePages, resolution, proof, showPage, frame }: {
  projectId: string;
  line: ItemDetailLine;
  reading: ItemDetailReading;
  page: number;
  scopePages: readonly number[];
  resolution: ItemDetailPlanResolution;
  proof?: { query: string; answerRevision: string; visitId: number };
  showPage: (page: number) => void;
  frame: AtelierCountFrame & { confirmationHref: string | null };
}) {
  const [freeArea, insets] = useWorkspaceFreeArea();
  const plan = useItemDetailPlan({ resolution, page, pagesOfInterest: scopePages, onPage: showPage, scopedPages: true, insets,
    atelierProof: proof, emptyMessage: "Aucun plan n'est associé à ce poste." });
  return <Workspace canvasLabel="Plan du poste" top={frame.top} topEnd={frame.topEnd}
    notice={<>
      {frame.notice}
      {resolution.state === "loading" ? <WorkspaceNote><Spinner aria-label="Chargement" />Chargement du plan…</WorkspaceNote> : null}
      {plan.message !== null ? <WorkspaceNote tone={resolution.state === "error" ? "warning" : "neutral"}>
        <span className={styles.countMessage}><ItemDetailPlanMessage plan={plan}
          onRetry={() => plan.frame.current?.closest<HTMLElement>("[role=region]")?.focus({ preventScroll: true })} /></span>
      </WorkspaceNote> : null}
    </>}
    canvas={<div ref={freeArea} className={styles.countCanvas}>
      <ItemDetailPlanFrame plan={plan} className="h-full" layer={pageFrame => <><CountMarksLayer frame={pageFrame} /><CountSymbolSearchLayer frame={pageFrame} />
        <IdenticalSymbolsLayer frame={pageFrame} projectId={projectId} /></>} />
    </div>}
    end={<>{frame.poste}<CountPanel line={line} answer={reading.answer} sent={reading.sent} confirmationHref={frame.confirmationHref} /></>}
    aboveSheets={<ItemDetailPlanBars plan={plan} />} bottom={<ItemDetailPlanToolbar plan={plan} />} />;
}

/** What the workshop lays around the count: its top row and notes, and the post's panel at the top of the end column. */
export type AtelierCountFrame = { top?: ReactNode; topEnd?: ReactNode; notice?: ReactNode; poste?: ReactNode };

/**
 * The count of the post's symbols in the workshop's frame: the plan of the sheet on the canvas, the workshop's top row
 * and notes (`frame`), the post's panel and the count's in the end column, the scope's tools in the bottom toolbar.
 */
export function AtelierCountReview({ projectId, line, reading, answer, page, resolution, canReview, proof,
  confirmationHref, blocksNavigation, position, onPage, onSaved, onRefused, frame }: {
  position?: CountPosition;
  projectId: string;
  line: ItemDetailLine;
  reading: ItemDetailReading;
  answer: ItemDetailAnswer;
  page: number;
  resolution: ItemDetailPlanResolution;
  canReview: boolean;
  proof?: { query: string; answerRevision: string; visitId: number };
  confirmationHref: string;
  blocksNavigation: RefObject<(() => boolean) | null>;
  onPage: (answerId: string, page: number) => void;
  onSaved: () => void;
  onRefused: (error: unknown) => boolean;
  frame: AtelierCountFrame;
}) {
  const { itemId } = line;
  const { answerId, jobId } = answer;
  const { searchedPages, unreadablePages } = answer;
  const scopePages = useMemo(() => countPages({ searchedPages, unreadablePages }), [searchedPages, unreadablePages]);
  const attested = resolution.state === "ready" && resolution.view.document.kind === "attested";
  const source = canReview && !reading.sent && attested ? { answerId, page } : null;
  const showPage = (next: number) => onPage(answerId, next);
  return (
    <CountSymbolReviewProvider itemId={itemId}>
      <CountMarksScope projectId={projectId} answer={{ answerId, jobId, scopePages }} page={page} itemLabels={{ [itemId]: line.label }}
        onSaved={onSaved} readOnly={!canReview || reading.sent} showPage={showPage} symbolSearchItemId={itemId} onRefused={onRefused}>
        <CountSymbolSearchScope projectId={projectId} itemId={itemId} planName={reading.planName} source={source} readings={line.readings}
          onSaved={onSaved} onPage={(plan, next) => onPage(plan.answerId, next)} onRefused={onRefused}>
          <CountNavigationGuard blocksNavigation={blocksNavigation} />
          {position && <PreparationCount position={position} />}
          <CountComparisonScope label={line.label}>
            <CountSymbolReviewReader className={styles.countReader}>
              <CountWorkspace projectId={projectId} line={line} reading={reading} page={page} scopePages={scopePages} resolution={resolution} proof={proof}
                showPage={showPage} frame={{ ...frame, confirmationHref: canReview && !reading.sent ? confirmationHref : null }} />
            </CountSymbolReviewReader>
          </CountComparisonScope>
        </CountSymbolSearchScope>
      </CountMarksScope>
    </CountSymbolReviewProvider>
  );
}
