"use client";

import type {
  TakeoffCorrectionMetricsByLevel,
  TakeoffCorrectionMetricsEventCount,
  TakeoffMetricsCostByLevel,
  TakeoffMetricsErrorEntry,
  TakeoffMetricsRecentJob,
  TakeoffRuleForcingMetrics,
} from "@/lib/takeoff/types";
import { TAKEOFF_RULE_FORCING_GUIDE, TAKEOFF_RULE_FORCING_RATE_NOTE } from "@/lib/takeoff/metrics-types";
import type { TakeoffPilotWeeklySnapshot } from "@/lib/takeoff/pilot-metrics";

import {
  formatConfidence,
  formatCostCents,
  formatDate,
  formatDecimal,
  formatDurationMs,
  formatNumber,
  formatPercent,
} from "./takeoff-metrics-formatters";

const STATUS_BADGE_CLASSES: Record<string, string> = {
  completed: "bg-success-light text-success",
  applied: "bg-info-light text-info",
  failed: "bg-danger-light text-danger",
  canceled: "bg-muted text-muted-foreground",
  processing: "bg-warning-light text-warning",
  pending: "bg-muted text-muted-foreground",
};

const STATUS_LABELS: Record<string, string> = {
  completed: "Terminée",
  applied: "Appliquée",
  failed: "Échouée",
  canceled: "Annulée",
  processing: "En cours",
  pending: "En attente",
};

function StatusBadge({ status }: { status: string }) {
  const classes = STATUS_BADGE_CLASSES[status] ?? "bg-muted text-muted-foreground";
  return (
    <span className={`inline-block rounded-full px-2 py-1 text-xs font-semibold ${classes}`}>
      {STATUS_LABELS[status] ?? status}
    </span>
  );
}

function ConfidenceCell({ value }: { value: number | null }) {
  if (value == null) {
    return <span className="text-subtle-foreground">-</span>;
  }

  return (
    <span className="font-semibold text-foreground-secondary">
      {formatConfidence(value)}
    </span>
  );
}

export function ErrorsTable({ errors }: { errors: TakeoffMetricsErrorEntry[] }) {
  if (errors.length === 0) {
    return (
      <div className="flex h-24 items-center justify-center text-sm text-muted-foreground">
        Aucune erreur sur la période.
      </div>
    );
  }

  return (
    <div className="table-scroll" role="region" aria-label="Top codes erreur" tabIndex={0}>
      <table className="sheet-table w-full min-w-[400px] text-sm">
        <thead className="bg-surface-subtle text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-cell-x py-cell-y">Code</th>
            <th className="px-cell-x py-cell-y text-right">Occurrences</th>
            <th className="px-cell-x py-cell-y text-right">Dernière occurrence</th>
          </tr>
        </thead>
        <tbody>
          {errors.map((entry) => (
            <tr key={entry.errorCode} className="border-t border-border-subtle">
              <td className="px-cell-x py-cell-y font-mono text-xs">{entry.errorCode}</td>
              <td className="px-cell-x py-cell-y text-right font-semibold">{entry.count}</td>
              <td className="px-cell-x py-cell-y text-right text-muted-foreground">
                {formatDate(entry.lastOccurrence)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RecentJobsTable({ jobs }: { jobs: TakeoffMetricsRecentJob[] }) {
  if (jobs.length === 0) {
    return (
      <div className="flex h-24 items-center justify-center text-sm text-muted-foreground">
        Aucune extraction sur la période.
      </div>
    );
  }

  return (
    <div className="table-scroll" role="region" aria-label="Extractions récentes" tabIndex={0}>
      <table className="sheet-table w-full min-w-[700px] text-sm">
        <thead className="bg-surface-subtle text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-cell-x py-cell-y">Statut</th>
            <th className="px-cell-x py-cell-y">Niveau</th>
            <th className="px-cell-x py-cell-y">Modèle</th>
            <th className="px-cell-x py-cell-y text-right">Durée</th>
            <th className="px-cell-x py-cell-y text-right">Coût</th>
            <th className="px-cell-x py-cell-y text-right">Score extraction</th>
            <th className="px-cell-x py-cell-y text-right">Date</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <tr key={job.id} className="border-t border-border-subtle">
              <td className="px-cell-x py-cell-y">
                <StatusBadge status={job.status} />
              </td>
              <td className="px-cell-x py-cell-y font-semibold">{job.level}</td>
              <td className="px-cell-x py-cell-y text-muted-foreground">{job.model ?? "-"}</td>
              <td className="px-cell-x py-cell-y text-right">{formatDurationMs(job.durationMs)}</td>
              <td className="px-cell-x py-cell-y text-right">{formatCostCents(job.costCents)}</td>
              <td className="px-cell-x py-cell-y text-right">
                <ConfidenceCell value={job.confidence} />
              </td>
              <td className="px-cell-x py-cell-y text-right text-muted-foreground">
                {formatDate(job.createdAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CostByLevelTable({ data }: { data: TakeoffMetricsCostByLevel[] }) {
  if (data.length === 0) {
    return (
      <div className="flex h-24 items-center justify-center text-sm text-muted-foreground">
        Aucune donnée de coût.
      </div>
    );
  }

  return (
    <div className="table-scroll" role="region" aria-label="Coût par niveau" tabIndex={0}>
      <table className="sheet-table w-full min-w-[720px] text-sm">
        <thead className="bg-surface-subtle text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-cell-x py-cell-y">Niveau</th>
            <th className="px-cell-x py-cell-y text-right">Coût</th>
            <th className="px-cell-x py-cell-y text-right">Extractions</th>
            <th className="px-cell-x py-cell-y text-right">Durée moy.</th>
            <th className="px-cell-x py-cell-y text-right">Taux d’échec</th>
            <th className="px-cell-x py-cell-y text-right">Lignes/extraction</th>
          </tr>
        </thead>
        <tbody>
          {data.map((entry) => (
            <tr key={entry.level} className="border-t border-border-subtle">
              <td className="px-cell-x py-cell-y font-semibold">{entry.level}</td>
              <td className="px-cell-x py-cell-y text-right">{formatCostCents(entry.totalCostCents)}</td>
              <td className="px-cell-x py-cell-y text-right font-semibold">{entry.jobCount}</td>
              <td className="px-cell-x py-cell-y text-right">{formatDurationMs(entry.avgDurationMs)}</td>
              <td className="px-cell-x py-cell-y text-right">{formatPercent(entry.failureRate)} %</td>
              <td className="px-cell-x py-cell-y text-right">{formatDecimal(entry.avgItemsPerJob)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CorrectionEventsTable({
  events,
}: {
  events: TakeoffCorrectionMetricsEventCount[];
}) {
  if (events.length === 0) {
    return (
      <div className="flex h-24 items-center justify-center text-sm text-muted-foreground">
        Aucune correction explicite enregistrée sur la période.
      </div>
    );
  }

  return (
    <div className="table-scroll" role="region" aria-label="Corrections enregistrées" tabIndex={0}>
      <table className="sheet-table w-full min-w-[420px] text-sm">
        <thead className="bg-surface-subtle text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-cell-x py-cell-y">Signal</th>
            <th className="px-cell-x py-cell-y text-right">Occurrences</th>
          </tr>
        </thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.type} className="border-t border-border-subtle">
              <td className="px-cell-x py-cell-y">{event.label}</td>
              <td className="px-cell-x py-cell-y text-right font-semibold">{formatNumber(event.count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CorrectionByLevelTable({
  rows,
}: {
  rows: TakeoffCorrectionMetricsByLevel[];
}) {
  if (rows.length === 0) {
    return (
      <div className="flex h-24 items-center justify-center text-sm text-muted-foreground">
        Aucun dossier exploitable pour la lecture métier.
      </div>
    );
  }

  return (
    <div className="table-scroll" role="region" aria-label="Lecture métier par niveau" tabIndex={0}>
      <table className="sheet-table w-full min-w-[720px] text-sm">
        <thead className="bg-surface-subtle text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-cell-x py-cell-y">Niveau</th>
            <th className="px-cell-x py-cell-y text-right">Dossiers corrigés</th>
            <th className="px-cell-x py-cell-y text-right">Validation rapide</th>
            <th className="px-cell-x py-cell-y text-right">Sans retouche</th>
            <th className="px-cell-x py-cell-y text-right">Taux correction</th>
            <th className="px-cell-x py-cell-y text-right">Taux validation rapide</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.level} className="border-t border-border-subtle">
              <td className="px-cell-x py-cell-y font-semibold">{row.level}</td>
              <td className="px-cell-x py-cell-y text-right">{formatNumber(row.correctedJobs)}</td>
              <td className="px-cell-x py-cell-y text-right">{formatNumber(row.quicklyValidatedJobs)}</td>
              <td className="px-cell-x py-cell-y text-right">{formatNumber(row.untouchedSuccessfulJobs)}</td>
              <td className="px-cell-x py-cell-y text-right">{formatPercent(row.correctionRate)} %</td>
              <td className="px-cell-x py-cell-y text-right">
                {formatPercent(row.quickValidationRate)} %
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** TI-686 D10 (H19): per rule, the false positives declared at forcing over the applied lines it fails. */
export function RuleForcingTable({ data }: { data: TakeoffRuleForcingMetrics }) {
  return (
    <div>
      <p className="px-4 pt-4 text-xs text-muted-foreground">{TAKEOFF_RULE_FORCING_GUIDE}</p>
      {data.forcedLines === 0 ? (
        <p className="px-4 pt-4 text-sm text-muted-foreground">Aucune ligne forcée sur la période.</p>
      ) : null}
      <div className="table-scroll" role="region" aria-label="Forçages par règle" tabIndex={0}>
        <table className="sheet-table w-full min-w-[760px] text-sm">
          <thead className="bg-surface-subtle text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-cell-x py-cell-y">Règle</th>
              <th className="px-cell-x py-cell-y text-right">Lignes en échec appliquées</th>
              <th className="px-cell-x py-cell-y text-right">Forcées</th>
              <th className="px-cell-x py-cell-y text-right">Faux positifs déclarés au forçage</th>
              <th className="px-cell-x py-cell-y text-right">Taux observé (n/N)</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr key={row.rule} className="border-t border-border-subtle">
                <td className="px-cell-x py-cell-y">{row.label}</td>
                <td className="px-cell-x py-cell-y text-right">{formatNumber(row.failedLines)}</td>
                <td className="px-cell-x py-cell-y text-right">{formatNumber(row.forcedLines)}</td>
                <td className="px-cell-x py-cell-y text-right">{formatNumber(row.falsePositiveLines)}</td>
                <td className="px-cell-x py-cell-y text-right font-semibold">
                  {!row.canBlock
                    ? "Sans objet"
                    : row.falsePositiveRate === null
                      ? "-"
                      : `${formatPercent(row.falsePositiveRate)} % (${formatNumber(row.falsePositiveLines)}/${formatNumber(row.failedLines)})`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-border-subtle px-4 py-4 text-xs text-muted-foreground">
        {TAKEOFF_RULE_FORCING_RATE_NOTE}
      </p>
    </div>
  );
}

export function PilotWeeklyTable({
  rows,
}: {
  rows: TakeoffPilotWeeklySnapshot[];
}) {
  if (rows.length === 0) {
    return (
      <div className="flex h-24 items-center justify-center text-sm text-muted-foreground">
        Aucune semaine pilote disponible.
      </div>
    );
  }

  return (
    <table className="sheet-table w-full min-w-[760px] text-sm">
      <thead className="bg-surface-subtle text-left text-xs text-muted-foreground">
        <tr>
          <th className="px-cell-x py-cell-y">Semaine</th>
          <th className="px-cell-x py-cell-y text-right">Volume</th>
          <th className="px-cell-x py-cell-y text-right">Coût moyen</th>
          <th className="px-cell-x py-cell-y text-right">Temps moyen</th>
          <th className="px-cell-x py-cell-y text-right">Taux correction</th>
          <th className="px-cell-x py-cell-y text-right">Satisfaction</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className="border-t border-border-subtle">
            <td className="px-cell-x py-cell-y font-semibold">{row.label}</td>
            <td className="px-cell-x py-cell-y text-right">{formatNumber(row.totalJobs)}</td>
            <td className="px-cell-x py-cell-y text-right">
              {formatCostCents(row.avgCostCentsPerJob)}
            </td>
            <td className="px-cell-x py-cell-y text-right">
              {formatDurationMs(row.avgDurationMs)}
            </td>
            <td className="px-cell-x py-cell-y text-right">
              {formatPercent(row.correctionRate)} %
            </td>
            <td className="px-cell-x py-cell-y text-right">
              {formatPercent(row.satisfactionRate)} %
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
