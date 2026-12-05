"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import useSWR from "swr";

import { LoadingState } from "@/components/layout/loading-state";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { RegisterCard, RegisterCardNote } from "@/components/ui/register-card";
import { RegisterPageHeader } from "@/components/ui/register-page-header";

import {
  PilotCard,
  PilotDecisionCard,
  ReliabilityFigures,
} from "@/components/takeoff/metrics/TakeoffMetricsDashboardCards";
import {
  JobTrendChart,
  TokenBreakdownBar,
} from "@/components/takeoff/metrics/TakeoffMetricsDashboardCharts";
import {
  LevelSelector,
  PeriodSelector,
} from "@/components/takeoff/metrics/TakeoffMetricsDashboardControls";
import {
  CorrectionByLevelTable,
  CorrectionEventsTable,
  CostByLevelTable,
  ErrorsTable,
  PilotWeeklyTable,
  RecentJobsTable,
  RuleForcingTable,
} from "@/components/takeoff/metrics/TakeoffMetricsDashboardTables";
import {
  formatConfidence,
  formatCostCents,
  formatDecimal,
  formatDurationMs,
  formatGeneratedAt,
  formatNumber,
  formatPercent,
} from "@/components/takeoff/metrics/takeoff-metrics-formatters";
import type {
  TakeoffLevel,
  TakeoffMetricsPeriod,
} from "@/lib/takeoff/types";
import {
  TAKEOFF_HIGH_SCORE_MAX_MATERIAL_CORRECTION_RATE,
  TAKEOFF_HIGH_SCORE_RATE_NOTE,
  TAKEOFF_HIGH_SCORE_THRESHOLD,
  type TakeoffMetricsPilotStatsPayload,
} from "@/lib/takeoff/pilot-metrics";

type ApiEnvelope<T> = {
  ok?: boolean;
  data?: T;
  error?: { message?: string };
};

async function fetcher<T>(url: string): Promise<T> {
  const response = await fetch(url);
  const json = (await response.json()) as ApiEnvelope<T>;
  if (!response.ok || !json.ok) {
    throw new Error(json.error?.message ?? "Erreur lors du chargement.");
  }
  return json.data as T;
}

const PAGE_DESCRIPTION =
  "Observabilité des extractions, des coûts, des corrections humaines et du pilote client.";

const PERIOD_NAMES: Record<TakeoffMetricsPeriod, string> = { "7d": "7 jours", "30d": "30 jours", "90d": "90 jours" };

/** Reading content: the page keeps the board's measure, its cards two by two from 80rem where they are short. */
function MetricsPage({ actions, children }: { actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto min-w-0 max-w-[70rem] space-y-6">
      <RegisterPageHeader
        meta="Administration · Métré"
        title="Suivi des métrés"
        description={PAGE_DESCRIPTION}
        actions={actions}
      />
      {children}
    </div>
  );
}

function Pair({ children, columns = "min-[80rem]:grid-cols-2" }: { children: ReactNode; columns?: string }) {
  return <div className={`grid items-start gap-6 ${columns}`}>{children}</div>;
}

export function TakeoffMetricsDashboard({ tenantId }: { tenantId: string }) {
  const [period, setPeriod] = useState<TakeoffMetricsPeriod>("30d");
  const [level, setLevel] = useState<"all" | TakeoffLevel>("all");
  const levelFilterSuffix = level === "all" ? "" : `&level=${level}`;

  const { data, error, isLoading } = useSWR<TakeoffMetricsPilotStatsPayload>(
    `/api/takeoff/stats?period=${period}${levelFilterSuffix}&t=${tenantId}`,
    fetcher,
    { revalidateOnFocus: false, refreshInterval: 120_000 }
  );

  if (isLoading) {
    return (
      <MetricsPage>
        <RegisterCard title="Chiffres de la période">
          <LoadingState label="Chargement des métriques…" className="py-12" />
        </RegisterCard>
      </MetricsPage>
    );
  }

  if (error || !data) {
    return (
      <MetricsPage>
        <RegisterCard flush title="Chiffres de la période">
          <RegisterCardNote role="alert">{error?.message ?? "Impossible de charger les métriques."}</RegisterCardNote>
        </RegisterCard>
      </MetricsPage>
    );
  }

  const terminalJobs = data.kpis.completedJobs + data.kpis.failedJobs + data.kpis.canceledJobs;
  const calibration = data.calibration;

  return (
    <MetricsPage
      actions={
        <>
          <PeriodSelector value={period} onChange={setPeriod} />
          <LevelSelector value={level} onChange={setLevel} />
          <p className="typo-data text-muted-foreground">{formatGeneratedAt(data.generatedAt)}</p>
        </>
      }
    >
      <Pair columns="min-[80rem]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <PilotDecisionCard data={data.pilot.goNoGo} />
        <PilotCard pilot={data.pilot} />
      </Pair>

      <RegisterCard title="Chiffres de la période" fact={PERIOD_NAMES[period]}>
        <KeyFigureGrid>
          <KeyFigure
            size="atelier"
            label="Total extractions"
            value={String(data.kpis.totalJobs)}
            note={`${data.kpis.completedJobs} complètes, ${data.kpis.failedJobs} échouées`}
          />
          <KeyFigure
            size="atelier"
            label="Taux de succès"
            value={`${formatPercent(data.kpis.successRate)} %`}
            note={`${data.kpis.completedJobs} / ${terminalJobs} terminaux`}
            // A rate against its thresholds: its colour tells whether the extractions hold.
            tone={data.kpis.successRate >= 90 ? "success" : data.kpis.successRate >= 70 ? "warning" : "danger"}
          />
          <KeyFigure
            size="atelier"
            label="Durée moyenne"
            value={formatDurationMs(data.kpis.avgDurationMs)}
            note="Extractions complètes uniquement"
          />
          <KeyFigure
            size="atelier"
            label="Coût total"
            value={formatCostCents(data.kpis.totalCostCents)}
            note={`Moy. ${formatCostCents(data.kpis.avgCostCentsPerJob)} / extraction`}
          />
          <KeyFigure
            size="atelier"
            label="Score automatique moyen"
            value={formatConfidence(data.kpis.avgConfidence)}
            note="Signal automatique, pas une preuve de justesse"
          />
          <KeyFigure
            size="atelier"
            label="Lignes / extraction"
            value={formatDecimal(data.kpis.avgItemsPerJob)}
            note="Moyenne sur la période"
          />
          <KeyFigure
            size="atelier"
            label="Dossiers corrigés"
            value={formatNumber(data.corrections.kpis.correctedJobs)}
            note={`${formatPercent(data.corrections.kpis.correctionRate)} % des dossiers exploitables`}
          />
          <KeyFigure
            size="atelier"
            label="Validation rapide"
            value={formatNumber(data.corrections.kpis.quicklyValidatedJobs)}
            note={`${formatPercent(data.corrections.kpis.quickValidationRate)} % validés après revue`}
          />
          <KeyFigure
            size="atelier"
            label="Sans retouche"
            value={formatNumber(data.corrections.kpis.untouchedSuccessfulJobs)}
            note="Dossiers terminés/appliqués sans action explicite"
          />
          <KeyFigure
            size="atelier"
            label="Événements de correction"
            value={formatNumber(data.corrections.kpis.totalEvents)}
            note="Historique consolidé des corrections humaines"
          />
          <KeyFigure
            size="atelier"
            label="Lignes à score élevé corrigées"
            value={calibration.appliedHighScoreItems > 0
              ? `${formatPercent(calibration.appliedHighScoreMaterialCorrectionRate)} %`
              : "-"}
            // TI-681: the sample size n first, then how to read the rate (an indicator, never a reliability bound).
            note={`${
              calibration.status === "no_data"
                ? `n = 0 : aucune ligne appliquée avec score ≥ ${formatConfidence(TAKEOFF_HIGH_SCORE_THRESHOLD)}`
                : calibration.status === "insufficient"
                  ? `n = ${formatNumber(calibration.appliedHighScoreItems)} : ${calibration.appliedHighScoreMateriallyCorrectedItems}/${calibration.appliedHighScoreItems} corrigées · seulement ${calibration.appliedHighScoreItems}/${calibration.minimumSampleSize} lignes appliquées`
                  : `n = ${formatNumber(calibration.appliedHighScoreItems)} : ${calibration.appliedHighScoreMateriallyCorrectedItems}/${calibration.appliedHighScoreItems} lignes appliquées avec score ≥ ${formatConfidence(TAKEOFF_HIGH_SCORE_THRESHOLD)} corrigées`
            }.${calibration.status === "no_data" ? "" : ` ${TAKEOFF_HIGH_SCORE_RATE_NOTE}`}`}
            // The rate against its target: a sample too small is a state to complete, not a pass.
            tone={calibration.status !== "sufficient"
              ? "warning"
              : calibration.appliedHighScoreMaterialCorrectionRate === 0
                ? "success"
                : calibration.appliedHighScoreMaterialCorrectionRate <= TAKEOFF_HIGH_SCORE_MAX_MATERIAL_CORRECTION_RATE
                  ? "warning"
                  : "danger"}
          />
          <KeyFigure
            size="atelier"
            label="Preuves niveau C"
            value={calibration.levelCIncludedItems > 0 ? `${formatPercent(calibration.levelCLocalizedProofCoverage)} %` : "-"}
            note={calibration.levelCIncludedItems > 0
              ? `${calibration.levelCLocalizedProofItems}/${calibration.levelCIncludedItems} lignes avec preuve et page`
              : "Aucune ligne niveau C exploitable"}
            tone={calibration.levelCIncludedItems === 0
              ? "default"
              : calibration.levelCLocalizedProofCoverage === 100 ? "success" : "danger"}
          />
        </KeyFigureGrid>
      </RegisterCard>

      {/* Two short lists side by side; the wide tables below take the whole measure. */}
      <Pair>
        <RegisterCard flush title="Corrections enregistrées">
          <CorrectionEventsTable events={data.corrections.eventCounts} />
        </RegisterCard>
        <RegisterCard flush title="Top codes erreur">
          <ErrorsTable errors={data.topErrors} />
        </RegisterCard>
      </Pair>

      <RegisterCard flush title="Lecture métier par niveau">
        <CorrectionByLevelTable rows={data.corrections.byLevel} />
      </RegisterCard>

      <RegisterCard flush title="Forçages par règle">
        <RuleForcingTable data={data.ruleForcing} />
      </RegisterCard>

      <RegisterCard flush title="Suivi hebdo pilote" fact="Par semaine">
        <p className="px-6 pb-2 text-sm text-muted-foreground">
          Volume, coût moyen, temps moyen, taux de correction et satisfaction par semaine.
        </p>
        <PilotWeeklyTable rows={data.pilot.weeklySnapshots} />
      </RegisterCard>

      <Pair>
        <RegisterCard title="Tendance des extractions">
          <JobTrendChart trend={data.trend} />
        </RegisterCard>
        <RegisterCard flush title="Coût par niveau">
          <CostByLevelTable data={data.costByLevel} />
        </RegisterCard>
      </Pair>

      <Pair>
        <RegisterCard title="Répartition des tokens">
          <TokenBreakdownBar data={data.tokenBreakdown} />
        </RegisterCard>
        <RegisterCard title="Fiabilité technique">
          <ReliabilityFigures data={data.reliability} />
        </RegisterCard>
      </Pair>

      <RegisterCard flush title="Extractions récentes">
        <RecentJobsTable jobs={data.recentJobs} />
      </RegisterCard>
    </MetricsPage>
  );
}
