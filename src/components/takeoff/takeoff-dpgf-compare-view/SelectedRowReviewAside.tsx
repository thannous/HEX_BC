"use client";

import { canRetainDpgfQuantity } from "@/lib/takeoff/dpgf-review-guards";
import { dpgfRowRetainedQuantity } from "@/lib/takeoff/dpgf-quantity-policy";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DefinitionList } from "@/components/ui/definition-list";
import { KeyFigure } from "@/components/ui/key-figure";
import { OneLine } from "@/components/ui/one-line";
import { StateSign } from "@/components/ui/state-sign";
import type {
  TakeoffDpgfComparisonProof,
  TakeoffDpgfComparisonRow,
  TakeoffDpgfReviewDecision,
  TakeoffRiskAlert,
} from "@/lib/takeoff/types";

import {
  DECISION_LABELS,
  PROOF_KIND_LABELS,
  PROOF_TYPE_LABELS,
  RISK_SEVERITY_LABELS,
  RISK_SEVERITY_VARIANT,
  RISK_STATUS_LABELS,
  RISK_STATUS_VARIANT,
  STATUS_LABELS,
  STATUS_SIGN,
  type ProofKind,
} from "@/components/takeoff/takeoff-dpgf-compare-view/constants";
import {
  formatConfidence,
  formatNumber,
  formatSignedPercent,
  formatProofConfidence,
  getDecisionImpactText,
  measuredQuantityLabel,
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

/** A section of the review: a 13/600 sub-title under the line's own h3. */
function SubTitle({ children }: Readonly<{ children: string }>) {
  return <h4 className="review-subtitle">{children}</h4>;
}

function ProofList({ label, proofs }: Readonly<{ label: string; proofs: TakeoffDpgfComparisonProof[] }>) {
  return (
    <div className="grid gap-2">
      <p className="typo-meta">{label}</p>
      {proofs.length === 0 ? (
        <p className="review-note">Aucun élément.</p>
      ) : (
        <ul className="dpgf-entries">
          {proofs.map((proof) => (
            <li key={proof.proof_id} className="grid gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-medium text-foreground">{proof.label}</p>
                <Badge variant="neutral" size="sm">{PROOF_TYPE_LABELS[proof.type]}</Badge>
                {proof.type === "plan_zone" && proof.source ? <Badge variant="info" size="sm">{proof.source}</Badge> : null}
                {proof.type === "formula" ? <Badge variant="warning" size="sm">Agrégation</Badge> : null}
              </div>
              <p className="review-note">
                {proof.type !== "plan_zone" ? `Source : ${proof.source} · ` : ""}
                {formatProofConfidence(proof.confidence_score)}
              </p>
              {proof.note ? (
                proof.type === "comment" ? (
                  <blockquote className="border-l-2 border-border-strong pl-4 text-sm italic leading-normal text-foreground-secondary">
                    {proof.note}
                  </blockquote>
                ) : (
                  <p className="text-sm leading-normal text-foreground-secondary">{proof.note}</p>
                )
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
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

/**
 * The selected DPGF line's review, beside the lines: one card, its sections on hairlines, the retained quantity as its
 * key figure. The only heading of level 3 is the line's label; every action is quiet, the page keeps its one ink button.
 */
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
  if (!selectedRow) {
    return (
      <aside className="dpgf-band-review">
        <div className="dpgf-review-card">
          <p className="review-note">Sélectionnez une ligne pour afficher les preuves, hypothèses et décisions.</p>
        </div>
      </aside>
    );
  }

  const retained = dpgfRowRetainedQuantity(selectedRow);
  const roundingNote = retainedRoundingNote(selectedRow);
  const linkedItems = selectedRow.linked_takeoff_items;

  return (
    <aside className="dpgf-band-review">
      <div className="dpgf-review-card">
        <div>
          <p className="typo-meta">Revue détaillée</p>
          <h3>{selectedRow.line_label}</h3>
          <OneLine as="p" className="mt-1 text-xs text-muted-foreground">
            {`Position ${selectedRow.dpgf.position}${selectedRow.dpgf.source_file_name ? ` · ${selectedRow.dpgf.source_file_name}` : ""}${
              selectedRow.dpgf.source_page ? ` · ligne ${selectedRow.dpgf.source_page}` : ""}`}
          </OneLine>
          {selectedRow.dpgf.description ? <p className="mt-1 text-sm text-muted-foreground">{selectedRow.dpgf.description}</p> : null}
          <p className="review-state mt-2 text-sm">
            <StateSign kind={STATUS_SIGN[selectedRow.review_status]} />
            {STATUS_LABELS[selectedRow.review_status]}
          </p>
        </div>

        {draftNotice?.kind === "unlisted" ? (
          <div role="status" aria-label="Ligne absente de la comparaison actualisée" className="grid gap-1 text-sm">
            <p className="review-state font-semibold text-foreground">
              <StateSign kind="proposed" />
              Ligne absente de la comparaison actualisée
            </p>
            <p className="text-foreground-secondary">
              Elle ne figure plus dans la vue « {draftNotice.viewLabel} » ; ses valeurs datent d’avant l’actualisation.
              Votre décision en cours est conservée : enregistrez-la ou choisissez une autre ligne.
            </p>
          </div>
        ) : null}

        <div className="grid gap-4">
          <KeyFigure
            size="atelier"
            label="Quantité proposée pour chiffrer"
            value={retained?.toLocaleString("fr-FR", { maximumFractionDigits: 4 }) ?? "À confirmer"}
            unit={selectedRow.quantity_unit ?? undefined}
            note={
              <>
                Valeur supérieure retenue. Référence DPGF et métré conservés séparément. Vérification au-delà de 1 % d’écarts cumulés sur cette ligne.
                {selectedRow.composition ? " La ligne somme les métrés qu’elle garde : l’écart se lit sur ce total." : ""}
                {roundingNote ? ` ${roundingNote}` : ""}
              </>
            }
          />
          <DefinitionList
            items={[
              { term: "DPGF", value: selectedRow.dpgf_quantity === null ? "Non renseignée" : `${formatNumber(selectedRow.dpgf_quantity)} ${selectedRow.dpgf.unit ?? ""}`.trim() },
              { term: "Métré", value: measuredQuantityLabel(selectedRow) },
              {
                term: "Écart",
                value: selectedRow.delta_absolute === null ? "—" : `${formatNumber(selectedRow.delta_absolute)} · ${formatSignedPercent(selectedRow.delta_percent)}`,
              },
            ]}
          />
          {selectedRow.composition ? <DpgfCompositionNote row={selectedRow} /> : null}
        </div>

        <div>
          <SubTitle>Rapprochement</SubTitle>
          <DefinitionList
            items={[
              { term: "Matching", value: `${Math.round(selectedRow.matching_score * 100)} %` },
              // The journey reads the matching mode as written here (« Mode: manual »).
              { term: "Liens", value: `Mode: ${selectedRow.matched_by ?? "aucun"}`, mono: false },
              {
                term: "Choix proposé",
                value: selectedRow.suggested_decision ? DECISION_LABELS[selectedRow.suggested_decision] : "Aucune suggestion",
                mono: false,
              },
              { term: "Confiance globale", value: formatConfidence(selectedRow.confidence_score), mono: false },
            ]}
          />
          <p className="typo-meta mt-4">Items de métré reliés</p>
          {linkedItems.length === 0 ? (
            <p className="review-note mt-1">Aucun item de métré relié</p>
          ) : (
            <ul className="mt-1 grid gap-1 text-sm">
              {linkedItems.map((item) => (
                <li key={item.item_id} className="flex min-w-0 items-baseline justify-between gap-2">
                  <OneLine>{item.designation}</OneLine>
                  <span className="typo-data shrink-0 text-muted-foreground">{`${formatNumber(item.quantity)} ${item.unit ?? ""}`.trim()}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <SubTitle>Radar ligne</SubTitle>
            {selectedRow.risk?.status ? (
              <Badge variant={RISK_STATUS_VARIANT[selectedRow.risk.status]} size="sm">{RISK_STATUS_LABELS[selectedRow.risk.status]}</Badge>
            ) : null}
          </div>
          <p className="text-sm text-foreground">
            {selectedRow.risk
              ? `${RISK_SEVERITY_LABELS[selectedRow.risk.severity]} · ${selectedRow.risk.score}/100`
              : "Aucun signal spécifique sur cette ligne"}
          </p>
          <p className="review-note">
            {selectedRow.risk?.causes.length
              ? selectedRow.risk.causes.join(" · ")
              : "Le radar complet reste visible dans la file À traiter."}
          </p>
          {selectedLineRiskItems.length === 0 ? (
            <p className="review-note mt-2">Aucun signal de risque persistant sur cette ligne.</p>
          ) : (
            <div className="dpgf-entries mt-4">
              {selectedLineRiskItems.map((item) => (
                <article key={item.alert_id} className="grid gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={RISK_SEVERITY_VARIANT[item.severity]} size="sm">{RISK_SEVERITY_LABELS[item.severity]}</Badge>
                      <Badge variant={RISK_STATUS_VARIANT[item.status]} size="sm">{RISK_STATUS_LABELS[item.status]}</Badge>
                    </div>
                    <span className="typo-data">{item.risk_score}/100</span>
                  </div>
                  <p className="text-sm font-medium text-foreground">{item.cause_label}</p>
                  {item.reason_labels.length > 0 ? (
                    <ul className="grid gap-1 text-xs text-foreground-secondary">
                      {item.reason_labels.map((reason) => <li key={reason}>{reason}</li>)}
                    </ul>
                  ) : null}
                  {item.provenance.length > 0 ? (
                    <ul className="grid gap-2">
                      {item.provenance.map((entry) => (
                        <li
                          key={[item.alert_id, entry.kind, entry.label, entry.source, entry.note ?? ""].join("-")}
                          className="border-l-2 border-border pl-2 text-xs"
                        >
                          <span className="flex flex-wrap items-center gap-2">
                            <Badge variant="neutral" size="sm">{PROOF_KIND_LABELS[entry.kind]}</Badge>
                            <span className="font-medium text-foreground">{entry.label}</span>
                          </span>
                          <span className="mt-1 block text-muted-foreground">
                            {entry.source}
                            {entry.confidence_score !== null ? ` · ${formatProofConfidence(entry.confidence_score)}` : ""}
                          </span>
                          {entry.note ? <span className="mt-1 block leading-reading text-muted-foreground">{entry.note}</span> : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {item.review_note ? (
                    <p className="text-xs leading-reading text-muted-foreground">Note humaine : {item.review_note}</p>
                  ) : null}
                  <div className="review-actions">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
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

        <div>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <SubTitle>Décision humaine appliquée</SubTitle>
            {selectedRow.applied_decision ? (
              <Badge variant={selectedRow.applied_decision.source === "carried_over" ? "warning" : "neutral"} size="sm">
                {selectedRow.applied_decision.source === "carried_over"
                  ? `Reprise v${selectedRow.applied_decision.carried_over_from_version_number ?? "?"}`
                  : "Version courante"}
              </Badge>
            ) : null}
          </div>
          <p className="text-sm text-foreground">
            {selectedRow.applied_decision ? DECISION_LABELS[selectedRow.applied_decision.decision] : "Aucune décision appliquée"}
          </p>
          {selectedRow.applied_decision?.reason ? (
            <p className="mt-2 text-sm leading-normal text-foreground-secondary">{selectedRow.applied_decision.reason}</p>
          ) : null}
        </div>

        <div className="grid gap-4">
          <div>
            <h4 className="review-subtitle">Traçabilité persistée</h4>
            <p className="review-note">Provenance détaillée, historique et remplacements de preuves.</p>
            <div className="review-actions mt-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onOpenPriceSuggestionPanel}
                data-testid="takeoff-dpgf-open-price-suggestion-button"
              >
                Suggestion de prix
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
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

        <div className="grid gap-4">
          <div>
            <SubTitle>Arbitrage humain</SubTitle>
            <p className="review-note">
              Contrôle recommandé avant application ; cet avertissement de quantité ne bloque pas la poursuite.
            </p>
            <Button type="button" size="sm" variant="outline" className="mt-2"
              disabled={draftNotice?.kind === "unlisted"} onClick={onOpenManualLinkModal}>
              Recomposer les liens
            </Button>
          </div>

          {draftNotice?.kind === "refreshed" ? (
            <div role="status" aria-label="Ligne actualisée pendant votre saisie" className="grid gap-1 text-sm">
              <p className="review-state font-semibold text-foreground">
                <StateSign kind="proposed" />
                Ligne actualisée pendant votre saisie
              </p>
              <p className="text-foreground-secondary">{draftNotice.description}</p>
              <p className="review-note">
                {draftNotice.applied
                  ? "Votre saisie est conservée : l’enregistrer remplace cette décision."
                  : "Votre saisie est conservée : l’enregistrer l’applique à la place du choix proposé."}
              </p>
              <Button type="button" size="sm" variant="outline" className="justify-self-start" onClick={onTakeRefreshedDecision}>
                {draftNotice.applied ? "Utiliser la décision appliquée" : "Utiliser le choix proposé"}
              </Button>
            </div>
          ) : null}

          <div className="dpgf-decisions">
            {(Object.keys(DECISION_LABELS) as TakeoffDpgfReviewDecision[]).map((decision) => (
              <Button
                key={decision}
                type="button"
                size="sm"
                variant="outline"
                aria-pressed={draftDecision === decision}
                disabled={!canRetainDpgfQuantity(decision, selectedRow.dpgf_quantity, selectedRow.takeoff_quantity === null ? null
                  : selectedRow.composition?.total_quantity ?? selectedRow.takeoff_quantity)}
                onClick={() => onDecisionSelect(decision)}
              >
                {DECISION_LABELS[decision]}
              </Button>
            ))}
          </div>

          {draftDecision ? <p className="review-note">{getDecisionImpactText(draftDecision, selectedRow)}</p> : null}

          <div>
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

          <div className="grid gap-2">
            <Button type="button" size="lg" variant="outline" className="justify-self-start" loading={decisionSaving} onClick={onDecisionSave}>
              Enregistrer la décision
            </Button>
            <p className="review-note">Provenance visible, confiance explicite, aucune application silencieuse.</p>
          </div>
        </div>
      </div>
    </aside>
  );
}
