"use client";

import { canRetainDpgfQuantity } from "@/lib/takeoff/dpgf-review-guards";
import { dpgfRowRetainedQuantity } from "@/lib/takeoff/dpgf-quantity-policy";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  TakeoffDpgfComparisonProof,
  TakeoffDpgfComparisonRow,
  TakeoffDpgfReviewDecision,
  TakeoffRiskAlert,
} from "@/lib/takeoff/types";

import {
  DECISION_LABELS,
  DECISION_VARIANT,
  PROOF_KIND_LABELS,
  PROOF_TYPE_BORDER,
  PROOF_TYPE_LABELS,
  RISK_SEVERITY_LABELS,
  RISK_SEVERITY_VARIANT,
  RISK_STATUS_LABELS,
  RISK_STATUS_VARIANT,
  STATUS_BADGE_VARIANT,
  STATUS_LABELS,
  type ProofKind,
} from "@/components/takeoff/takeoff-dpgf-compare-view/constants";
import {
  formatConfidence,
  formatProofConfidence,
  getDecisionImpactText,
  retainedRoundingNote,
} from "@/components/takeoff/takeoff-dpgf-compare-view/utils";
import { FieldLabel } from "@/components/ui/field";
import { DpgfCompositionNote } from "@/components/takeoff/takeoff-dpgf-compare-view/DpgfCompositionNote";
import { Textarea } from "@/components/ui/textarea";

type RiskActionTarget = {
  alertId: string;
  status: "assumed" | "false_positive";
  causeLabel: string;
  scopeLabel: string;
};

function ProofList({
  label,
  proofs,
}: {
  label: string;
  proofs: TakeoffDpgfComparisonProof[];
}) {
  if (proofs.length === 0) {
    return (
      <div className="rounded-card border border-dashed border-border bg-surface-subtle p-4">
        <p className="text-sm font-medium text-foreground">{label}</p>
        <p className="mt-2 text-sm text-muted-foreground">Aucun élément.</p>
      </div>
    );
  }

  return (
    <section className="space-y-4">
      <p className="text-xs uppercase tracking-widest text-muted-foreground">{label}</p>
      {proofs.map((proof) => (
        <article
          key={proof.proof_id}
          className={`rounded-card border border-border border-l-4 ${PROOF_TYPE_BORDER[proof.type]} bg-surface p-4 shadow-sm`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold text-foreground">{proof.label}</p>
            <Badge variant="neutral" size="sm">
              {PROOF_TYPE_LABELS[proof.type]}
            </Badge>
            {proof.type === "plan_zone" && proof.source ? (
              <Badge variant="info" size="sm">
                {proof.source}
              </Badge>
            ) : null}
            {proof.type === "formula" ? (
              <Badge variant="warning" size="sm">
                Agrégation
              </Badge>
            ) : null}
          </div>
          {proof.type !== "plan_zone" ? (
            <p className="mt-2 text-xs text-muted-foreground">Source : {proof.source}</p>
          ) : null}
          <p className="mt-1 text-xs text-muted-foreground">
            {formatProofConfidence(proof.confidence_score)}
          </p>
          {proof.note ? (
            proof.type === "comment" ? (
              <blockquote className="mt-2 border-l-2 border-success-border pl-4 text-sm italic leading-normal text-foreground-secondary">
                {proof.note}
              </blockquote>
            ) : (
              <p className="mt-2 text-sm leading-normal text-foreground-secondary">{proof.note}</p>
            )
          ) : null}
        </article>
      ))}
    </section>
  );
}

function DecisionPill({
  disabled,
  active,
  decision,
  onClick,
}: {
  disabled: boolean;
  active: boolean;
  decision: TakeoffDpgfReviewDecision;
  onClick: (decision: TakeoffDpgfReviewDecision) => void;
}) {
  return (
    <Button
      type="button"
      size="sm"
      disabled={disabled}
      variant={active ? "primary" : DECISION_VARIANT[decision]}
      className={!active ? "justify-start" : undefined}
      onClick={() => onClick(decision)}
    >
      {DECISION_LABELS[decision]}
    </Button>
  );
}

/** TI-721: what changed under the decision being typed since the line was read, shown next to it. */
export type DecisionDraftNotice =
  | { kind: "refreshed"; description: string; applied: boolean }
  | { kind: "unlisted"; viewLabel: string };

type SelectedRowReviewAsideProps = {
  selectedRow: TakeoffDpgfComparisonRow | null;
  selectedLineRiskItems: TakeoffRiskAlert[];
  proofGroups: Record<ProofKind, TakeoffDpgfComparisonProof[]>;
  draftDecision: TakeoffDpgfReviewDecision | null;
  decisionReason: string;
  decisionSaving: boolean;
  draftNotice: DecisionDraftNotice | null;
  onTakeRefreshedDecision: () => void;
  onDecisionSelect: (decision: TakeoffDpgfReviewDecision) => void;
  onDecisionReasonChange: (value: string) => void;
  onDecisionSave: () => void;
  onOpenManualLinkModal: () => void;
  onOpenEvidencePanel: () => void;
  onOpenPriceSuggestionPanel: () => void;
  onRiskAction: (target: RiskActionTarget) => void;
};

export function SelectedRowReviewAside({
  selectedRow,
  selectedLineRiskItems,
  proofGroups,
  draftDecision,
  decisionReason,
  decisionSaving,
  draftNotice,
  onTakeRefreshedDecision,
  onDecisionSelect,
  onDecisionReasonChange,
  onDecisionSave,
  onOpenManualLinkModal,
  onOpenEvidencePanel,
  onOpenPriceSuggestionPanel,
  onRiskAction,
}: Readonly<SelectedRowReviewAsideProps>) {
  return (
    <aside className="xl:sticky xl:top-[calc(var(--shell-top-offset)+var(--space-6))] follow-header xl:self-start">
      {!selectedRow ? (
        <div className="rounded-card border border-border bg-surface p-6 shadow-sm">
          <p className="text-sm text-muted-foreground">
            Sélectionnez une ligne pour afficher les preuves, hypothèses et décisions.
          </p>
        </div>
      ) : (
        <div className="space-y-6 rounded-card border border-border bg-surface p-6 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs uppercase tracking-widest text-muted-foreground">
                Revue détaillée
              </p>
              <h3 className="mt-2 text-xl font-semibold text-foreground">
                {selectedRow.line_label}
              </h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Position {selectedRow.dpgf.position}
                {selectedRow.dpgf.source_file_name ? ` · ${selectedRow.dpgf.source_file_name}` : ""}
                {selectedRow.dpgf.source_page ? ` · ligne ${selectedRow.dpgf.source_page}` : ""}
              </p>
            </div>
            <Badge variant={STATUS_BADGE_VARIANT[selectedRow.review_status]}>
              {STATUS_LABELS[selectedRow.review_status]}
            </Badge>
          </div>

          {draftNotice?.kind === "unlisted" ? (
            <div
              role="status"
              aria-label="Ligne absente de la comparaison actualisée"
              className="rounded-card border border-warning-border bg-warning-subtle p-4 text-sm"
            >
              <p className="font-semibold text-foreground">Ligne absente de la comparaison actualisée</p>
              <p className="mt-1 text-foreground-secondary">
                Elle ne figure plus dans la vue « {draftNotice.viewLabel} » ; ses valeurs datent d’avant l’actualisation.
                Votre décision en cours est conservée : enregistrez-la ou choisissez une autre ligne.
              </p>
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-card border border-border bg-surface-subtle p-4 sm:col-span-2">
              <p className="text-sm font-semibold">Quantité proposée pour chiffrer</p>
              <p className="mt-1 text-lg font-semibold">
                {dpgfRowRetainedQuantity(selectedRow)?.toLocaleString("fr-FR", { maximumFractionDigits: 4 }) ?? "À confirmer"} {selectedRow.quantity_unit}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Valeur supérieure retenue. Référence DPGF et métré conservés séparément. Vérification au-delà de 1 % d’écarts cumulés sur cette ligne.
                {selectedRow.composition ? " La ligne somme les métrés qu’elle garde : l’écart se lit sur ce total." : ""}
                {retainedRoundingNote(selectedRow) ? ` ${retainedRoundingNote(selectedRow)}` : ""}
              </p>
              {selectedRow.composition ? <div className="mt-2"><DpgfCompositionNote row={selectedRow} /></div> : null}
            </div>
            <div className="rounded-card border border-border bg-surface-subtle p-4">
              <p className="text-xs uppercase tracking-widest text-muted-foreground">
                Matching
              </p>
              <p className="mt-2 text-lg font-semibold text-foreground">
                {Math.round(selectedRow.matching_score * 100)}%
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Mode: {selectedRow.matched_by ?? "aucun"}
              </p>
            </div>
            <div className="rounded-card border border-border bg-surface-subtle p-4">
              <p className="text-xs uppercase tracking-widest text-muted-foreground">
                Choix proposé
              </p>
              <p className="mt-2 text-sm font-semibold text-foreground">
                {selectedRow.suggested_decision
                  ? DECISION_LABELS[selectedRow.suggested_decision]
                  : "Aucune suggestion"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Confiance globale {formatConfidence(selectedRow.confidence_score)}
              </p>
            </div>
          </div>

          <div className="rounded-card border border-border bg-surface-subtle p-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-widest text-muted-foreground">
                  Radar ligne
                </p>
                <p className="mt-2 text-sm font-semibold text-foreground">
                  {selectedRow.risk
                    ? `${RISK_SEVERITY_LABELS[selectedRow.risk.severity]} · ${selectedRow.risk.score}/100`
                    : "Aucun signal spécifique sur cette ligne"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {selectedRow.risk?.causes.length
                    ? selectedRow.risk.causes.join(" · ")
                    : "Le radar complet reste visible dans la file À traiter."}
                </p>
              </div>
              {selectedRow.risk?.status ? (
                <Badge variant={RISK_STATUS_VARIANT[selectedRow.risk.status]}>
                  {RISK_STATUS_LABELS[selectedRow.risk.status]}
                </Badge>
              ) : null}
            </div>

            <div className="mt-4 space-y-4">
              {selectedLineRiskItems.length === 0 ? (
                <div className="rounded-card border border-dashed border-border bg-surface p-4 text-sm text-muted-foreground">
                  Aucun signal de risque persistant sur cette ligne.
                </div>
              ) : (
                selectedLineRiskItems.map((item) => (
                  <article
                    key={item.alert_id}
                    className="rounded-card border border-border bg-surface p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant={RISK_SEVERITY_VARIANT[item.severity]} size="sm">
                            {RISK_SEVERITY_LABELS[item.severity]}
                          </Badge>
                          <Badge variant={RISK_STATUS_VARIANT[item.status]} size="sm">
                            {RISK_STATUS_LABELS[item.status]}
                          </Badge>
                        </div>
                        <p className="mt-2 text-sm font-semibold text-foreground">
                          {item.cause_label}
                        </p>
                      </div>
                      <p className="text-sm font-semibold text-foreground">
                        {item.risk_score}/100
                      </p>
                    </div>

                    {item.reason_labels.length > 0 ? (
                      <div className="mt-4 flex flex-wrap gap-2">
                        {item.reason_labels.map((reason) => (
                          <Badge key={reason} variant="neutral" size="sm" className="h-auto max-w-full whitespace-normal py-1 text-left">
                            {reason}
                          </Badge>
                        ))}
                      </div>
                    ) : null}

                    {item.provenance.length > 0 ? (
                      <div className="mt-4 space-y-2">
                        {item.provenance.map((entry) => (
                          <div
                            key={[
                              item.alert_id,
                              entry.kind,
                              entry.label,
                              entry.source,
                              entry.note ?? "",
                            ].join("-")}
                            className="rounded-card border border-border bg-surface-subtle px-4 py-2"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant="neutral" size="sm">
                                {PROOF_KIND_LABELS[entry.kind]}
                              </Badge>
                              <p className="text-xs font-semibold text-foreground">
                                {entry.label}
                              </p>
                            </div>
                            <p className="mt-1 text-xs text-muted-foreground">
                              {entry.source}
                              {entry.confidence_score !== null
                                ? ` · ${formatProofConfidence(entry.confidence_score)}`
                                : ""}
                            </p>
                            {entry.note ? (
                              <p className="mt-1 text-xs leading-reading text-muted-foreground">
                                {entry.note}
                              </p>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : null}

                    {item.review_note ? (
                      <p className="mt-4 text-xs leading-reading text-muted-foreground">
                        Note humaine : {item.review_note}
                      </p>
                    ) : null}

                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          onRiskAction({
                            alertId: item.alert_id,
                            status: "assumed",
                            causeLabel: item.cause_label,
                            scopeLabel: item.scope_label,
                          })
                        }
                      >
                        Assumer
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          onRiskAction({
                            alertId: item.alert_id,
                            status: "false_positive",
                            causeLabel: item.cause_label,
                            scopeLabel: item.scope_label,
                          })
                        }
                      >
                        Faux positif
                      </Button>
                    </div>
                  </article>
                ))
              )}
            </div>
          </div>

          <div className="rounded-card border border-border bg-surface-subtle p-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-widest text-muted-foreground">
                  Décision humaine appliquée
                </p>
                <p className="mt-2 text-sm font-semibold text-foreground">
                  {selectedRow.applied_decision
                    ? DECISION_LABELS[selectedRow.applied_decision.decision]
                    : "Aucune décision appliquée"}
                </p>
              </div>
              {selectedRow.applied_decision ? (
                <Badge
                  variant={selectedRow.applied_decision.source === "carried_over" ? "warning" : "info"}
                >
                  {selectedRow.applied_decision.source === "carried_over"
                    ? `Reprise v${selectedRow.applied_decision.carried_over_from_version_number ?? "?"}`
                    : "Version courante"}
                </Badge>
              ) : null}
            </div>
            {selectedRow.applied_decision?.reason ? (
              <p className="mt-4 text-sm leading-normal text-foreground-secondary">
                {selectedRow.applied_decision.reason}
              </p>
            ) : null}
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between gap-4 rounded-card border border-border bg-surface-subtle px-4 py-4">
              <div>
                <p className="text-sm font-semibold text-foreground">
                  Traçabilité persistée
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Provenance détaillée, historique et remplacements de preuves.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={onOpenPriceSuggestionPanel}
                  data-testid="takeoff-dpgf-open-price-suggestion-button"
                >
                  Suggestion de prix
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={onOpenEvidencePanel}
                  data-testid="takeoff-dpgf-open-evidence-panel-button"
                >
                  Historique et provenance
                </Button>
              </div>
            </div>
            <ProofList label={PROOF_KIND_LABELS.fact} proofs={proofGroups.fact} />
            <ProofList label={PROOF_KIND_LABELS.hypothesis} proofs={proofGroups.hypothesis} />
            <ProofList label={PROOF_KIND_LABELS.inference} proofs={proofGroups.inference} />
          </div>

          <div className="rounded-card border border-border bg-surface p-4 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-widest text-muted-foreground">
                  Arbitrage humain
                </p>
                <p className="mt-2 text-sm text-muted-foreground">
                  Contrôle recommandé avant application ; cet avertissement de quantité ne bloque pas la poursuite.
                </p>
              </div>
              <Button type="button" size="sm" variant="secondary" onClick={onOpenManualLinkModal}>
                Recomposer les liens
              </Button>
            </div>

            {draftNotice?.kind === "refreshed" ? (
              <div
                role="status"
                aria-label="Ligne actualisée pendant votre saisie"
                className="mt-4 rounded-card border border-warning-border bg-warning-subtle px-4 py-4 text-sm"
              >
                <p className="font-semibold text-foreground">Ligne actualisée pendant votre saisie</p>
                <p className="mt-1 text-foreground-secondary">{draftNotice.description}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {draftNotice.applied
                    ? "Votre saisie est conservée : l’enregistrer remplace cette décision."
                    : "Votre saisie est conservée : l’enregistrer l’applique à la place du choix proposé."}
                </p>
                <Button type="button" size="sm" variant="secondary" className="mt-2" onClick={onTakeRefreshedDecision}>
                  {draftNotice.applied ? "Utiliser la décision appliquée" : "Utiliser le choix proposé"}
                </Button>
              </div>
            ) : null}

            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              {(Object.keys(DECISION_LABELS) as TakeoffDpgfReviewDecision[]).map((decision) => (
                <DecisionPill
                  key={decision}
                  disabled={!canRetainDpgfQuantity(decision, selectedRow.dpgf_quantity, selectedRow.takeoff_quantity === null ? null
                    : selectedRow.composition?.total_quantity ?? selectedRow.takeoff_quantity)}
                  active={draftDecision === decision}
                  decision={decision}
                  onClick={onDecisionSelect}
                />
              ))}
            </div>

            {draftDecision ? (
              <p className="mt-2 rounded-card bg-surface-subtle px-4 py-2 text-xs text-muted-foreground">
                {getDecisionImpactText(draftDecision, selectedRow)}
              </p>
            ) : null}

            <div className="mt-4">
              <FieldLabel className="mb-2" htmlFor="dpgf-review-reason">
                Justification humaine
              </FieldLabel>
              <Textarea
                id="dpgf-review-reason"
                name="dpgf_review_reason"
                autoComplete="off"
                className="min-h-[120px] py-4"
                value={decisionReason}
                placeholder="Distinguer les faits observés, les hypothèses retenues et les corrections manuelles à faire…"
                onChange={(event) => onDecisionReasonChange(event.target.value)}
                maxLength={2000}
              />
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
              <p className="text-xs text-muted-foreground">
                Provenance visible, confiance explicite, aucune application silencieuse.
              </p>
              <Button type="button" size="sm" loading={decisionSaving} onClick={onDecisionSave}>
                Enregistrer la décision
              </Button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
