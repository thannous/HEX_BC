"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DefinitionList, type DefinitionItem } from "@/components/ui/definition-list";
import { KeyFigure } from "@/components/ui/key-figure";
import type { TakeoffApiError } from "@/lib/takeoff/client";
import { isTakeoffApiError } from "@/lib/takeoff/client";
import type { TakeoffDpgfComparisonSummary, TakeoffRiskAlert, TakeoffRiskRadarResponse } from "@/lib/takeoff/types";

import { RISK_SEVERITY_LABELS, RISK_SEVERITY_VARIANT } from "@/components/takeoff/takeoff-dpgf-compare-view/constants";

type RiskActionTarget = {
  alertId: string;
  status: "assumed" | "false_positive";
  causeLabel: string;
  scopeLabel: string;
};

type RiskRadarSummaryProps = {
  summary: TakeoffDpgfComparisonSummary;
  riskRadar: TakeoffRiskRadarResponse | undefined;
  riskRadarError: TakeoffApiError | Error | undefined;
  riskRadarLoading: boolean;
  openRiskItems: TakeoffRiskAlert[];
  onOpenLine: (lineId: string) => void;
  onRiskAction: (target: RiskActionTarget) => void;
};

/** A count that asks for attention reads in its tone only when there is something to look at. */
const attention = (value: number, tone: "warning" | "danger"): DefinitionItem["tone"] => (value > 0 ? tone : "default");

/**
 * The comparison's figures and the version's risk radar as facts in one card: the share of reliable lines as its key
 * figure, the other counts and the radar's beside it, then the risks to process, each with its quiet actions.
 */
export function RiskRadarSummary({
  summary,
  riskRadar,
  riskRadarError,
  riskRadarLoading,
  openRiskItems,
  onOpenLine,
  onRiskAction,
}: Readonly<RiskRadarSummaryProps>) {
  return (
    <section className="review-card dpgf-band-summary" aria-labelledby="dpgf-summary-title">
      <header className="review-card-heading">
        <h3 id="dpgf-summary-title">Rapprochement et risques</h3>
        {riskRadar?.project ? (
          <Badge variant={RISK_SEVERITY_VARIANT[riskRadar.project.severity]}>
            {RISK_SEVERITY_LABELS[riskRadar.project.severity]} · {riskRadar.project.score}/100
          </Badge>
        ) : null}
      </header>

      <div className="dpgf-summary-columns">
        <div className="grid gap-4">
          <KeyFigure label="Lignes fiables" value={`${summary.reliable_matches} / ${summary.total_lines}`} unit="lignes DPGF" />
          <DefinitionList
            items={[
              { term: "À confirmer", value: summary.to_confirm, tone: attention(summary.to_confirm, "warning") },
              { term: "Écarts forts", value: summary.significant_gaps, tone: attention(summary.significant_gaps, "danger") },
              { term: "Revue manuelle", value: summary.forced_manual, tone: attention(summary.forced_manual, "warning") },
              { term: "Sans preuve", value: summary.lines_without_proof, tone: attention(summary.lines_without_proof, "warning") },
              { term: "Lignes sans poste DPGF", value: summary.unused_takeoff_items },
            ]}
          />
        </div>

        <div className="grid gap-2">
          <p className="typo-meta">Radar affaire</p>
          {riskRadarLoading ? (
            <p className="review-note">Chargement du radar de risque…</p>
          ) : riskRadarError ? (
            <p className="text-sm text-danger">
              {isTakeoffApiError(riskRadarError) ? riskRadarError.message : "Impossible de charger le radar de risque."}
            </p>
          ) : riskRadar ? (
            <>
              <DefinitionList
                items={[
                  // The card's own badge says the project's score when it has one.
                  ...(riskRadar.project ? [] : [{ term: "Score de l’affaire", value: `${riskRadar.summary.project_score}/100` }]),
                  { term: "À traiter", value: riskRadar.summary.to_process_count, tone: attention(riskRadar.summary.to_process_count, "warning") },
                  { term: "Assumés", value: riskRadar.summary.assumed_count },
                  { term: "Critiques", value: riskRadar.summary.critical_count, tone: attention(riskRadar.summary.critical_count, "danger") },
                  ...riskRadar.lots.slice(0, 4).map((lot): DefinitionItem => ({
                    term: lot.scope_label,
                    value: `${lot.score}/100`,
                    tone: lot.severity === "critical" ? "danger" : lot.severity === "warning" ? "warning" : "default",
                  })),
                ]}
              />
              {riskRadar.summary.top_causes.length > 0 ? (
                <p className="review-note">Causes dominantes : {riskRadar.summary.top_causes.join(" · ")}</p>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      <div className="grid gap-2 border-t border-border-subtle pt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h4 className="review-subtitle">Signaux prioritaires</h4>
          {openRiskItems.length > 0 ? <span className="review-card-fact">{openRiskItems.length} ouverts</span> : null}
        </div>
        {openRiskItems.length === 0 ? (
          <p className="review-note">Aucun signal ouvert à traiter.</p>
        ) : (
          <div className="dpgf-entries">
            {openRiskItems.slice(0, 6).map((item) => (
              <article key={item.alert_id} className="grid gap-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 text-sm font-medium break-words text-foreground">{item.scope_label}</p>
                  <Badge variant={RISK_SEVERITY_VARIANT[item.severity]} size="sm">{RISK_SEVERITY_LABELS[item.severity]}</Badge>
                </div>
                <p className="review-note">
                  {item.cause_label} · <span className="typo-data">{item.risk_score}/100</span>
                  {item.reason_labels[0] ? ` · ${item.reason_labels[0]}` : ""}
                </p>
                <div className="review-actions mt-1">
                  {item.line_id ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => onOpenLine(item.line_id as string)}>
                      Ouvrir la ligne
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => onRiskAction({
                      alertId: item.alert_id, status: "assumed", causeLabel: item.cause_label, scopeLabel: item.scope_label,
                    })}
                  >
                    Assumer
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => onRiskAction({
                      alertId: item.alert_id, status: "false_positive", causeLabel: item.cause_label, scopeLabel: item.scope_label,
                    })}
                  >
                    Faux positif
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
