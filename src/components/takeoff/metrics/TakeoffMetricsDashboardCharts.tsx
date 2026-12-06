"use client";

import type {
  TakeoffMetricsTokenBreakdown,
  TakeoffMetricsTrendPoint,
} from "@/lib/takeoff/types";

import { DefinitionList } from "@/components/ui/definition-list";
import { RegisterCardNote } from "@/components/ui/register-card";
import { StackedBar, StackedBarSwatch } from "@/components/ui/stacked-bar";

import { formatNumber } from "./takeoff-metrics-formatters";

type TrendLinePoint = {
  x: number;
  yCreated: number;
  yFailed: number;
  label: string;
};

function buildTrendPoints(
  trend: TakeoffMetricsTrendPoint[],
  chartWidth: number,
  chartHeight: number
): { points: TrendLinePoint[]; maxValue: number } {
  const maxValue = Math.max(
    ...trend.flatMap((item) => [item.createdCount, item.failedCount]),
    1
  );

  if (trend.length === 0) {
    return { points: [], maxValue };
  }

  const paddingLeft = 36;
  const paddingRight = 24;
  const usableWidth = Math.max(chartWidth - paddingLeft - paddingRight, 1);
  const stepX = trend.length > 1 ? usableWidth / (trend.length - 1) : 0;

  const toY = (value: number) => {
    const normalized = value / maxValue;
    return 16 + (chartHeight - 24) * (1 - normalized);
  };

  const points = trend.map((item, index) => ({
    x: paddingLeft + stepX * index,
    yCreated: toY(item.createdCount),
    yFailed: toY(item.failedCount),
    label: item.label,
  }));

  return { points, maxValue };
}

function toPolyline(points: { x: number; y: number }[]) {
  return points.map((point) => `${point.x},${point.y}`).join(" ");
}

/** Created extractions in ink, failed ones in the colour of their state. */
export function JobTrendChart({ trend }: { trend: TakeoffMetricsTrendPoint[] }) {
  if (trend.length === 0) {
    return <RegisterCardNote flush={false}>Aucune donnée de tendance disponible.</RegisterCardNote>;
  }

  const chartWidth = 720;
  const chartHeight = 220;
  const { points, maxValue } = buildTrendPoints(trend, chartWidth, chartHeight);
  const createdPoints = toPolyline(
    points.map((point) => ({ x: point.x, y: point.yCreated }))
  );
  const failedPoints = toPolyline(
    points.map((point) => ({ x: point.x, y: point.yFailed }))
  );
  const horizontalGuides = 4;

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-4 text-sm text-muted-foreground">
        <span className="inline-flex items-center gap-2">
          <span aria-hidden="true" className="h-0.5 w-4 bg-brand-ink" />
          Créés
        </span>
        <span className="inline-flex items-center gap-2">
          <span aria-hidden="true" className="h-0.5 w-4 bg-danger" />
          Échoués
        </span>
      </div>
      <svg
        viewBox={`0 0 ${chartWidth} ${chartHeight + 24}`}
        className="w-full"
        role="img"
        aria-label="Tendance des extractions créées et échouées"
      >
        {Array.from({ length: horizontalGuides + 1 }, (_, index) => {
          const y = 16 + ((chartHeight - 24) / horizontalGuides) * index;
          return (
            <line
              key={`guide-${index}`}
              x1={24}
              y1={y}
              x2={chartWidth - 16}
              y2={y}
              className="stroke-border-subtle"
              strokeWidth="1"
            />
          );
        })}

        <polyline
          points={createdPoints}
          fill="none"
          stroke="var(--brand-ink)"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <polyline
          points={failedPoints}
          fill="none"
          stroke="var(--danger)"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        {points.map((point, index) => (
          <g key={`${point.label}-${index}`}>
            <circle cx={point.x} cy={point.yCreated} r={3} fill="var(--brand-ink)" />
            <circle cx={point.x} cy={point.yFailed} r={3} fill="var(--danger)" />
            <text
              x={point.x}
              y={chartHeight + 12}
              textAnchor="middle"
              className="fill-muted-foreground font-mono"
              fontSize="11"
            >
              {point.label}
            </text>
          </g>
        ))}

        <text x={8} y={20} className="fill-muted-foreground font-mono" fontSize="11">
          {maxValue}
        </text>
      </svg>
    </div>
  );
}

/** The split of the period's tokens: a part of a whole, on the register's stacked rule, its values listed under it. */
export function TokenBreakdownBar({
  data,
}: {
  data: TakeoffMetricsTokenBreakdown;
}) {
  const total = data.inputTokens + data.reasoningTokens + data.outputTokens;
  if (total === 0) {
    return <RegisterCardNote flush={false}>Aucun token enregistré.</RegisterCardNote>;
  }

  const parts = [
    { label: "Input", value: data.inputTokens, tone: "ink" },
    { label: "Reasoning", value: data.reasoningTokens, tone: "strong" },
    { label: "Output", value: data.outputTokens, tone: "soft" },
  ] as const;

  return (
    <div className="space-y-4">
      <StackedBar
        label="Répartition des tokens"
        segments={parts.map((part) => ({
          value: part.value,
          tone: part.tone,
          label: part.label,
          valueText: formatNumber(part.value),
        }))}
      />
      <DefinitionList
        items={parts.map((part) => ({
          term: (
            <span className="inline-flex items-center gap-2">
              <StackedBarSwatch tone={part.tone} />
              {part.label}
            </span>
          ),
          value: formatNumber(part.value),
        }))}
      />
    </div>
  );
}
