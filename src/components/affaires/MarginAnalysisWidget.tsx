"use client";

import type { CSSProperties } from "react";
import Link from "next/link";

import { Alert } from "@/components/ui/alert";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { NotFilled } from "@/components/ui/not-filled";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import type { AffaireHubMarginAnalysisResult, AffaireHubMarginCardData } from "@/lib/affaires/server";
import { formatDecimal, formatPercent } from "@/lib/format/fr";
import { formatEUR } from "@/lib/money";

import { missingPricesLabel } from "./missing-prices";

const MARGIN_THRESHOLDS = { good: 25, fair: 15 } as const;

function getMarginTier(percent: number): "good" | "fair" | "poor" {
  if (percent >= MARGIN_THRESHOLDS.good) return "good";
  if (percent >= MARGIN_THRESHOLDS.fair) return "fair";
  return "poor";
}

/** The threshold a margin misses, told by its figure's colour. */
const TIER_TONE = { good: "default", fair: "warning", poor: "danger" } as const;
const TIER_TEXT = { good: undefined, fair: "text-warning", poor: "text-danger" } as const;

function MarginGlobalSummary({
  global,
  missingPrices,
}: {
  global: NonNullable<AffaireHubMarginAnalysisResult>["global"];
  missingPrices: number;
}) {
  const unknown = missingPrices > 0;
  return (
    <div className="space-y-4">
      <KeyFigureGrid label="Marge globale">
        <KeyFigure label="Marge globale" tone={TIER_TONE[getMarginTier(global.marginPercent)]}
          value={unknown ? null : formatPercent(global.marginPercent)} note={unknown ? missingPricesLabel(missingPrices) : undefined} />
        <KeyFigure label="Montant de marge" value={unknown ? null : formatEUR(global.marginEurCents)} />
        {/* « ×1,000 » beside missing prices would read as no margin at all. */}
        {unknown ? null : <KeyFigure label="Coeff. de marge" value={`×${formatDecimal(global.marginMultiplier, 3)}`} />}
      </KeyFigureGrid>

      {/*
        EST-E26 (T6, étape 11) : coefficient global et remise affichés à part.
        Ils étaient jusqu'ici pliés dans le multiplicateur de marge, ce qui les
        faisait lire comme de la marge. La « Vente HT » ci-dessous les inclut
        (elle est nette, donc égale au total du devis).
      */}
      {global.globalCoefficient !== 1 || global.discountCents > 0 ? (
        <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-border-subtle pt-4 text-xs text-muted-foreground">
          {global.globalCoefficient !== 1 ? (
            <span>
              Coefficient global{" "}
              <span className="font-medium text-foreground-secondary tabular-nums">
                ×{formatDecimal(global.globalCoefficient, 3)}
              </span>
            </span>
          ) : null}
          {global.discountCents > 0 ? (
            <span>
              Remise{" "}
              <span className="font-medium text-foreground-secondary tabular-nums">
                -{formatEUR(global.discountCents)}
              </span>
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function MarginSectionTable({
  sections,
  currentVersionId,
  missingPrices,
}: {
  sections: NonNullable<AffaireHubMarginAnalysisResult>["sections"];
  currentVersionId: string;
  missingPrices: number;
}) {
  if (sections.length === 0) {
    return <p className="text-sm text-muted-foreground">Aucune section disponible.</p>;
  }
  const cost = (value: string) => missingPrices > 0 ? <NotFilled label="Prix d’achat manquants" /> : value;

  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">Ventilation par lot</h3>
      <RegisterTableScroll label="Ventilation par lot" className="register-table-frame -mx-6">
        <table className="register-table" data-register="atelier" aria-label="Ventilation par lot"
          style={{ "--register-table-edge": "var(--space-6)" } as CSSProperties}>
          <thead>
            <tr>
              <th scope="col">Lot / Section</th>
              <th scope="col" data-figure data-fold-below="48">Coût</th>
              <th scope="col" data-figure>Vente HT</th>
              <th scope="col" data-figure data-fold-below="36">Marge €</th>
              <th scope="col" data-figure>Marge %</th>
            </tr>
          </thead>
          <tbody>
            {sections.map((section) => (
              <tr key={section.sectionId}>
                <th scope="row">
                  <Link href={`/dashboard/estimates/${currentVersionId}/edit#section-${section.sectionId}`} className="hover:text-primary hover:underline">
                    {section.sectionTitle}
                  </Link>
                </th>
                <td data-figure data-fold-below="48">{cost(formatEUR(section.costCents))}</td>
                <td data-figure>{formatEUR(section.saleCents)}</td>
                <td data-figure data-fold-below="36">{cost(formatEUR(section.marginEurCents))}</td>
                <td data-figure className={missingPrices > 0 ? undefined : TIER_TEXT[getMarginTier(section.marginPercent)]}>
                  {cost(formatPercent(section.marginPercent))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </RegisterTableScroll>
    </div>
  );
}

function MarginVersionChart({
  points,
}: {
  points: NonNullable<AffaireHubMarginAnalysisResult>["versionEvolution"];
}) {
  const W = 480;
  const H = 160;
  const PAD_X = 40;
  const PAD_TOP = 24;
  const PAD_BOTTOM = 28;

  const margins = points.map((p) => p.marginPercent);
  const minMargin = Math.min(...margins, 0);
  const maxMargin = Math.max(...margins, 30);
  const rangeMargin = maxMargin - minMargin || 1;

  const chartW = W - PAD_X * 2;
  const chartH = H - PAD_TOP - PAD_BOTTOM;

  function toX(index: number) {
    return PAD_X + (points.length <= 1 ? chartW / 2 : (index / (points.length - 1)) * chartW);
  }

  function toY(percent: number) {
    return PAD_TOP + chartH - ((percent - minMargin) / rangeMargin) * chartH;
  }

  const polylinePoints = points
    .map((p, i) => `${toX(i)},${toY(p.marginPercent)}`)
    .join(" ");

  const TIER_COLORS = {
    good: "var(--success)",
    fair: "var(--warning)",
    poor: "var(--danger)",
  } as const;

  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">Évolution de la marge</h3>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label="Évolution de la marge par version"
      >
        {[MARGIN_THRESHOLDS.fair, MARGIN_THRESHOLDS.good].map((threshold) => {
          const y = toY(threshold);
          if (y < PAD_TOP || y > H - PAD_BOTTOM) return null;
          return (
            <line
              key={threshold}
              x1={PAD_X}
              y1={y}
              x2={W - PAD_X}
              y2={y}
              stroke="var(--slate-300)"
              strokeWidth="1"
              strokeDasharray="4 3"
            />
          );
        })}

        <polyline
          points={polylinePoints}
          fill="none"
          stroke="var(--brand-blue)"
          strokeWidth="2"
          strokeLinejoin="round"
        />

        {points.map((p, i) => {
          const x = toX(i);
          const y = toY(p.marginPercent);
          const tier = getMarginTier(p.marginPercent);

          return (
            <g key={p.versionId}>
              <circle cx={x} cy={y} r="4" fill={TIER_COLORS[tier]} />
              <text
                x={x}
                y={y - 8}
                textAnchor="middle"
                fontSize="10"
                fill="var(--slate-600)"
              >
                {formatPercent(p.marginPercent)}
              </text>
              <text
                x={x}
                y={H - 6}
                textAnchor="middle"
                fontSize="10"
                fill="var(--slate-500)"
              >
                V{p.versionNumber}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function MarginAnalysisWidget({
  data,
  errorMessage,
  missingPrices = 0,
}: {
  data: AffaireHubMarginCardData;
  errorMessage?: string;
  /** Purchase prices the current version lacks: its costs and margins are then not shown, their count is. */
  missingPrices?: number;
}) {
  // Don't render an empty card — it wastes vertical space
  if (!data && !errorMessage) return null;
  // Sous-lot 2.10a (revue Codex de la PR #57) : sans analyse calculable (v3 vierge), l'avis v3 reste seul.
  const analysis = data && "global" in data ? data : null;
  // A point of the current version would draw a margin its missing prices make wrong.
  const evolution = (analysis?.versionEvolution ?? []).filter((point) => missingPrices === 0 || point.versionId !== analysis?.currentVersionId);
  const unavailableV3 = data?.versionEvolutionUnavailableV3 ?? [];

  return (
    <RegisterCard title="Analyse de marge">
      {errorMessage ? (
        <Alert variant="warning">{errorMessage}</Alert>
      ) : !data ? null : (
        <div className="space-y-6">
          {analysis && (
            <>
              <MarginGlobalSummary global={analysis.global} missingPrices={missingPrices} />
              <MarginSectionTable sections={analysis.sections} currentVersionId={analysis.currentVersionId} missingPrices={missingPrices} />
              {evolution.length > 1 && <MarginVersionChart points={evolution} />}
            </>
          )}
          {/* Sous-lot 2.10a (A16, D-d), revu au lot 3.2 : une v3 sans déboursé calculable est nommée, jamais retirée sans le dire. */}
          {unavailableV3.length > 0 && (
            <p className="text-xs text-muted-foreground" data-testid="margin-evolution-v3-notice">
              Marge indisponible pour{" "}
              {unavailableV3.map((versionNumber) => `V${versionNumber}`).join(", ")} : aucun déboursé calculable.
            </p>
          )}
        </div>
      )}
    </RegisterCard>
  );
}
