"use client";

import Link from "next/link";
import { useId } from "react";

import { useApprovalTarget } from "../EstimateApprovalSection";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { FieldLabel } from "@/components/ui/field";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import type { EstimateApprovalSummary } from "@/lib/estimates/approval-types";
import {
  ESTIMATE_READINESS_CATEGORY_LABELS,
  ESTIMATE_READINESS_CATEGORY_ORDER,
  resolveEstimateReadinessCategoryFromSubmissionSignal,
  type EstimateReadinessCategory,
} from "@/lib/estimates/readiness";

import type { EstimateApprovalSubmissionOverview } from "./shared";
import {
  APPROVAL_SECTION_CLASS,
  formatCount,
  percentLabel,
  readRegisterSignalPoints,
  resolveSubmissionSignalAction,
} from "./shared";

type CorrectionChecklist = NonNullable<EstimateApprovalSummary["correctionChecklist"]>;
type SubmissionSignal = EstimateApprovalSummary["submissionReadiness"]["blockers"][number];

const INLINE_LINK_CLASS =
  "rounded-tag font-medium text-primary underline underline-offset-2 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

const EMPTY_ESTIMATE_MESSAGE = "Le devis doit contenir au moins une ligne pour être soumis.";

function groupSubmissionSignals(
  signals: EstimateApprovalSummary["submissionReadiness"]["blockers"],
) {
  const groups = new Map<
    EstimateReadinessCategory,
    EstimateApprovalSummary["submissionReadiness"]["blockers"]
  >();

  signals.forEach((signal) => {
    const category = resolveEstimateReadinessCategoryFromSubmissionSignal({
      id: signal.id,
      category: signal.category ?? null,
    });
    const current = groups.get(category) ?? [];
    current.push(signal);
    groups.set(category, current);
  });

  return ESTIMATE_READINESS_CATEGORY_ORDER
    .map((category) => ({
      category,
      label: ESTIMATE_READINESS_CATEGORY_LABELS[category],
      items: groups.get(category) ?? [],
    }))
    .filter((group) => group.items.length > 0);
}

function SubmissionSignalList({
  projectId,
  groups,
  tone,
}: Readonly<{
  projectId: string;
  groups: ReturnType<typeof groupSubmissionSignals>;
  tone: "danger" | "warning";
}>) {
  return (
    <div className="mt-2 space-y-4">
      {groups.map((group) => (
        <div key={group.category}>
          <p
            className={`typo-meta ${
              tone === "danger" ? "text-danger" : "text-warning"
            }`}
          >
            {group.label}
          </p>
          <ul className="divide-y divide-border">
            {group.items.map((entry: SubmissionSignal) => {
              const action = resolveSubmissionSignalAction({
                projectId,
                signal: entry,
              });
              const register = readRegisterSignalPoints(entry);

              return (
                <li
                  key={entry.id}
                  className="py-2"
                >
                  {/* A register point opens on its own name: its label would only repeat the group's. */}
                  {entry.id.startsWith("register:") ? null : (
                    <p className="mb-1 break-words text-sm font-semibold text-foreground">{entry.label}</p>
                  )}
                  {register ? (
                    <>
                      {register.lead ? <p className="mb-1 text-sm font-medium text-foreground">{register.lead}</p> : null}
                      <ul className="space-y-1 text-sm break-words text-foreground-secondary">
                        {register.points.map((point, index) => <li key={index}>{point}</li>)}
                      </ul>
                    </>
                  ) : (
                    <p className="break-words text-sm text-foreground-secondary">
                      {entry.message}
                    </p>
                  )}
                  {action ? (
                    <Link href={action.href} className={`mt-1 inline-flex text-xs ${INLINE_LINK_CLASS}`}>
                      {action.label}
                    </Link>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function EstimateApprovalSubmissionPanel({
  versionId,
  projectId,
  summary,
  submissionOverview,
  submitPanelId,
  showSubmitPanel,
  isPending,
  isEmpty,
  isResubmission,
  correctionChecklist,
  requestableReasonsCount,
  assignedReviewerUserId,
  submissionMessage,
  onAssignedReviewerUserIdChange,
  onSubmissionMessageChange,
  onTogglePanel,
  onApproveDirectly,
  onSubmit,
}: Readonly<{
  versionId: string;
  projectId: string;
  summary: EstimateApprovalSummary;
  submissionOverview: EstimateApprovalSubmissionOverview;
  submitPanelId: string;
  showSubmitPanel: boolean;
  isPending: boolean;
  isEmpty: boolean;
  isResubmission: boolean;
  correctionChecklist: CorrectionChecklist | null;
  requestableReasonsCount: number;
  assignedReviewerUserId: string | null;
  submissionMessage: string;
  onAssignedReviewerUserIdChange: (value: string | null) => void;
  onSubmissionMessageChange: (value: string) => void;
  onTogglePanel: () => void;
  onApproveDirectly?: () => void;
  onSubmit: () => void;
}>) {
  const targeted = useApprovalTarget();
  const fieldId = useId();
  const emptyHintId = `${fieldId}-empty-hint`;
  const reviewerId = `${fieldId}-reviewer`;
  const messageId = `${fieldId}-message`;
  const confirmDisabled =
    isPending ||
    isEmpty ||
    (isResubmission
      ? !Boolean(correctionChecklist?.canResubmit)
      : requestableReasonsCount === 0 ||
        summary.submissionReadiness.blockers.length > 0 ||
        summary.availableReviewers.length === 0);
  const blockerGroups = groupSubmissionSignals(summary.submissionReadiness.blockers);
  const alertGroups = groupSubmissionSignals(summary.submissionReadiness.alerts);
  const alerts = alertGroups.length > 0 && (
    <Disclosure
      className="rounded-control border border-warning-border bg-warning-subtle px-2"
      label={<span className="font-medium text-warning">
        {summary.submissionReadiness.alerts.length === 1
          ? `1 alerte - ${alertGroups[0].label}`
          : `${summary.submissionReadiness.alerts.length} alertes`}
      </span>}
    >
      <p className="text-xs text-foreground-secondary">
        Sans effet sur la validation interne ; certaines bloquent l&apos;envoi au client.
      </p>
      <SubmissionSignalList projectId={projectId} groups={alertGroups} tone="warning" />
    </Disclosure>
  );
  const directHintId = `${fieldId}-direct-hint`;

  if (onApproveDirectly && !showSubmitPanel) {
    return (
      <section className={`space-y-2 ${APPROVAL_SECTION_CLASS}`}>
        {alerts}
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={isPending}
            aria-describedby={directHintId} onClick={onApproveDirectly}>
            {isPending ? "Validation en cours…" : "Valider directement"}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={isPending}
            aria-controls={submitPanelId} aria-expanded={false} onClick={onTogglePanel}>
            Demander une revue
          </Button>
        </div>
        <p id={directHintId} className="text-xs text-muted-foreground">
          Décision inscrite à l&apos;historique, sans e-mail.
        </p>
      </section>
    );
  }

  return (
    <section className={APPROVAL_SECTION_CLASS}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-48">
          <h3 className="text-sm font-semibold text-foreground">
            {showSubmitPanel ? "Préparer la validation interne" : "Demander une revue interne"}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {showSubmitPanel && summary.availableReviewers.length > 0 && !isResubmission
              ? "Le validateur peut recevoir un e-mail. Le client ne reçoit rien."
              : "Le client ne reçoit rien."}
          </p>
        </div>
        <Button
          variant={targeted && !showSubmitPanel ? "primary" : "outline"}
          size="sm"
          disabled={isPending || isEmpty || summary.activeCycle !== null}
          aria-expanded={showSubmitPanel}
          aria-controls={submitPanelId}
          aria-describedby={isEmpty ? emptyHintId : undefined}
          onClick={onTogglePanel}
        >
          {showSubmitPanel
            ? "Fermer"
            : isResubmission
              ? "Soumettre de nouveau"
              : "Soumettre à validation"}
        </Button>
      </div>

      {isEmpty ? (
        <p id={emptyHintId} className="mt-2 text-xs font-medium text-warning">
          {EMPTY_ESTIMATE_MESSAGE}
        </p>
      ) : null}

      {showSubmitPanel ? (
        <div
          id={submitPanelId}
          className="mt-4 space-y-4"
        >
          {blockerGroups.length > 0 && (
            <section>
              <div className="flex items-center justify-between gap-4">
                <h4 className="text-sm font-semibold text-danger">Points bloquants</h4>
                <Badge variant="danger" size="sm">
                  {summary.submissionReadiness.blockers.length}
                </Badge>
              </div>
              <SubmissionSignalList projectId={projectId} groups={blockerGroups} tone="danger" />
            </section>
          )}

          <div className="grid gap-4">
            {summary.availableReviewers.length > 0 ? (
              <div className="flex min-w-0 flex-col gap-2">
                <FieldLabel htmlFor={reviewerId}>Validateur</FieldLabel>
                <NativeSelect
                  id={reviewerId}
                  size="sm"
                  name="assignedReviewerUserId"
                  autoComplete="off"
                  value={assignedReviewerUserId ?? ""}
                  onChange={(event) =>
                    onAssignedReviewerUserIdChange(event.target.value || null)
                  }
                >
                  {summary.availableReviewers.map((reviewer) => (
                    <option key={reviewer.userId} value={reviewer.userId}>
                      {reviewer.fullName}
                      {reviewer.workEmail && reviewer.workEmail !== reviewer.fullName ? ` (${reviewer.workEmail})` : ""}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ) : (
              <p className="text-sm text-foreground-secondary">
                Aucun validateur disponible (administrateur ou direction).
              </p>
            )}

            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex flex-wrap items-baseline justify-between gap-1">
                <FieldLabel htmlFor={messageId}>Message de contexte</FieldLabel>
                <span className="text-xs text-muted-foreground">Facultatif</span>
              </div>
              <Textarea
                id={messageId}
                className="min-h-20 resize-y text-sm"
                name="submissionMessage"
                autoComplete="off"
                value={submissionMessage}
                onChange={(event) => onSubmissionMessageChange(event.target.value)}
                placeholder="Précisez les points à vérifier."
              />
            </div>
          </div>

          {alerts}
          <Disclosure label="Indicateurs">
            <KeyFigureGrid>
              <KeyFigure
                label="Couverture"
                value={submissionOverview.coveragePercent === null ? null : percentLabel(submissionOverview.coveragePercent)}
                note={submissionOverview.coveragePercent === null ? (
                  <>
                    Métrés non analysés.{" "}
                    <Link href={`/dashboard/affaires/${projectId}/takeoff`} className={INLINE_LINK_CLASS}>Ouvrir Plans & métrés</Link>
                  </>
                ) : undefined}
              />
              <KeyFigure
                label="Exceptions"
                value={submissionOverview.exceptionCount === null ? null : formatCount(submissionOverview.exceptionCount)}
                note={submissionOverview.exceptionCount === null ? (
                  <>
                    Revue des écarts indisponible.{" "}
                    <Link href={`/dashboard/affaires/${projectId}/takeoff`} className={INLINE_LINK_CLASS}>Ouvrir Plans & métrés</Link>
                  </>
                ) : undefined}
              />
              <KeyFigure
                label="Hypothèses ouvertes"
                value={submissionOverview.openAssumptionCount === null ? null : formatCount(submissionOverview.openAssumptionCount)}
                note={submissionOverview.openMissingPieceCount === null || submissionOverview.clarifyWithClientCount === null ? (
                  <>
                    Registre de l&apos;affaire indisponible.{" "}
                    <Link href={`/dashboard/affaires/${projectId}?registerStatus=open`} className={INLINE_LINK_CLASS}>Ouvrir le registre</Link>
                  </>
                ) : `Pièces manquantes : ${formatCount(submissionOverview.openMissingPieceCount)} - À clarifier avec le client : ${formatCount(submissionOverview.clarifyWithClientCount)}`}
              />
              <KeyFigure
                label="Marge"
                value={submissionOverview.marginPercent === null ? null : percentLabel(submissionOverview.marginPercent)}
                note={submissionOverview.marginPercent === null ? (
                  <Link href={`/dashboard/estimates/${versionId}/edit`} className={INLINE_LINK_CLASS}>Ouvrir le devis</Link>
                ) : undefined}
              />
            </KeyFigureGrid>
          </Disclosure>

          <div
            className="flex flex-wrap items-center gap-2 border-t border-border pt-4"
            aria-live="polite"
          >
            <Button
              variant="primary"
              size="sm"
              disabled={confirmDisabled}
              aria-describedby={isEmpty ? emptyHintId : undefined}
              onClick={onSubmit}
            >
              {isPending
                ? "En cours…"
                : isResubmission
                  ? "Confirmer la nouvelle soumission"
                  : "Confirmer la soumission"}
            </Button>
            {!isResubmission && requestableReasonsCount === 0 ? (
              <p className="text-xs text-muted-foreground">
                Aucune règle de validation déclenchée.
              </p>
            ) : null}
            {isResubmission && correctionChecklist && !correctionChecklist.allTreated ? (
              <p className="text-xs text-danger">
                Traitez toutes les corrections avant de soumettre de nouveau.
              </p>
            ) : null}
            {summary.submissionReadiness.blockers.length > 0 ? (
              <p className="text-xs text-danger">
                Corrigez les points bloquants avant de soumettre.
              </p>
            ) : null}
            {summary.activeCycle !== null ? (
              <p className="text-xs text-primary">
                Cette version est déjà en revue.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
