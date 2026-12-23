"use client";

import { formatPercent } from "@/lib/format/fr";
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

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { RegisterCardNote, RegisterTableScroll } from "@/components/ui/register-card";

import {
  formatConfidence,
  formatCostCents,
  formatDate,
  formatUpToDecimals,
  formatDurationMs,
  formatNumber,
} from "./takeoff-metrics-formatters";

// Each table sits flush in a register card (RegisterCard flush): the first column stays in view when the table
// scrolls inside its card, figures are right-aligned in data type.

const STATUS_BADGES: Record<string, { label: string; variant: NonNullable<BadgeProps["variant"]> }> = {
  completed: { label: "Terminée", variant: "success" },
  applied: { label: "Appliquée", variant: "info" },
  failed: { label: "Échouée", variant: "danger" },
  canceled: { label: "Annulée", variant: "neutral" },
  processing: { label: "En cours", variant: "warning" },
  pending: { label: "En attente", variant: "neutral" },
};

function StatusBadge({ status }: { status: string }) {
  const badge = STATUS_BADGES[status];
  return <Badge size="sm" variant={badge?.variant ?? "neutral"}>{badge?.label ?? status}</Badge>;
}

export function ErrorsTable({ errors }: { errors: TakeoffMetricsErrorEntry[] }) {
  if (errors.length === 0) {
    return <RegisterCardNote>Aucune erreur sur la période.</RegisterCardNote>;
  }

  return (
    <RegisterTableScroll label="Tableau des codes erreur">
      <table className="register-table" data-register="synthese">
        <thead>
          <tr>
            <th scope="col" data-sticky="start">Code</th>
            <th scope="col" data-figure>Occurrences</th>
            <th scope="col" data-figure>Dernière occurrence</th>
          </tr>
        </thead>
        <tbody>
          {errors.map((entry) => (
            <tr key={entry.errorCode}>
              <td data-sticky="start" className="typo-data">{entry.errorCode}</td>
              <td data-figure>{entry.count}</td>
              <td data-figure className="text-muted-foreground">{formatDate(entry.lastOccurrence)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </RegisterTableScroll>
  );
}

export function RecentJobsTable({ jobs }: { jobs: TakeoffMetricsRecentJob[] }) {
  if (jobs.length === 0) {
    return <RegisterCardNote>Aucune extraction sur la période.</RegisterCardNote>;
  }

  return (
    <RegisterTableScroll label="Tableau des extractions récentes">
      <table className="register-table min-w-[40rem]" data-register="synthese">
        <thead>
          <tr>
            <th scope="col" data-sticky="start">Statut</th>
            <th scope="col">Niveau</th>
            <th scope="col">Modèle</th>
            <th scope="col" data-figure>Durée</th>
            <th scope="col" data-figure>Coût</th>
            <th scope="col" data-figure>Score extraction</th>
            <th scope="col" data-figure>Date</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <tr key={job.id}>
              <td data-sticky="start"><StatusBadge status={job.status} /></td>
              <td className="typo-data">{job.level}</td>
              <td className="typo-data text-muted-foreground">{job.model ?? "-"}</td>
              <td data-figure>{formatDurationMs(job.durationMs)}</td>
              <td data-figure>{formatCostCents(job.costCents)}</td>
              <td data-figure className={job.confidence == null ? "text-muted-foreground" : undefined}>
                {formatConfidence(job.confidence)}
              </td>
              <td data-figure className="text-muted-foreground">{formatDate(job.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </RegisterTableScroll>
  );
}

export function CostByLevelTable({ data }: { data: TakeoffMetricsCostByLevel[] }) {
  if (data.length === 0) {
    return <RegisterCardNote>Aucune donnée de coût.</RegisterCardNote>;
  }

  return (
    <RegisterTableScroll label="Tableau des coûts par niveau">
      <table className="register-table" data-register="synthese">
        <thead>
          <tr>
            <th scope="col" data-sticky="start">Niveau</th>
            <th scope="col" data-figure>Coût</th>
            <th scope="col" data-figure>Extractions</th>
            <th scope="col" data-figure>Durée moy.</th>
            <th scope="col" data-figure>Taux d’échec</th>
            <th scope="col" data-figure>Lignes/extraction</th>
          </tr>
        </thead>
        <tbody>
          {data.map((entry) => (
            <tr key={entry.level}>
              <td data-sticky="start" className="typo-data">{entry.level}</td>
              <td data-figure>{formatCostCents(entry.totalCostCents)}</td>
              <td data-figure>{entry.jobCount}</td>
              <td data-figure>{formatDurationMs(entry.avgDurationMs)}</td>
              <td data-figure>{formatPercent(entry.failureRate)}</td>
              <td data-figure>{formatUpToDecimals(entry.avgItemsPerJob)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </RegisterTableScroll>
  );
}

export function CorrectionEventsTable({
  events,
}: {
  events: TakeoffCorrectionMetricsEventCount[];
}) {
  if (events.length === 0) {
    return <RegisterCardNote>Aucune correction explicite enregistrée sur la période.</RegisterCardNote>;
  }

  return (
    <RegisterTableScroll label="Tableau des corrections enregistrées">
      <table className="register-table" data-register="synthese">
        <thead>
          <tr>
            <th scope="col" data-sticky="start">Signal</th>
            <th scope="col" data-figure>Occurrences</th>
          </tr>
        </thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.type}>
              <td data-sticky="start">{event.label}</td>
              <td data-figure>{formatNumber(event.count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </RegisterTableScroll>
  );
}

export function CorrectionByLevelTable({
  rows,
}: {
  rows: TakeoffCorrectionMetricsByLevel[];
}) {
  if (rows.length === 0) {
    return <RegisterCardNote>Aucun dossier exploitable pour la lecture métier.</RegisterCardNote>;
  }

  return (
    <RegisterTableScroll label="Tableau de la lecture métier par niveau">
      <table className="register-table" data-register="synthese">
        <thead>
          <tr>
            <th scope="col" data-sticky="start">Niveau</th>
            <th scope="col" data-figure>Dossiers corrigés</th>
            <th scope="col" data-figure>Validation rapide</th>
            <th scope="col" data-figure>Sans retouche</th>
            <th scope="col" data-figure>Taux correction</th>
            <th scope="col" data-figure>Taux validation rapide</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.level}>
              <td data-sticky="start" className="typo-data">{row.level}</td>
              <td data-figure>{formatNumber(row.correctedJobs)}</td>
              <td data-figure>{formatNumber(row.quicklyValidatedJobs)}</td>
              <td data-figure>{formatNumber(row.untouchedSuccessfulJobs)}</td>
              <td data-figure>{formatPercent(row.correctionRate)}</td>
              <td data-figure>{formatPercent(row.quickValidationRate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </RegisterTableScroll>
  );
}

/** TI-686 D10 (H19): per rule, the false positives declared at forcing over the applied lines it fails. */
export function RuleForcingTable({ data }: { data: TakeoffRuleForcingMetrics }) {
  return (
    <div>
      <p className="max-w-4xl px-6 pb-4 text-sm text-muted-foreground">{TAKEOFF_RULE_FORCING_GUIDE}</p>
      {data.forcedLines === 0 ? <RegisterCardNote>Aucune ligne forcée sur la période.</RegisterCardNote> : null}
      <RegisterTableScroll label="Tableau des forçages par règle">
        <table className="register-table min-w-[40rem]" data-register="synthese">
          <thead>
            <tr>
              <th scope="col" data-sticky="start">Règle</th>
              <th scope="col" data-figure>Lignes en échec appliquées</th>
              <th scope="col" data-figure>Forcées</th>
              <th scope="col" data-figure>Faux positifs déclarés au forçage</th>
              <th scope="col" data-figure>Taux observé (n/N)</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr key={row.rule}>
                <td data-sticky="start">{row.label}</td>
                <td data-figure>{formatNumber(row.failedLines)}</td>
                <td data-figure>{formatNumber(row.forcedLines)}</td>
                <td data-figure>{formatNumber(row.falsePositiveLines)}</td>
                <td data-figure className={row.canBlock && row.falsePositiveRate !== null ? undefined : "text-muted-foreground"}>
                  {!row.canBlock
                    ? "Sans objet"
                    : row.falsePositiveRate === null
                      ? "-"
                      : `${formatPercent(row.falsePositiveRate)} (${formatNumber(row.falsePositiveLines)}/${formatNumber(row.failedLines)})`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </RegisterTableScroll>
      <p className="border-t border-border-subtle px-6 pt-2 text-xs text-muted-foreground">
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
    return <RegisterCardNote>Aucune semaine pilote disponible.</RegisterCardNote>;
  }

  return (
    <RegisterTableScroll label="Tableau du suivi hebdo pilote">
      <table className="register-table min-w-[40rem]" data-register="synthese">
        <thead>
          <tr>
            <th scope="col" data-sticky="start">Semaine</th>
            <th scope="col" data-figure>Volume</th>
            <th scope="col" data-figure>Coût moyen</th>
            <th scope="col" data-figure>Temps moyen</th>
            <th scope="col" data-figure>Taux correction</th>
            <th scope="col" data-figure>Satisfaction</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td data-sticky="start">{row.label}</td>
              <td data-figure>{formatNumber(row.totalJobs)}</td>
              <td data-figure>{formatCostCents(row.avgCostCentsPerJob)}</td>
              <td data-figure>{formatDurationMs(row.avgDurationMs)}</td>
              <td data-figure>{formatPercent(row.correctionRate)}</td>
              <td data-figure>{formatPercent(row.satisfactionRate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </RegisterTableScroll>
  );
}
