"use client";

import { useLayoutEffect, useMemo, type RefObject } from "react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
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
    <dl className="flex shrink-0 flex-wrap gap-x-4 gap-y-1 border-b border-border bg-surface px-3 py-1.5 text-xs"
      aria-label="Rapprochement du comptage avec la DPGF" data-testid="symbol-count-dpgf">
      <div className="flex gap-1"><dt>Comptage vérifié</dt><dd className="font-medium">{format(verified)}</dd></div>
      <div className="flex gap-1"><dt>Référence DPGF</dt><dd className="font-medium">{format(reference)}</dd></div>
      <div className="flex gap-1"><dt>Écart</dt><dd className="font-medium">{difference > 0 ? "+" : ""}{format(difference)}</dd></div>
    </dl>
  );
}

export function AtelierCountReview({ projectId, line, reading, answer, page, resolution, canReview, proof,
  confirmationHref, blocksNavigation, onPage, onSaved, onRefused }: {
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
            <CountReferenceComparison line={line} />
            <div className={styles.countPlan}>
              <ItemDetailPlanPane resolution={resolution} page={page} pagesOfInterest={scopePages} requestedMissing={false} fitFrame
                scopedPages frameClassName="min-h-0" atelierProof={proof} onPage={showPage} emptyMessage="Aucun plan n’est associé à ce poste."
                tools={<><CountMarksTools /><CountSymbolSearchTools />
                  <Link href={confirmationHref} className={buttonVariants({ variant: "outline", size: "xs" })}
                    onNavigate={(event) => { if (blocksNavigation.current?.()) event.preventDefault(); }}>Ouvrir le poste de métré</Link></>}
                layer={frame => <><CountMarksLayer frame={frame} /><CountSymbolSearchLayer frame={frame} /></>} />
            </div>
            <CountMarksPanel sent={reading.sent} className={styles.countPanel}
              confirmationHref={canReview && !reading.sent ? confirmationHref : null} />
          </CountSymbolReviewReader>
        </CountSymbolSearchScope>
      </CountMarksScope>
    </CountSymbolReviewProvider>
  );
}
