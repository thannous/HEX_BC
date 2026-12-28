"use client";

import dynamic from "next/dynamic";
import { useMemo, type ReactNode } from "react";

import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";
import TakeoffReviewTable, {
  detectAnomalies,
  reviewBlockReasons,
  type AnomalyContext,
} from "@/components/takeoff/TakeoffReviewTable";
import { TakeoffTableView } from "@/components/takeoff/TakeoffTableView";
import { getStatusLabel } from "@/components/takeoff/takeoff-job-list-shared";
import TakeoffDiffView from "@/components/takeoff/TakeoffDiffView";
import { EmptyState } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { StateSign } from "@/components/ui/state-sign";
import { PARIS_DATE_TIME_FORMAT } from "@/lib/format/fr";
import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import type {
  TakeoffDpgfComparisonResponse,
  TakeoffDpgfComparisonView,
  TakeoffJobCompareResponse,
  TakeoffJobSummary,
  TakeoffTable,
} from "@/lib/takeoff/types";

import "./review/takeoff-review-register.css";
import "./review/takeoff-review-expert.css";

const TakeoffDpgfCompareView = dynamic(
  () => import("@/components/takeoff/TakeoffDpgfCompareView"),
  {
    ssr: false,
    loading: () => (
      <LoadingState label="Chargement de la comparaison DPGF…" />
    ),
  }
);

export type ViewTab = "tables" | "items" | "compare" | "dpgf";

export type TakeoffReviewExpertProps = {
  items: ReviewItem[];
  tables: TakeoffTable[];
  jobLevel: string | null;
  /** The tenant's low confidence threshold: the anomalies are what the apply guard blocks at it (D13). */
  confidenceThreshold: number;

  activeTab: ViewTab;
  hasDestination?: boolean;
  readOnly?: boolean;
  onSetActiveTab: (tab: ViewTab) => void;

  compareCandidates: TakeoffJobSummary[];
  compareWithJobId: string | null;
  compareThreshold: number;
  compareData: TakeoffJobCompareResponse | null;
  compareLoading: boolean;
  compareError: string | null;
  onSetCompareWithJobId: (id: string | null) => void;
  onSetCompareThreshold: (threshold: number) => void;
  onApplyDiffSelection: (selectedBaseItemIds: string[]) => Promise<void>;
  /** A comparison read only (a reading of the affaire's list, lot 4), with where to act instead. */
  compareReadOnlyNote?: ReactNode;
  applySelectionSubmitting: boolean;
  applySelectionError: string | null;

  /** Every line of the view, kept while it is read again (`dpgfCompareLoading`). */
  dpgfCompareData: TakeoffDpgfComparisonResponse | null;
  dpgfCompareView: TakeoffDpgfComparisonView;
  dpgfCompareLoading: boolean;
  dpgfCompareError: string | null;
  onSetDpgfCompareView: (view: TakeoffDpgfComparisonView) => void;
  onRefreshDpgfCompare: () => void;

  onUpdateItem: (itemId: string, field: string, value: unknown) => void;
  onExcludeItems: (itemIds: string[]) => void;
  onIncludeItems: (itemIds: string[]) => void;
  onSyncToItems: (itemIds: string[]) => void;
  onOpenEvidencePanel: (itemId: string) => void;
};

const VIEW_LABELS: Record<ViewTab, string> = {
  tables: "Tables",
  items: "Items",
  compare: "Comparaison",
  dpgf: "Comparaison DPGF",
};

/** The counts of the version on one quiet line beside the tabs, figures in data type: no coloured bar of counts. */
function SummaryFacts({
  items,
  tablesCount,
  jobLevel,
  anomalyContext,
}: {
  items: ReviewItem[];
  tablesCount: number;
  jobLevel: string | null;
  anomalyContext: AnomalyContext;
}) {
  const total = items.length;
  const included = items.filter((i) => !i.is_excluded).length;
  // A line whose inclusion nobody decided yet was set aside by no one: counted apart.
  const awaiting = items.filter((i) => takeoffArrivalReview(i)).length;
  const verified = items.filter((i) => i.is_verified).length;
  // The same count as the table's « Avec anomalies » filter.
  const withAnomalies = items.filter((i) => detectAnomalies(i, anomalyContext).length > 0).length;

  const isLevelC = jobLevel === "C";
  const evidencePct = isLevelC && total > 0
    ? Math.round((items.filter((i) => !!i.evidence).length / total) * 100)
    : 0;
  const lowConfidenceCount = isLevelC
    ? items.filter((i) => i.confidence !== null && i.confidence < 0.5).length
    : 0;

  const facts: Array<{ label: string; value: string | number }> = [
    ...(tablesCount > 0 ? [{ label: "Tables", value: tablesCount }] : []),
    // The « Lignes » tab counts them all; a count at zero says nothing.
    ...[
      { label: "Inclus", value: included },
      { label: "À inclure", value: awaiting },
      { label: "Exclus", value: total - included - awaiting },
      { label: "Vérifiés", value: verified },
      { label: "Anomalies", value: withAnomalies },
    ].filter(({ value }) => value > 0),
    ...(isLevelC ? [{ label: "Couverture preuve", value: `${evidencePct} %` }] : []),
    ...(lowConfidenceCount > 0 ? [{ label: "Confiance faible", value: lowConfidenceCount }] : []),
  ];

  return (
    <ul className="review-facts-line" aria-label="Chiffres du métré">
      {facts.map((fact) => (
        <li key={fact.label}>
          <span className="typo-data">{fact.value}</span>
          {fact.label}
        </li>
      ))}
    </ul>
  );
}

/** An error said as a line with its sign, announced at once, without a coloured box. */
function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="review-note flex items-start gap-2 text-foreground">
      <StateSign kind="blocking" className="mt-1" />
      <div className="grid gap-1">{children}</div>
    </div>
  );
}

export function TakeoffReviewExpert({
  items,
  tables,
  jobLevel,
  confidenceThreshold,
  activeTab,
  hasDestination = true,
  readOnly = false,
  onSetActiveTab,
  compareCandidates,
  compareWithJobId,
  compareThreshold,
  compareData,
  compareLoading,
  compareError,
  onSetCompareWithJobId,
  onSetCompareThreshold,
  onApplyDiffSelection,
  compareReadOnlyNote,
  applySelectionSubmitting,
  applySelectionError,
  dpgfCompareData,
  dpgfCompareView,
  dpgfCompareLoading,
  dpgfCompareError,
  onSetDpgfCompareView,
  onRefreshDpgfCompare,
  onUpdateItem,
  onExcludeItems,
  onIncludeItems,
  onSyncToItems,
  onOpenEvidencePanel,
}: TakeoffReviewExpertProps) {
  const tablesCount = tables.length;
  const hasTables = tablesCount > 0;
  const hasCompareTab = compareCandidates.length > 0 || compareWithJobId !== null;
  const selectedCompareCandidate =
    compareCandidates.find((job) => job.id === compareWithJobId) ?? null;
  // The apply guard's verdict, computed once for the « Anomalies » count and the table's « Avec anomalies » filter.
  const anomalyContext = useMemo<AnomalyContext>(
    () => ({ blocked: reviewBlockReasons(items, confidenceThreshold, jobLevel), threshold: confidenceThreshold }),
    [items, confidenceThreshold, jobLevel]
  );
  const views: ViewTab[] = [
    ...(hasTables ? ["tables" as const] : []),
    "items",
    ...(hasCompareTab ? ["compare" as const] : []),
    ...(hasDestination ? ["dpgf" as const] : []),
  ];

  return (
    <div className="review-register">
      <div className="review-view-bar">
        <div role="tablist" aria-label="Vues de la revue" className="review-view-tabs">
          {views.map((view) => (
            <button
              key={view}
              type="button"
              role="tab"
              aria-selected={activeTab === view}
              onClick={() => onSetActiveTab(view)}
            >
              {view === "items" ? `Lignes (${items.length})` : VIEW_LABELS[view]}
            </button>
          ))}
        </div>
        <SummaryFacts items={items} tablesCount={tablesCount} jobLevel={jobLevel} anomalyContext={anomalyContext} />
      </div>

      {activeTab === "dpgf" ? (
        // TI-721: a comparison shown stays mounted while it is read again, with what is being typed in it.
        dpgfCompareData ? (
          <>
            {dpgfCompareError ? (
              <ErrorNote>
                <p>La comparaison n&apos;a pas pu être actualisée : les lignes affichées datent d&apos;avant l&apos;actualisation.</p>
                <p className="text-muted-foreground">{dpgfCompareError}</p>
              </ErrorNote>
            ) : null}
            <TakeoffDpgfCompareView
              data={dpgfCompareData}
              currentView={dpgfCompareView}
              refreshing={dpgfCompareLoading}
              onViewChange={onSetDpgfCompareView}
              onRefresh={onRefreshDpgfCompare}
            />
          </>
        ) : dpgfCompareLoading ? (
          <LoadingState className="review-card" label="Chargement de la comparaison DPGF vs métré…" />
        ) : dpgfCompareError ? (
          <ErrorNote>{dpgfCompareError}</ErrorNote>
        ) : (
          <EmptyState
            variant="compact"
            title="Aucune ligne à comparer"
          />
        )
      ) : activeTab === "compare" ? (
        <>
          <div className="review-field-row">
            <div className="flex min-w-0 flex-col gap-1">
              <FieldLabel htmlFor="takeoff-compare-job-select">Métré à comparer</FieldLabel>
              <NativeSelect
                id="takeoff-compare-job-select"
                size="sm"
                value={compareWithJobId ?? ""}
                onChange={(event) => {
                  const nextValue = event.target.value.trim();
                  onSetCompareWithJobId(nextValue.length > 0 ? nextValue : null);
                }}
              >
                <option value="">Choisir un métré</option>
                {selectedCompareCandidate === null && compareWithJobId ? (
                  <option value={compareWithJobId}>Métré choisi (hors de la liste)</option>
                ) : null}
                {compareCandidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.source_file_name ?? "Fichier inconnu"} -{" "}
                    {PARIS_DATE_TIME_FORMAT.format(new Date(candidate.created_at))} -{" "}
                    {getStatusLabel(candidate.status)}
                  </option>
                ))}
              </NativeSelect>
            </div>

            <div className="flex flex-col gap-1">
              <FieldLabel htmlFor="takeoff-compare-threshold-select">Seuil de similarité</FieldLabel>
              <NativeSelect
                id="takeoff-compare-threshold-select"
                size="sm"
                value={String(compareThreshold)}
                onChange={(event) => {
                  const nextValue = Number(event.target.value);
                  if (!Number.isFinite(nextValue)) return;
                  onSetCompareThreshold(nextValue);
                }}
              >
                <option value="0.7">0,70</option>
                <option value="0.75">0,75</option>
                <option value="0.8">0,80</option>
                <option value="0.85">0,85</option>
                <option value="0.9">0,90</option>
              </NativeSelect>
            </div>
          </div>

          {compareLoading ? (
            <LoadingState className="review-card" label="Chargement de la comparaison…" />
          ) : compareError ? (
            <ErrorNote>{compareError}</ErrorNote>
          ) : compareData ? (
            <TakeoffDiffView
              key={`${compareData.base_job_id}:${compareData.other_job_id}:${compareData.threshold}`}
              compare={compareData}
              readOnlyNote={compareReadOnlyNote}
              onApplySelection={readOnly || compareReadOnlyNote ? undefined : onApplyDiffSelection}
              isApplyingSelection={applySelectionSubmitting}
              applySelectionError={applySelectionError}
            />
          ) : (
            <EmptyState
              variant="compact"
              title="Aucune comparaison"
              description="Choisissez un autre métré à comparer."
            />
          )}
        </>
      ) : activeTab === "tables" && hasTables ? (
        <TakeoffTableView
          tables={tables}
          items={items}
          readOnly={readOnly}
          onUpdateItem={onUpdateItem}
          onExcludeItems={onExcludeItems}
          onIncludeItems={onIncludeItems}
          onSyncToItems={onSyncToItems}
        />
      ) : (
        <TakeoffReviewTable
          items={items}
          readOnly={readOnly}
          onUpdateItem={onUpdateItem}
          onExcludeItems={onExcludeItems}
          onIncludeItems={onIncludeItems}
          onOpenEvidencePanel={onOpenEvidencePanel}
          anomalyContext={anomalyContext}
        />
      )}
    </div>
  );
}
