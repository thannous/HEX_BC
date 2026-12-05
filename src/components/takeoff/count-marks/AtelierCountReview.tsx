"use client";

import { useLayoutEffect, useMemo, type ReactNode, type RefObject } from "react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { Workspace, workspaceContent, WorkspaceFreeArea, WorkspacePanel } from "@/components/workspace";
import { CountMarksLayer } from "./CountMarksLayer";
import { CountMarksPanel } from "./CountMarksPanel";
import { CountMarksScope, useCountMarks } from "./CountMarksScope";
import { CountMarksTools } from "./CountMarksTools";
import { CountSymbolReviewReader } from "./CountSymbolReview";
import { CountSymbolReviewProvider } from "./CountSymbolReviewQueue";
import { CountSymbolSearchLayer, CountSymbolSearchScope, CountSymbolSearchTools, useCountSymbolSearch } from "./CountSymbolSearch";
import { ItemDetailPlanPane, type ItemDetailPlanResolution } from "../item-detail/ItemDetailPlanPane";
import styles from "../AtelierTypography.module.css";
import type { ItemDetailAnswer, ItemDetailLine, ItemDetailReading } from "@/lib/takeoff/item-detail";
import { formatItemQuantity } from "@/lib/takeoff/item-table-labels";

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
    <dl className={styles.countComparison} aria-label="Rapprochement du comptage avec la DPGF" data-testid="symbol-count-dpgf">
      <div><dt>Comptage vérifié</dt><dd className="typo-data">{format(verified)}</dd></div>
      <div><dt>Référence DPGF</dt><dd className="typo-data">{format(reference)}</dd></div>
      <div><dt>Écart</dt><dd className="typo-data">{difference > 0 ? "+" : ""}{format(difference)}</dd></div>
    </dl>
  );
}

/** The count's own panel in the end column: the count beside the DPGF, then the marks. It folds as the marks' list. */
function CountPanel({ line, sent, confirmationHref }: { line: ItemDetailLine; sent: boolean; confirmationHref: string | null }) {
  const marks = useCountMarks();
  return <WorkspacePanel title="Comptage" collapsed={!marks?.panelOpen} onCollapsedChange={collapsed => marks?.setPanelOpen(!collapsed)}
    bodyClassName={workspaceContent.body}>
    <CountReferenceComparison line={line} />
    <CountMarksPanel sent={sent} className={styles.countPanel} confirmationHref={confirmationHref} />
  </WorkspacePanel>;
}

/**
 * The count of the post's symbols in the workshop's frame: the plan of the sheet on the canvas (its own frame, laid on
 * the free area), the workshop's top row and notes (`frame`), the post's panel and the count's in the end column.
 */
export function AtelierCountReview({ projectId, line, reading, answer, page, resolution, canReview, proof,
  confirmationHref, blocksNavigation, onPage, onSaved, onRefused, frame }: {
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
  frame: { top?: ReactNode; topEnd?: ReactNode; notice?: ReactNode; poste?: ReactNode };
}) {
  const { itemId } = line;
  const { answerId, jobId } = answer;
  const scopePages = useMemo(() => [...new Set([...answer.searchedPages, ...answer.unreadablePages])].sort((a, b) => a - b),
    [answer.searchedPages, answer.unreadablePages]);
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
          <CountSymbolReviewReader className={styles.countReader}>
            <Workspace canvasLabel="Plan" top={frame.top} topEnd={frame.topEnd} notice={frame.notice}
              canvas={<WorkspaceFreeArea className={styles.countPlan}>
                <ItemDetailPlanPane resolution={resolution} page={page} pagesOfInterest={scopePages} requestedMissing={false} fitFrame
                  scopedPages frameClassName="min-h-0" atelierProof={proof} onPage={showPage} emptyMessage="Aucun plan n’est associé à ce poste."
                  tools={<><CountMarksTools /><CountSymbolSearchTools />
                    <Link href={confirmationHref} className={buttonVariants({ variant: "outline", size: "xs" })}
                      onNavigate={(event) => { if (blocksNavigation.current?.()) event.preventDefault(); }}>Ouvrir le poste de métré</Link></>}
                  layer={plan => <><CountMarksLayer frame={plan} /><CountSymbolSearchLayer frame={plan} /></>} />
              </WorkspaceFreeArea>}
              end={<>{frame.poste}<CountPanel line={line} sent={reading.sent} confirmationHref={canReview && !reading.sent ? confirmationHref : null} /></>} />
          </CountSymbolReviewReader>
        </CountSymbolSearchScope>
      </CountMarksScope>
    </CountSymbolReviewProvider>
  );
}
