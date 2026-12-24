"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import useSWR from "swr";

import { LoadingState } from "@/components/layout/loading-state";
import { Disclosure } from "@/components/ui/disclosure";
import { InfoPopover } from "@/components/ui/info-popover";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { RegisterCard, RegisterCardNote } from "@/components/ui/register-card";
import { PageHeader } from "@/components/layout/page-header";

import {
  PilotDecisionCard,
  PilotStatusBadge,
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
  formatUpToDecimals,
  formatDurationMs,
  formatGeneratedAt,
  formatNumber,
} from "@/components/takeoff/metrics/takeoff-metrics-formatters";
import { formatPercent } from "@/lib/format/fr";
import { plural } from "@/lib/text/plural";
import { TAKEOFF_RULE_FORCING_GUIDE } from "@/lib/takeoff/metrics-types";
import { userErrorMessage } from "@/lib/http/user-error-message";
import type {
  TakeoffLevel,
  TakeoffMetricsPeriod,
} from "@/lib/takeoff/types";
import type { TakeoffMetricsPilotStatsPayload } from "@/lib/takeoff/pilot-metrics";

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

/** The cards of the page, two by two once their own column is wide enough for two short ones. */
function MetricsPage({ tag, context, actions, children }: {
  tag?: ReactNode;
  context?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="@container min-w-0 space-y-6">
      <PageHeader
        breadcrumbs={[{ label: "Administration", href: "/dashboard/admin" }]}
        title="Suivi des métrés"
        tag={tag}
        context={context}
        actions={actions}
      />
      {children}
    </div>
  );
}

function Pair({ children }: { children: ReactNode }) {
  return <div className="grid items-start gap-6 @5xl:grid-cols-2">{children}</div>;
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
          <RegisterCardNote role="alert">{userErrorMessage(error, "Impossible de charger les métriques.")}</RegisterCardNote>
        </RegisterCard>
      </MetricsPage>
    );
  }

  return (
    <MetricsPage
      tag={<PilotStatusBadge killSwitchEnabled={data.pilot.killSwitchEnabled} />}
      context={`Mis à jour le ${formatGeneratedAt(data.generatedAt)}`}
      actions={
        <>
          <PeriodSelector value={period} onChange={setPeriod} />
          <LevelSelector value={level} onChange={setLevel} />
        </>
      }
    >
      <PilotDecisionCard data={data.pilot.goNoGo} satisfactionDefinition={data.pilot.satisfactionDefinition} />

      <RegisterCard title="Chiffres de la période">
        <KeyFigureGrid>
          <KeyFigure
            label="Analyses"
            value={String(data.kpis.totalJobs)}
            note={`${plural(data.kpis.completedJobs, "complète")}, ${plural(data.kpis.failedJobs, "échouée")}`}
          />
          <KeyFigure
            label="Taux de succès"
            value={formatPercent(data.kpis.successRate)}
            // A rate against its thresholds: its colour tells whether the analyses hold.
            tone={data.kpis.successRate >= 90 ? "success" : data.kpis.successRate >= 70 ? "warning" : "danger"}
          />
          <KeyFigure
            label="Durée moyenne"
            value={formatDurationMs(data.kpis.avgDurationMs)}
            note="Analyses complètes"
          />
          <KeyFigure
            label="Coût total"
            value={formatCostCents(data.kpis.totalCostCents)}
          />
          <KeyFigure
            label="Score automatique moyen"
            value={formatConfidence(data.kpis.avgConfidence)}
            note="Pas une preuve de justesse"
          />
          <KeyFigure
            label="Lignes / analyse"
            value={formatUpToDecimals(data.kpis.avgItemsPerJob)}
          />
          <KeyFigure
            label="Dossiers corrigés"
            value={formatNumber(data.corrections.kpis.correctedJobs)}
            note={`${formatPercent(data.corrections.kpis.correctionRate)} des dossiers exploitables`}
          />
          <KeyFigure
            label="Validation rapide"
            value={formatNumber(data.corrections.kpis.quicklyValidatedJobs)}
            note={`${formatPercent(data.corrections.kpis.quickValidationRate)} validés après revue`}
          />
          <KeyFigure
            label="Sans retouche"
            value={formatNumber(data.corrections.kpis.untouchedSuccessfulJobs)}
          />
          <KeyFigure
            label="Événements de correction"
            value={formatNumber(data.corrections.kpis.totalEvents)}
          />
        </KeyFigureGrid>
      </RegisterCard>

      {/* The same measures by level, week or analysis: read when a figure above calls for it. */}
      <Disclosure label="Détail des analyses">
        <div className="space-y-6">
          {/* Two short lists side by side; the wide tables below take the whole measure. */}
          <Pair>
            <RegisterCard flush title="Corrections enregistrées">
              <CorrectionEventsTable events={data.corrections.eventCounts} />
            </RegisterCard>
            <RegisterCard flush title="Codes d’erreur fréquents">
              <ErrorsTable errors={data.topErrors} />
            </RegisterCard>
          </Pair>

          <RegisterCard flush title="Corrections par niveau">
            <CorrectionByLevelTable rows={data.corrections.byLevel} />
          </RegisterCard>

          <RegisterCard flush title="Forçages par règle"
            actions={<InfoPopover label="Aide : forçages par règle" title="Forçages par règle">{TAKEOFF_RULE_FORCING_GUIDE}</InfoPopover>}>
            <RuleForcingTable data={data.ruleForcing} />
          </RegisterCard>

          <RegisterCard flush title="Suivi par semaine">
            <PilotWeeklyTable rows={data.pilot.weeklySnapshots} />
          </RegisterCard>

          <Pair>
            <RegisterCard title="Tendance des analyses">
              <JobTrendChart trend={data.trend} />
            </RegisterCard>
            <RegisterCard title="Jetons consommés">
              <TokenBreakdownBar data={data.tokenBreakdown} />
            </RegisterCard>
          </Pair>

          <RegisterCard flush title="Coût par niveau">
            <CostByLevelTable data={data.costByLevel} />
          </RegisterCard>

          <RegisterCard title="Fiabilité technique">
            <ReliabilityFigures data={data.reliability} />
          </RegisterCard>

          <RegisterCard flush title="Analyses récentes">
            <RecentJobsTable jobs={data.recentJobs} />
          </RegisterCard>
        </div>
      </Disclosure>
    </MetricsPage>
  );
}
