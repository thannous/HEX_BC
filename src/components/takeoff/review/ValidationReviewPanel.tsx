"use client";

import { useMemo, useState } from "react";

import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@/components/ui/button";
import { DefinitionList } from "@/components/ui/definition-list";
import { KeyFigure } from "@/components/ui/key-figure";
import { StackedBar } from "@/components/ui/stacked-bar";
import { StateSign } from "@/components/ui/state-sign";
import {
  detectAnomalies,
} from "@/components/takeoff/TakeoffReviewTable";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";
import {
  TAKEOFF_COMPARISON_DEFERRED,
  TAKEOFF_NO_INCLUDED_LINE_MESSAGE,
  type TakeoffApplyBlocker,
  type TakeoffApplyReadiness,
} from "@/lib/takeoff/apply-readiness";
import { getTakeoffVerificationReadiness } from "@/lib/takeoff/guards";
import { lineConfidence } from "@/lib/takeoff/quantity-review-policy";
import { editReviewItem } from "@/lib/takeoff/review-item-edits";
import type { TakeoffDpgfComparisonSummary } from "@/lib/takeoff/types";
import { CircleCheckIcon } from "lucide-react";

import { PRIORITY_ISSUES, ValidationItemsTable } from "./ValidationItemsTable";
import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import { CONTROL_PENDING, interruptedControl, isControlPending } from "@/lib/takeoff/control-hold";
import "./takeoff-review-register.css";

type ValidationReviewPanelProps = {
  items: ReviewItem[];
  dpgfSummary?: TakeoffDpgfComparisonSummary | null;
  dpgfLoading?: boolean;
  dpgfError?: string | null;
  hasDirtyOrSaving?: boolean;
  hasSaveErrors?: boolean;
  requiresLocalizedProof?: boolean;
  readiness?: TakeoffApplyReadiness;
  onOpenEvidencePanel?: (itemId: string) => void;
  onVerifyItem?: (itemId: string) => void;
  onExcludeItem?: (itemId: string) => void;
  onIncludeItem?: (itemId: string) => void;
  onOpenDpgfExceptions?: () => void;
  onOpenDetailedReview?: () => void;
  onOpenApplyWizard?: () => void;
};

type ValidationFilter =
  | "priority"
  | "all"
  | "low_confidence"
  | "missing_evidence"
  | "anomalies"
  | "unverified"
  | "confidence_to_confirm"
  | "missing_source_context";

const FILTER_OPTIONS: Array<{ value: ValidationFilter; label: string }> = [
  { value: "priority", label: "À traiter d'abord" },
  { value: "all", label: "Tous les signaux" },
  { value: "low_confidence", label: "Confiance faible" },
  { value: "missing_evidence", label: "Sans preuve" },
  { value: "missing_source_context", label: "Source incomplète" },
  { value: "anomalies", label: "Anomalies" },
  { value: "unverified", label: "Non vérifiés" },
  { value: "confidence_to_confirm", label: "Confiance à confirmer" },
];

const ISSUE_PRIORITY: Record<string, number> = {
  missing_evidence: 0,
  missing_source_context: 1,
  low_confidence: 2,
  zero_quantity: 3,
  empty_designation: 4,
  unverified: 5,
  confidence_to_confirm: 6,
};

type FlaggedItem = {
  item: ReviewItem;
  issues: string[];
  priorityScore: number;
};

function hasMissingSourceContext(item: ReviewItem, requiresLocalizedProof: boolean) {
  if (requiresLocalizedProof) {
    return typeof item.source_page !== "number" || item.source_page < 1;
  }
  return !item.source_file_name && item.source_page === null;
}

function computePriorityScore(input: { issues: string[]; item: ReviewItem }) {
  const topIssueRank = input.issues.reduce((best, issue) => {
    const rank = ISSUE_PRIORITY[issue] ?? 99;
    return Math.min(best, rank);
  }, 99);
  const confidenceScore =
    input.item.confidence === null ? 0 : Math.round(input.item.confidence * 100);

  return topIssueRank * 1_000 + confidenceScore;
}

function flagItems(
  items: ReviewItem[],
  requiresLocalizedProof: boolean
): FlaggedItem[] {
  const result: FlaggedItem[] = [];

  for (const item of items) {
    if (item.is_excluded) continue;

    const issues: string[] = detectAnomalies(item).filter(
      (issue) => issue !== "low_confidence" || !item.is_verified
    );

    if (!item.is_verified) {
      issues.push("unverified");
    }

    if (hasMissingSourceContext(item, requiresLocalizedProof)) {
      issues.push("missing_source_context");
    }

    // D13, D18f: an unverified line with evidence whose confidence is not high, or missing, has a confidence to confirm;
    // no hypothesis (D12) exists yet. The level is the one every screen shows (TI-749): a retained doubt or a failed rule
    // takes a line out of high confidence whatever its score.
    if (
      item.evidence !== null &&
      !item.is_verified &&
      lineConfidence(item).level !== "high"
    ) {
      issues.push("confidence_to_confirm");
    }

    if (issues.length > 0) {
      result.push({
        item,
        issues: Array.from(new Set(issues)),
        priorityScore: computePriorityScore({ issues, item }),
      });
    }
  }

  return result;
}

function matchesFilter(flagged: FlaggedItem, filter: ValidationFilter): boolean {
  if (filter === "all") return true;
  if (filter === "priority") {
    return flagged.issues.some((issue) => PRIORITY_ISSUES.has(issue));
  }
  if (filter === "low_confidence") return flagged.issues.includes("low_confidence");
  if (filter === "missing_evidence") return flagged.issues.includes("missing_evidence");
  if (filter === "missing_source_context") {
    return flagged.issues.includes("missing_source_context");
  }
  if (filter === "unverified") return flagged.issues.includes("unverified");
  if (filter === "anomalies") {
    return flagged.issues.some(
      (issue) => issue === "zero_quantity" || issue === "empty_designation"
    );
  }
  if (filter === "confidence_to_confirm") return flagged.issues.includes("confidence_to_confirm");
  return true;
}


/** The panel's own wording of the blockers its header names; the other blockers leave it to its review advice. */
const HEADER_BLOCKER_MESSAGES: Partial<Record<TakeoffApplyBlocker, string>> = {
  saving: "Sauvegarde en cours. Attendez la confirmation avant l'envoi au tableau de chiffrage.",
  save_errors: "Certaines décisions ne sont pas encore enregistrées. Reprenez les lignes en erreur avant de continuer.",
  dpgf_exceptions:
    "Des rapprochements DPGF restent à trancher. Ouvrez la revue détaillée pour finaliser les liens manuels.",
};

function buildStatusMessage(input: {
  blockers: readonly TakeoffApplyBlocker[];
  summary: {
    priorityCount: number;
    flaggedCount: number;
  };
  isApplyReady: boolean;
}) {
  const blocker = input.blockers.find((candidate) => HEADER_BLOCKER_MESSAGES[candidate] !== undefined);
  if (blocker) return HEADER_BLOCKER_MESSAGES[blocker];

  if (input.summary.priorityCount > 0) {
    return "Commencez par les exceptions critiques : preuves manquantes, source incomplète et faible confiance.";
  }

  if (input.summary.flaggedCount > 0) {
    if (input.isApplyReady) {
      return "Le métré peut être appliqué. Des contrôles humains restent recommandés mais ne bloquent pas cette étape.";
    }
    return "Les exceptions principales sont levées. Finalisez les validations humaines restantes.";
  }

  return "La revue est propre. Vous pouvez passer à l'étape suivante sans dispersion.";
}

export function ValidationReviewPanel({
  items,
  dpgfSummary = null,
  dpgfLoading = false,
  dpgfError = null,
  hasDirtyOrSaving = false,
  hasSaveErrors = false,
  requiresLocalizedProof = false,
  readiness,
  onOpenEvidencePanel,
  onVerifyItem,
  onExcludeItem,
  onIncludeItem,
  onOpenDpgfExceptions,
  onOpenDetailedReview,
  onOpenApplyWizard,
}: ValidationReviewPanelProps) {
  // Null until the member picks a filter: « À traiter d'abord » while a line is a priority, else every signal, so a
  // line that only waits for its validation (a free reading's line once reintegrated) is never hidden by default.
  const [chosenFilter, setChosenFilter] = useState<ValidationFilter | null>(null);

  const includedItems = useMemo(() => items.filter((item) => !item.is_excluded), [items]);
  const pendingItems = useMemo(() => items.filter(isControlPending), [items]);
  const awaiting = items.filter(item => takeoffArrivalReview(item) && !isControlPending(item));
  const excludedItems = items.filter(item => item.is_excluded && !takeoffArrivalReview(item) && !isControlPending(item));
  const flaggedItems = useMemo(
    () =>
      [...flagItems(items, requiresLocalizedProof)].sort((left, right) => {
        if (left.priorityScore !== right.priorityScore) {
          return left.priorityScore - right.priorityScore;
        }
        return left.item.designation.localeCompare(right.item.designation, "fr");
      }),
    [items, requiresLocalizedProof]
  );
  const hasPriority = flaggedItems.some((flagged) => matchesFilter(flagged, "priority"));
  const filter: ValidationFilter = chosenFilter ?? (hasPriority ? "priority" : "all");
  const filteredItems = useMemo(
    () => flaggedItems.filter((flagged) => matchesFilter(flagged, filter)),
    [flaggedItems, filter]
  );

  // « Réintégrer » keeps the line in view: the list shows every signal when the filter in use would not list it, and it
  // stays on « Tous les signaux » when that is the default, so a later priority line never switches it back to « À
  // traiter d'abord » and hides a line reintegrated before it. The line is read as the review will hold it
  // (editReviewItem: included, its validation withdrawn with the content change).
  const includeItem = onIncludeItem ? (itemId: string) => {
    const item = items.find((candidate) => candidate.id === itemId);
    if (item?.is_excluded) {
      const [included] = flagItems([editReviewItem(item, { is_excluded: false, exclusion_reason: null })], requiresLocalizedProof);
      if (filter === "all" || (included && !matchesFilter(included, filter))) setChosenFilter("all");
    }
    onIncludeItem(itemId);
  } : undefined;

  const summary = useMemo(() => {
    const total = includedItems.length;
    const lowConfidence = includedItems.filter(
      (item) =>
        !item.is_verified && item.confidence !== null && item.confidence < 0.5
    ).length;
    const missingEvidence = includedItems.filter((item) => !item.evidence).length;
    const missingSourceContext = includedItems.filter((item) =>
      hasMissingSourceContext(item, requiresLocalizedProof)
    ).length;
    const withAnomalies = includedItems.filter((item) =>
      detectAnomalies(item).some(
        (issue) => issue === "zero_quantity" || issue === "empty_designation"
      )
    ).length;
    const unverified = includedItems.filter((item) => !item.is_verified).length;
    const verified = total - unverified;
    const coveragePct =
      total > 0
        ? Math.round(
            (includedItems.filter((item) =>
              requiresLocalizedProof
                ? getTakeoffVerificationReadiness(item).canVerify
                : Boolean(item.evidence?.trim())
            ).length /
              total) *
              100
          )
        : 0;
    // The card counts the lines its filter lists.
    const confidenceToConfirm = flaggedItems.filter((flagged) => flagged.issues.includes("confidence_to_confirm")).length;
    const priorityCount = flaggedItems.filter((flagged) =>
      flagged.issues.some((issue) => PRIORITY_ISSUES.has(issue))
    ).length;

    return {
      total,
      lowConfidence,
      missingEvidence,
      missingSourceContext,
      withAnomalies,
      unverified,
      verified,
      coveragePct,
      confidenceToConfirm,
      flaggedCount: flaggedItems.length,
      cleanCount: total - flaggedItems.length,
      priorityCount,
    };
  }, [flaggedItems, includedItems, requiresLocalizedProof]);

  const controlRequired = pendingItems.length > 0 ||
    includedItems.some(item => !item.is_verified && interruptedControl(item.metadata));
  const isApplyReady = !controlRequired && readiness?.state === "ready";
  const adminMayForce = readiness?.state === "admin_may_force";
  const comparisonDeferred = readiness?.comparisonDeferred === true
    || includedItems.some(item => item.rule_results?.some(result => result.details?.cross_job_comparison === "deferred"));
  const statusMessage = comparisonDeferred ? TAKEOFF_COMPARISON_DEFERRED
    : buildStatusMessage({ blockers: readiness?.blockers ?? [], summary, isApplyReady });

  if (items.length === 0) {
    return (
      <EmptyState
        icon={<CircleCheckIcon aria-hidden="true" />}
        title="Aucun item à valider"
        description="Le relevé ne contient aucun item."
        headingLevel={2}
      />
    );
  }

  const plural = (count: number, word: string) => `${count} ${word}${count > 1 ? "s" : ""}`;
  const handlers = { onOpenEvidencePanel, onVerifyItem, onExcludeItem, onIncludeItem: includeItem, requiresLocalizedProof };

  return (
    <div className="review-band">
      <div className="review-main">
        {(flaggedItems.length > 0 || hasDirtyOrSaving || hasSaveErrors || onOpenDpgfExceptions || !awaiting.length) && (
        <section className="review-card" data-flush aria-labelledby="validation-exceptions-heading">
          <div className="review-card-heading">
            <h2 id="validation-exceptions-heading">Traitez d&apos;abord les exceptions qui peuvent biaiser le chiffrage</h2>
            <span className="review-card-fact typo-data">{plural(filteredItems.length, "ligne")}</span>
          </div>
          <p className="review-note">{controlRequired ? CONTROL_PENDING : readiness?.guidance ?? statusMessage}</p>
          {/* At the head of the exceptions, as the gaps are one of them: reached before the tables at every width. */}
          {onOpenDpgfExceptions ? (
            <div className="review-actions">
              <Button variant="outline" size="lg" onClick={onOpenDpgfExceptions}>Revoir les écarts DPGF</Button>
            </div>
          ) : null}

          {(hasDirtyOrSaving || hasSaveErrors) && (
            <p className={`review-state text-sm ${hasSaveErrors ? "text-danger" : "text-muted-foreground"}`} role="status">
              <StateSign kind={hasSaveErrors ? "blocking" : "proposed"} />
              {hasSaveErrors
                ? "Certaines décisions n'ont pas pu être sauvegardées. Reprenez les lignes en erreur avant de continuer."
                : "Sauvegarde automatique en cours. Les décisions seront confirmées dans quelques instants."}
            </p>
          )}

          {flaggedItems.length > 0 && (
            <div role="group" aria-labelledby="validation-filter-label" className="review-filters">
              <span id="validation-filter-label" className="typo-meta">Filtrer :</span>
              {FILTER_OPTIONS.map((option) => (
                <button key={option.value} type="button" onClick={() => setChosenFilter(option.value)}
                  aria-pressed={filter === option.value}>
                  {option.label}
                </button>
              ))}
            </div>
          )}

          {filteredItems.length > 0 ? (
            <ValidationItemsTable label="Exceptions à traiter" rows={filteredItems} {...handlers} />
          ) : flaggedItems.length > 0 ? (
            <p className="review-note">Aucun item ne correspond au filtre sélectionné.</p>
          ) : null}
        </section>)}

        {pendingItems.length > 0 && (
          <section className="review-card" data-flush aria-labelledby="validation-control-heading">
            <div className="review-card-heading">
              <h2 id="validation-control-heading">En attente de contrôle</h2>
              <span className="review-card-fact typo-data">{plural(pendingItems.length, "ouvrage")}</span>
            </div>
            <p className="review-note">Ouvrez « Suivi des analyses » pour vérifier ces ouvrages. Leurs quantités restent hors du chiffrage.</p>
            <ValidationItemsTable label="En attente de contrôle" rows={pendingItems.map(item => ({ item, issues: [] }))}
              onOpenEvidencePanel={onOpenEvidencePanel} requiresLocalizedProof={requiresLocalizedProof} />
          </section>
        )}
        {awaiting.length > 0 && (
          <section className="review-card" data-flush aria-labelledby="validation-waiting-heading">
            <div className="review-card-heading">
              <h2 id="validation-waiting-heading">Ouvrages à confirmer</h2>
              <span className="review-card-fact typo-data">{awaiting.length}</span>
            </div>
            <ValidationItemsTable label="Ouvrages à confirmer" rows={awaiting.map(item => ({ item, issues: [] }))} {...handlers} />
          </section>
        )}
        {excludedItems.length > 0 && (
          <section className="review-card" data-flush aria-labelledby="validation-excluded-heading">
            <div className="review-card-heading">
              <h2 id="validation-excluded-heading">Items exclus</h2>
              <span className="review-card-fact typo-data">{plural(excludedItems.length, "exclu")}</span>
            </div>
            <p className="review-note">
              Gardez les exclusions visibles ici pour pouvoir les réintégrer sans quitter la revue validation.
            </p>
            <ValidationItemsTable label="Items exclus" rows={excludedItems.map((item) => ({ item, issues: [] }))} {...handlers} />
          </section>
        )}
      </div>

      <aside className="review-aside" aria-label="Couverture et envoi">
        <section className="review-card" aria-labelledby="validation-summary-heading">
          <div className="review-card-heading">
            <h2 id="validation-summary-heading">Résumé de validation</h2>
          </div>
          <KeyFigure label="À traiter" value={summary.unverified + awaiting.length + pendingItems.length}
            unit={`sur ${plural(items.length, "ouvrage")}`} />
          <StackedBar label="Lignes incluses par état" segments={[
            { value: summary.cleanCount, tone: "success", label: "Conformes" },
            { value: summary.flaggedCount - summary.priorityCount, tone: "warning", label: "À vérifier" },
            { value: summary.priorityCount, tone: "danger", label: "Prioritaires" },
          ]} />
          <DefinitionList items={[
            { term: "Retenus", value: summary.total },
            { term: "À décider", value: awaiting.length + pendingItems.length },
            { term: "Écartés", value: excludedItems.length },
            { term: requiresLocalizedProof ? "Preuves localisées" : "Couverture preuve", value: `${summary.coveragePct} %`,
              tone: summary.coveragePct >= 80 ? "default" : summary.coveragePct >= 50 ? "warning" : "danger" },
            { term: "Confiance faible", value: summary.lowConfidence, tone: summary.lowConfidence > 0 ? "danger" : "default" },
            { term: "Sans preuve", value: summary.missingEvidence, tone: summary.missingEvidence > 0 ? "warning" : "default" },
            { term: "Source incomplète", value: summary.missingSourceContext,
              tone: summary.missingSourceContext > 0 ? "warning" : "default" },
            { term: "Anomalies", value: summary.withAnomalies, tone: summary.withAnomalies > 0 ? "danger" : "default" },
            { term: "Confiance à confirmer", value: summary.confidenceToConfirm,
              tone: summary.confidenceToConfirm > 0 ? "warning" : "default" },
            { term: "Validés", value: `${summary.verified} / ${items.length - excludedItems.length}` },
          ]} />
          {controlRequired || awaiting.length || readiness?.blockers.includes("pending_review") ? null : summary.total === 0 ? (
            <p className="review-note" role="status">{TAKEOFF_NO_INCLUDED_LINE_MESSAGE}</p>
          ) : adminMayForce ? (
            <p className="review-note" role="status">Des lignes bloquées demandent une décision.</p>
          ) : summary.flaggedCount === 0 ? comparisonDeferred ? null : (
            <p className="review-state text-sm text-foreground" role="status">
              <StateSign kind="validated" />
              Tous les items sont conformes. La revue peut passer à l&apos;étape suivante.
            </p>
          ) : isApplyReady && summary.priorityCount === 0 ? (
            <p className="review-note" role="status">
              {summary.flaggedCount} contrôle{summary.flaggedCount > 1 ? "s" : ""} humain{summary.flaggedCount > 1 ? "s" : ""} reste{summary.flaggedCount > 1 ? "nt" : ""} recommandé{summary.flaggedCount > 1 ? "s" : ""}. L&apos;application n&apos;est pas bloquée.
            </p>
          ) : (
            <p className="review-note" role="status">
              {summary.flaggedCount} item{summary.flaggedCount > 1 ? "s" : ""} nécessite{summary.flaggedCount > 1 ? "nt" : ""} une vérification,
              dont {summary.priorityCount} prioritaire{summary.priorityCount > 1 ? "s" : ""}.
            </p>
          )}
          <p id="validation-next-step" className="border-t border-border-subtle pt-4 text-sm text-muted-foreground">
            Prochaine étape :{" "}
            <span className="font-medium text-foreground">
              {controlRequired ? (pendingItems.length ? "Ouvrez « Suivi des analyses » pour reprendre les contrôles."
                : "Validez les quantités corrigées dans la revue.") : isApplyReady
                ? "Prêt pour l'envoi au tableau de chiffrage : vérifiez l'aperçu d'impact puis confirmez."
                : (readiness?.message ?? statusMessage)}
            </span>
          </p>
          <div className="review-actions">
            {onOpenApplyWizard ? (
              <Button variant="primary" size="lg" className="w-full" onClick={onOpenApplyWizard}
                disabled={controlRequired || !readiness?.canOpen} aria-describedby="validation-next-step">
                Envoyer au tableau de chiffrage
              </Button>
            ) : null}
            {onOpenDetailedReview ? (
              <Button variant="ghost" size="lg" onClick={onOpenDetailedReview}>Revue détaillée</Button>
            ) : null}
          </div>
        </section>

        {(dpgfLoading || dpgfSummary || dpgfError) && (
          <section className="review-card" aria-labelledby="validation-dpgf-heading">
            <div className="review-card-heading">
              <h2 id="validation-dpgf-heading">Rapprochement DPGF</h2>
            </div>
            <p className="review-note">
              Gardez les cas simples hors du chemin. Ouvrez seulement les lignes sans preuve, à confirmer ou à lier manuellement.
            </p>
            {dpgfLoading ? (
              <p className="review-note">Chargement des écarts DPGF…</p>
            ) : dpgfError ? (
              <p className="review-state text-sm text-danger"><StateSign kind="blocking" />{dpgfError}</p>
            ) : dpgfSummary ? (
              <DefinitionList items={[
                { term: "Sans preuve", value: dpgfSummary.lines_without_proof,
                  tone: dpgfSummary.lines_without_proof > 0 ? "warning" : "default" },
                { term: dpgfSummary.total_lines === 0 ? "Items à ajouter au chiffrage" : "Items orphelins",
                  value: dpgfSummary.unused_takeoff_items,
                  tone: dpgfSummary.total_lines > 0 && dpgfSummary.unused_takeoff_items > 0 ? "warning" : "default" },
                { term: "Revue manuelle", value: dpgfSummary.forced_manual, tone: dpgfSummary.forced_manual > 0 ? "warning" : "default" },
                { term: "À confirmer", value: dpgfSummary.to_confirm + dpgfSummary.significant_gaps,
                  tone: dpgfSummary.to_confirm + dpgfSummary.significant_gaps > 0 ? "warning" : "default" },
              ]} />
            ) : null}
          </section>
        )}
      </aside>
    </div>
  );
}
