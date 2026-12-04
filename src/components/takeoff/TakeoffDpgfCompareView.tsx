"use client";

import dynamic from "next/dynamic";
import useSWR from "swr";
import {
  startTransition,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  useTransition,
} from "react";

import { Button } from "@/components/ui/button";
import { useToast } from "@/components/feedback/toast-provider";
import { DpgfRowList } from "@/components/takeoff/takeoff-dpgf-compare-view/DpgfRowList";
import { ManualLinkModal } from "@/components/takeoff/takeoff-dpgf-compare-view/ManualLinkModal";
import { RiskRadarSummary } from "@/components/takeoff/takeoff-dpgf-compare-view/RiskRadarSummary";
import { RiskStatusModal } from "@/components/takeoff/takeoff-dpgf-compare-view/RiskStatusModal";
import { SelectedRowReviewAside } from "@/components/takeoff/takeoff-dpgf-compare-view/SelectedRowReviewAside";
import {
  DECISION_LABELS,
  RISK_STATUS_LABELS,
  STATUS_LABELS,
  STATUS_OPTIONS,
  SORT_OPTIONS,
  type ReviewStatusFilter,
  type SortKey,
} from "@/components/takeoff/takeoff-dpgf-compare-view/constants";
import {
  buildProofGroups,
  buildSearchText,
  decisionPrefill,
  describeDecisionPrefill,
  exportRowsAsCsv,
  sameDecisionValues,
  sortRows,
  type DecisionValues,
} from "@/components/takeoff/takeoff-dpgf-compare-view/utils";
import {
  fetchTakeoffRiskRadar,
  isTakeoffApiError,
  saveTakeoffDpgfManualLink,
  saveTakeoffReviewDecision,
  updateTakeoffRiskAlertStatus,
} from "@/lib/takeoff/client";
import type {
  TakeoffDpgfComparisonResponse,
  TakeoffDpgfComparisonRow,
  TakeoffDpgfComparisonView,
  TakeoffRiskAlert,
  TakeoffRiskStatus,
} from "@/lib/takeoff/types";
import { NativeSelect } from "@/components/ui/native-select";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

type TakeoffDpgfCompareViewProps = {
  data: TakeoffDpgfComparisonResponse;
  currentView: TakeoffDpgfComparisonView;
  /** The comparison is being read again; `data` stays the one shown until then. */
  refreshing?: boolean;
  onViewChange: (view: TakeoffDpgfComparisonView) => void;
  onRefresh: () => void;
};

/** The decision being typed for a line, and what it started from. */
type DecisionDraft = DecisionValues & {
  /** The line the draft is for, as last read. */
  row: TakeoffDpgfComparisonRow | null;
  /** The decision the line held when the draft started, or when it was last saved. */
  start: DecisionValues;
  /** The person picked a decision or typed a reason since then, even back to the start values. */
  touched: boolean;
};

const newDraft = (row: TakeoffDpgfComparisonRow | null): DecisionDraft => {
  const prefill = decisionPrefill(row);
  return { row, ...prefill, start: prefill, touched: false };
};

const VIEW_LABELS: Record<TakeoffDpgfComparisonView, string> = {
  all: "Tout",
  exceptions_only: "Exceptions seulement",
};

type RiskActionTarget = {
  alertId: string;
  status: Extract<TakeoffRiskStatus, "assumed" | "false_positive">;
  causeLabel: string;
  scopeLabel: string;
};

const TakeoffLineEvidencePanel = dynamic(
  () => import("@/components/takeoff/TakeoffLineEvidencePanel"),
  {
    ssr: false,
    loading: () => null,
  }
);

const PriceSuggestionPanel = dynamic(
  () =>
    import("@/components/takeoff/PriceSuggestionPanel").then((mod) => ({
      default: mod.PriceSuggestionPanel,
    })),
  {
    ssr: false,
    loading: () => null,
  }
);

function SummaryCard({
  label,
  value,
  accent,
}: {
  label: string;
  value: number;
  accent: string;
}) {
  return (
    <div className="rounded-card border border-border bg-surface/90 p-4 shadow-sm">
      <p className="text-xs uppercase tracking-widest text-muted-foreground">{label}</p>
      <p className={`mt-2 text-2xl font-semibold ${accent}`}>{value}</p>
    </div>
  );
}

export default function TakeoffDpgfCompareView({
  data,
  currentView,
  refreshing = false,
  onViewChange,
  onRefresh,
}: Readonly<TakeoffDpgfCompareViewProps>) {
  const toast = useToast();
  const [statusFilter, setStatusFilter] = useState<ReviewStatusFilter>("all");
  const [sortKey, setSortKey] = useState<SortKey>("position");
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [selectedRowId, setSelectedRowId] = useState<string | null>(data.rows[0]?.line_id ?? null);
  const [manualLinkModalOpen, setManualLinkModalOpen] = useState(false);
  const [evidencePanelOpen, setEvidencePanelOpen] = useState(false);
  const [priceSuggestionPanelOpen, setPriceSuggestionPanelOpen] = useState(false);
  const [manualLinkSaving, setManualLinkSaving] = useState(false);
  const [draft, setDraft] = useState<DecisionDraft>(() => newDraft(null));
  const [decisionSaving, setDecisionSaving] = useState(false);
  const [riskActionTarget, setRiskActionTarget] = useState<RiskActionTarget | null>(null);
  const [riskReviewNote, setRiskReviewNote] = useState("");
  const [riskStatusSaving, setRiskStatusSaving] = useState(false);
  const [isToolbarPending, startToolbarTransition] = useTransition();
  const {
    data: riskRadar,
    error: riskRadarError,
    isLoading: riskRadarLoading,
    mutate: mutateRiskRadar,
  } = useSWR(
    ["takeoff-risk-radar", data.job_id, data.version_id],
    () =>
      fetchTakeoffRiskRadar(data.job_id, {
        version_id: data.version_id,
      }),
    {
      revalidateOnFocus: true,
      keepPreviousData: true,
    }
  );

  const selectedRowListed = data.rows.some((row) => row.line_id === selectedRowId);
  // TI-721: the line whose decision is being typed stays shown when the comparison read again no longer lists it.
  const unlistedDraftRow =
    draft.touched && !selectedRowListed && draft.row !== null && draft.row.line_id === selectedRowId ? draft.row : null;

  // The row shown stays one of the comparison's rows, settled while rendering: an effect ran after the rows were shown
  // and replaced a row clicked meanwhile (TI-719).
  if (!selectedRowListed && !unlistedDraftRow) {
    const firstRowId = data.rows[0]?.line_id ?? null;
    if (firstRowId !== selectedRowId) setSelectedRowId(firstRowId);
  }

  const filteredRows = useMemo(() => {
    const normalizedQuery = deferredSearchQuery.trim().toLocaleLowerCase("fr-FR");

    return sortRows(
      data.rows.filter((row) => {
        if (statusFilter !== "all" && row.review_status !== statusFilter) {
          return false;
        }

        if (normalizedQuery.length === 0) {
          return true;
        }

        return buildSearchText(row).includes(normalizedQuery);
      }),
      sortKey
    );
  }, [data.rows, deferredSearchQuery, sortKey, statusFilter]);

  const selectedRow =
    unlistedDraftRow ??
    filteredRows.find((row) => row.line_id === selectedRowId) ??
    data.rows.find((row) => row.line_id === selectedRowId) ??
    filteredRows[0] ??
    data.rows[0] ??
    null;

  // The decision of the row shown starts as the one applied, else the suggested one, settled while rendering so the
  // row is shown with it: an effect ran after the row was shown and replaced a decision picked meanwhile (TI-719).
  const selectedRowPrefill = decisionPrefill(selectedRow);
  if (draft.row?.line_id !== selectedRow?.line_id) {
    setDraft(newDraft(selectedRow));
  } else if (draft.row !== selectedRow) {
    // TI-721: the same line read again (a refresh, a save). What is typed for it stays; untouched, it takes the line's
    // decision. A refresh replaced it by the line's decision, so what the person was typing was lost.
    setDraft(
      !draft.touched
        ? newDraft(selectedRow)
        : sameDecisionValues(draft, selectedRowPrefill)
          ? { ...draft, row: selectedRow, start: selectedRowPrefill } // what is typed, as typed (a trailing space)
          : { ...draft, row: selectedRow }
    );
  }
  // The decision the line holds now, shown next to the one typed before it was read again (an untouched draft took it;
  // a saved one is the line's own until the refresh brings it back).
  const refreshedDecision =
    selectedRow && draft.touched && !sameDecisionValues(draft.start, selectedRowPrefill)
    && !sameDecisionValues(draft, selectedRowPrefill)
      ? describeDecisionPrefill(selectedRow)
      : null;

  useEffect(() => {
    if (!riskActionTarget) {
      setRiskReviewNote("");
      return;
    }

    setRiskReviewNote("");
  }, [riskActionTarget]);

  const exceptionCounts = useMemo(() => {
    const source = data.rows;
    return {
      significant_gap: source.filter((row) => row.review_status === "significant_gap").length,
      to_confirm: source.filter((row) => row.review_status === "to_confirm").length,
      unlinked: source.filter((row) => row.review_status === "unlinked").length,
    };
  }, [data.rows]);

  const proofGroups = useMemo(() => buildProofGroups(selectedRow), [selectedRow]);

  const openRiskItems = useMemo(
    () => (riskRadar?.items ?? []).filter((item) => item.status === "to_process"),
    [riskRadar]
  );

  const selectedLineRiskItems = useMemo(() => {
    if (!selectedRow) {
      return [] as TakeoffRiskAlert[];
    }

    return (riskRadar?.items ?? []).filter(
      (item) => item.scope_type === "line" && item.line_id === selectedRow.line_id
    );
  }, [riskRadar, selectedRow]);

  // TI-721: a line the comparison does not list (another view, a line gone) cannot be shown; the line shown and what
  // is typed for it stay. Selecting it moved the review to the first line and dropped that input.
  const openRiskLine = (lineId: string) => {
    if (!data.rows.some((row) => row.line_id === lineId)) {
      toast.info({
        title: "Ligne hors de la vue affichée",
        description:
          currentView !== "exceptions_only"
            ? "Cette ligne ne figure pas dans la comparaison de cette version."
            : draft.touched
              ? "Cette ligne n’est pas une exception. Enregistrez d’abord la décision en cours : changer de vue l’efface. Affichez ensuite la vue « Tout » pour l’ouvrir."
              : "Cette ligne n’est pas une exception : affichez la vue « Tout » pour l’ouvrir.",
      });
      return;
    }
    startTransition(() => {
      setSelectedRowId(lineId);
    });
  };

  const handleViewChange = (nextView: TakeoffDpgfComparisonView) => {
    if (nextView === currentView) return;

    startTransition(() => {
      onViewChange(nextView);
    });
  };

  const handleManualLinkSave = async (takeoffItemIds: string[]) => {
    if (!selectedRow) return;

    setManualLinkSaving(true);
    try {
      await saveTakeoffDpgfManualLink(data.job_id, {
        version_id: data.version_id,
        estimate_item_id: selectedRow.dpgf.estimate_item_id,
        takeoff_item_ids: takeoffItemIds,
      });

      toast.success({
        title: "Lien manuel mis à jour",
        description:
          takeoffItemIds.length > 0
            ? `${takeoffItemIds.length} item(s) reliés à la ligne DPGF.`
            : "La ligne repasse sans lien manuel explicite.",
      });
      setManualLinkModalOpen(false);
      onRefresh();
      void mutateRiskRadar();
    } catch (error) {
      toast.error({
        title: "Impossible de sauvegarder le lien manuel",
        description: isTakeoffApiError(error) ? error.message : "Erreur inconnue.",
      });
    } finally {
      setManualLinkSaving(false);
    }
  };

  const handleHypothesisSave = async (hypothesisText: string) => {
    if (!selectedRow) return;

    setManualLinkSaving(true);
    try {
      await saveTakeoffReviewDecision(data.job_id, {
        version_id: data.version_id,
        estimate_item_id: selectedRow.dpgf.estimate_item_id,
        decision: "manual_fix",
        reason: hypothesisText,
      });
      toast.success({
        title: "Hypothèse enregistrée",
        description: `Hypothèse appliquée à la ligne ${selectedRow.line_label}.`,
      });
      setManualLinkModalOpen(false);
      onRefresh();
      void mutateRiskRadar();
    } catch (error) {
      toast.error({
        title: "Impossible d'enregistrer l'hypothèse",
        description: isTakeoffApiError(error) ? error.message : "Erreur inconnue.",
      });
    } finally {
      setManualLinkSaving(false);
    }
  };

  const handleDecisionSave = async () => {
    const { decision: draftDecision, reason: decisionReason } = draft;
    if (!selectedRow || !draftDecision) {
      toast.info({
        title: "Sélection incomplète",
        description: "Choisissez d'abord une décision humaine explicite.",
      });
      return;
    }

    setDecisionSaving(true);
    try {
      await saveTakeoffReviewDecision(data.job_id, {
        version_id: data.version_id,
        estimate_item_id: selectedRow.dpgf.estimate_item_id,
        decision: draftDecision,
        reason: decisionReason.trim().length > 0 ? decisionReason.trim() : null,
      });
      // The line now holds this decision: a refresh that brings it back is not a change under the draft. What was
      // typed while it was being saved stays in progress.
      const saved = { decision: draftDecision, reason: decisionReason };
      setDraft((current) =>
        current.row?.line_id === selectedRow.line_id
          ? { ...current, start: saved, touched: !sameDecisionValues(current, saved) }
          : current
      );

      toast.success({
        title: "Décision enregistrée",
        description: `${DECISION_LABELS[draftDecision]} appliquée à la ligne.`,
      });
      onRefresh();
      void mutateRiskRadar();
    } catch (error) {
      toast.error({
        title: "Impossible d'enregistrer la décision",
        description: isTakeoffApiError(error) ? error.message : "Erreur inconnue.",
      });
    } finally {
      setDecisionSaving(false);
    }
  };

  const handleRiskStatusSave = async () => {
    if (!riskActionTarget) {
      return;
    }

    setRiskStatusSaving(true);
    try {
      await updateTakeoffRiskAlertStatus(data.job_id, riskActionTarget.alertId, {
        version_id: data.version_id,
        status: riskActionTarget.status,
        review_note: riskReviewNote.trim(),
      });

      toast.success({
        title: "Statut de risque mis à jour",
        description: `${riskActionTarget.causeLabel} passe en ${RISK_STATUS_LABELS[riskActionTarget.status].toLocaleLowerCase("fr-FR")}.`,
      });
      setRiskActionTarget(null);
      onRefresh();
      void mutateRiskRadar();
    } catch (error) {
      toast.error({
        title: "Impossible de mettre à jour le risque",
        description: isTakeoffApiError(error) ? error.message : "Erreur inconnue.",
      });
    } finally {
      setRiskStatusSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="overflow-hidden rounded-card border border-border bg-[linear-gradient(140deg,rgba(248,250,252,0.95),rgba(239,246,255,0.9))] p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <p className="text-xs uppercase tracking-widest text-muted-foreground">
              Revue preuves / prix / risque
            </p>
            <h2 className="mt-2 text-2xl font-semibold text-foreground">
              Comparaison DPGF explicable
            </h2>
            <p className="mt-2 text-sm leading-normal text-muted-foreground">
              Les suggestions restent visibles mais ne sont jamais appliquées sans validation
              humaine explicite.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={currentView === "all" ? "primary" : "secondary"}
              onClick={() => handleViewChange("all")}
            >
              Tout
            </Button>
            <Button
              type="button"
              size="sm"
              variant={currentView === "exceptions_only" ? "primary" : "secondary"}
              onClick={() => handleViewChange("exceptions_only")}
            >
              Exceptions seulement
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => exportRowsAsCsv(filteredRows, STATUS_LABELS)}
            >
              Export CSV
            </Button>
          </div>
        </div>

        <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-6">
          <SummaryCard label="Fiables" value={data.summary.reliable_matches} accent="text-success" />
          <SummaryCard label="À confirmer" value={data.summary.to_confirm} accent="text-warning" />
          <SummaryCard
            label="Écarts forts"
            value={data.summary.significant_gaps}
            accent="text-danger"
          />
          <SummaryCard
            label="Revue manuelle"
            value={data.summary.forced_manual}
            accent="text-info"
          />
          <SummaryCard
            label="Sans preuve"
            value={data.summary.lines_without_proof}
            accent="text-foreground-secondary"
          />
          <SummaryCard
            label="Items orphelins"
            value={data.summary.unused_takeoff_items}
            accent="text-foreground"
          />
        </div>
      </section>

      <RiskRadarSummary
        riskRadar={riskRadar}
        riskRadarError={riskRadarError}
        riskRadarLoading={riskRadarLoading}
        openRiskItems={openRiskItems}
        onOpenLine={openRiskLine}
        onRiskAction={setRiskActionTarget}
      />

      <section className="rounded-card border border-border bg-surface p-4 shadow-sm">
        <div className="grid gap-4 lg:grid-cols-[minmax(220px,260px)_minmax(220px,260px)_1fr_auto]">
          <div>
            <FieldLabel className="mb-2" htmlFor="dpgf-status-filter">
              Statut
            </FieldLabel>
            <NativeSelect
              id="dpgf-status-filter"
              size="sm"
              value={statusFilter}
              onChange={(event) => {
                const nextValue = event.target.value as ReviewStatusFilter;
                startToolbarTransition(() => {
                  setStatusFilter(nextValue);
                });
              }}
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
          </div>

          <div>
            <FieldLabel className="mb-2" htmlFor="dpgf-sort-key">
              Tri
            </FieldLabel>
            <NativeSelect
              id="dpgf-sort-key"
              size="sm"
              value={sortKey}
              onChange={(event) => {
                const nextValue = event.target.value as SortKey;
                startToolbarTransition(() => {
                  setSortKey(nextValue);
                });
              }}
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
          </div>

          <div>
            <FieldLabel className="mb-2" htmlFor="dpgf-search-query">
              Recherche
            </FieldLabel>
            <Input
              id="dpgf-search-query"
              name="dpgf_search_query"
              type="search"
              autoComplete="off"
              size="sm"
              value={searchQuery}
              placeholder="Ligne DPGF, preuve, item de métré…"
              onChange={(event) => {
                startToolbarTransition(() => {
                  setSearchQuery(event.target.value);
                });
              }}
            />
          </div>

          <div className="flex items-end">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                onRefresh();
                void mutateRiskRadar();
              }}
            >
              Rafraîchir
            </Button>
          </div>
        </div>

        <p className="mt-4 text-xs text-muted-foreground" aria-live="polite">
          {filteredRows.length} ligne(s) visibles sur {data.pagination.total} pour la vue{" "}
          {VIEW_LABELS[currentView]}
          {isToolbarPending ? " · filtrage…" : ""}
          {refreshing ? " · actualisation…" : ""}
        </p>

        {currentView === "exceptions_only" ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                startToolbarTransition(() => {
                  setStatusFilter(statusFilter === "significant_gap" ? "all" : "significant_gap");
                });
              }}
              className={`rounded-full px-2 py-1 text-xs font-medium transition ${
                statusFilter === "significant_gap"
                  ? "bg-danger-light text-danger"
                  : "bg-muted text-muted-foreground hover:bg-border"
              }`}
            >
              {exceptionCounts.significant_gap} écarts forts
            </button>
            <span className="text-subtle-foreground">·</span>
            <button
              type="button"
              onClick={() => {
                startToolbarTransition(() => {
                  setStatusFilter(statusFilter === "to_confirm" ? "all" : "to_confirm");
                });
              }}
              className={`rounded-full px-2 py-1 text-xs font-medium transition ${
                statusFilter === "to_confirm"
                  ? "bg-warning-light text-warning"
                  : "bg-muted text-muted-foreground hover:bg-border"
              }`}
            >
              {exceptionCounts.to_confirm} à confirmer
            </button>
            <span className="text-subtle-foreground">·</span>
            <button
              type="button"
              onClick={() => {
                startToolbarTransition(() => {
                  setStatusFilter(statusFilter === "unlinked" ? "all" : "unlinked");
                });
              }}
              className={`rounded-full px-2 py-1 text-xs font-medium transition ${
                statusFilter === "unlinked"
                  ? "bg-border text-foreground"
                  : "bg-muted text-muted-foreground hover:bg-border"
              }`}
            >
              {exceptionCounts.unlinked} sans preuve
            </button>
          </div>
        ) : null}
      </section>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(360px,0.9fr)]">
        <DpgfRowList
          filteredRows={filteredRows}
          selectedRowId={selectedRow?.line_id ?? null}
          onSelectRow={setSelectedRowId}
        />
        <SelectedRowReviewAside
          selectedRow={selectedRow}
          selectedLineRiskItems={selectedLineRiskItems}
          proofGroups={proofGroups}
          draftDecision={draft.decision}
          decisionReason={draft.reason}
          decisionSaving={decisionSaving}
          draftNotice={
            unlistedDraftRow
              ? { kind: "unlisted", viewLabel: VIEW_LABELS[currentView] }
              : refreshedDecision && selectedRow
                ? {
                    kind: "refreshed",
                    description: refreshedDecision,
                    applied: selectedRow.applied_decision !== null,
                  }
                : null
          }
          onTakeRefreshedDecision={() => setDraft(newDraft(selectedRow))}
          onDecisionSelect={(decision) => setDraft((current) => ({ ...current, decision, touched: true }))}
          onDecisionReasonChange={(reason) => setDraft((current) => ({ ...current, reason, touched: true }))}
          onDecisionSave={() => void handleDecisionSave()}
          onOpenManualLinkModal={() => setManualLinkModalOpen(true)}
          onOpenEvidencePanel={() => setEvidencePanelOpen(true)}
          onOpenPriceSuggestionPanel={() => setPriceSuggestionPanelOpen(true)}
          onRiskAction={setRiskActionTarget}
        />
      </div>

      <ManualLinkModal
        key={`${selectedRow?.line_id ?? "empty"}:${manualLinkModalOpen ? "open" : "closed"}`}
        open={manualLinkModalOpen}
        row={selectedRow}
        rows={data.rows}
        manualLinkCandidates={data.manual_link_candidates}
        saving={manualLinkSaving}
        onOpenChange={setManualLinkModalOpen}
        onSave={handleManualLinkSave}
        onSaveHypothesis={handleHypothesisSave}
      />

      {selectedRow ? (
        <>
          <TakeoffLineEvidencePanel
            open={evidencePanelOpen}
            onOpenChange={setEvidencePanelOpen}
            jobId={data.job_id}
            versionId={data.version_id}
            lineId={selectedRow.dpgf.estimate_item_id}
            lineLabel={selectedRow.line_label}
            sourceFileName={selectedRow.dpgf.source_file_name}
            sourcePage={selectedRow.dpgf.source_page}
            surfaceLabel="Preuves persistantes"
          />
          <PriceSuggestionPanel
            open={priceSuggestionPanelOpen}
            onOpenChange={setPriceSuggestionPanelOpen}
            jobId={data.job_id}
            versionId={data.version_id}
            estimateItemId={selectedRow.dpgf.estimate_item_id}
            lineLabel={selectedRow.line_label}
            onReviewComplete={() => {
              onRefresh();
              void mutateRiskRadar();
            }}
          />
        </>
      ) : null}

      <RiskStatusModal
        riskActionTarget={riskActionTarget}
        riskReviewNote={riskReviewNote}
        riskStatusSaving={riskStatusSaving}
        onOpenChange={(open) => {
          if (!open) {
            setRiskActionTarget(null);
          }
        }}
        onRiskReviewNoteChange={setRiskReviewNote}
        onSave={() => void handleRiskStatusSave()}
      />
    </div>
  );
}
