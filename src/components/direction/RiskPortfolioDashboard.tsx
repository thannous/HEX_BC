"use client";

import { useState } from "react";
import Link from "next/link";
import { ChartColumnIcon } from "lucide-react";
import { AffaireAssignmentDialog } from "@/components/affaires/AffaireAssignment";
import { ApprovalQueueStateActions } from "@/components/approvals/ApprovalQueueStateActions";
import { EmptyState } from "@/components/layout/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { allows } from "@/lib/auth/role-policy";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { formatSubmissionDeadline } from "@/lib/affaires/submission-deadline";
import type { DirectionPortfolioCard } from "@/lib/direction/server";
import { formatEUR } from "@/lib/money";

function riskSignal(card: DirectionPortfolioCard) {
  const score = card.riskScore;
  if (card.alerts.some((alert) => alert.level === "critical") || (score !== null && score >= 70)) {
    return { label: "Risque critique", variant: "danger" as const };
  }
  if (score === null) return { label: "Risque non évalué", variant: "neutral" as const };
  if (score >= 40 || card.alerts.length > 0) return { label: "Risque à examiner", variant: "warning" as const };
  return { label: "Risque faible", variant: "info" as const };
}

/** A portfolio indicator, never an authorisation to send. Only the editor checks every prerequisite. */
function submissionSignal(card: DirectionPortfolioCard) {
  const reasons = [];
  if (card.versionStatus === "accepted") return { label: "Offre acceptée", reasons: [] };
  if (card.versionStatus === "sent") return { label: "Offre envoyée", reasons: [] };
  if (card.versionStatus === "sending") return { label: "Envoi en cours", reasons: [] };
  if (card.approvalStatus === "changes_requested") reasons.push("Corrections demandées");
  if (card.coveragePercent === null) reasons.push("Couverture DPGF à vérifier");
  else if (card.coveragePercent < 65) reasons.push("Couverture DPGF inférieure à 65 %");
  if (card.openHypothesesCount) reasons.push("Hypothèses ouvertes");
  if (card.amountHtCents === 0) reasons.push("Montant HT nul, vérifier les prix");
  if (card.approvalStatus === "required") reasons.push("Validation requise");
  if (card.approvalStatus === "in_review") reasons.push("Validation en cours");
  const blocked = ["changes_requested", "required", "in_review"].includes(card.approvalStatus ?? "");
  return { label: blocked ? "Validation en attente" : "Envoi à vérifier", reasons };
}

export function RiskPortfolioDashboard({ cards }: Readonly<{ cards: DirectionPortfolioCard[] }>) {
  const [assigning, setAssigning] = useState<string | null>(null);
  const canAssign = allows(useOptionalUserContext()?.profile, "assign");
  if (!cards.length) {
    return <EmptyState icon={<ChartColumnIcon aria-hidden="true" />} headingLevel={2}
      title="Aucun dossier dans ce périmètre" description="Essayez une autre période ou un autre responsable." />;
  }
  return <section aria-labelledby="direction-portfolio-title" className="space-y-4">
    <h2 id="direction-portfolio-title" className="text-base font-semibold">Affaires par priorité</h2>
    <div className="grid gap-4 xl:grid-cols-2">
      {cards.map((card) => {
        const risk = riskSignal(card);
        const submission = submissionSignal(card);
        const href = `/dashboard/affaires/${card.projectId}`;
        return <article key={card.projectId} className="flex min-w-0 flex-col gap-2 rounded-card border border-border bg-surface p-card">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="break-words font-semibold"><Link className="underline underline-offset-2" href={href}>{card.projectName}</Link></h3>
              <p className="text-sm text-muted-foreground">{card.clientName ?? "Client non précisé"} · {card.ownerName ?? "Responsable à vérifier"}{card.lotLabels?.length ? " · " + card.lotLabels.join(", ") : ""}</p>
            </div>
            {canAssign && <Button size="sm" variant="outline" onClick={() => setAssigning(card.projectId)}>Affecter le chiffrage</Button>}
          </div>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Remise client</dt>
              <dd className="font-semibold">{card.submissionDeadlineAt ? formatSubmissionDeadline(card.submissionDeadlineAt) : "À renseigner"}</dd></div>
            <div><dt className="text-muted-foreground">Cible interne indicative</dt>
              <dd>{card.internalTargetAt ? formatSubmissionDeadline(card.internalTargetAt) : "Non calculée"}</dd></div>
          </dl>
          <dl className="grid grid-cols-2 gap-2 rounded-control bg-surface-subtle p-2 text-sm sm:grid-cols-4">
            {[
              ["Montant HT", formatEUR(card.amountHtCents)],
              ["Marge", card.marginBp === null ? "Indisponible" : `${(card.marginBp / 100).toLocaleString("fr-FR")} %`],
              ["Couverture DPGF", card.coveragePercent === null ? "À vérifier" : `${card.coveragePercent} %`],
              ["Hypothèses", String(card.openHypothesesCount)],
            ].map(([label, value]) => <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="break-words font-semibold tabular-nums">{value}</dd>
            </div>)}
          </dl>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={risk.variant} size="sm">{risk.label}{card.riskScore !== null ? ` · ${card.riskScore}/100` : ""}</Badge>
            <Badge variant={submission.reasons.length ? "warning" : "neutral"} size="sm">{submission.label}</Badge>
            {card.exceptionCount > 0 && <span className="text-sm">{card.exceptionCount} exception{card.exceptionCount > 1 ? "s" : ""}</span>}
            {card.lotLabels.slice(0, 2).map((label) => <Badge key={label} variant="outline" className="max-w-full truncate">{label}</Badge>)}
            {card.reviewerState === "acceptable" && <Badge variant="success">Revue terminée</Badge>}
            {card.cycleId && <ApprovalQueueStateActions cycleId={card.cycleId} currentState={card.reviewerState} />}
          </div>
          {(submission.reasons.length > 0 || card.alerts.length > 0) && <Disclosure className="text-sm"
            label={submission.reasons[0] ?? card.alerts[0]?.label} count="Voir les motifs">
            <ul className="mt-2 list-disc space-y-1 pl-4">
              {submission.reasons.slice(1).map((reason) => <li key={reason}>{reason}</li>)}
              {card.alerts.map((alert) => <li key={alert.alertKey}>{alert.label} · {alert.reasons.join(" ")}</li>)}
            </ul>
            <Link href={`${href}?view=submission`} className="mt-2 inline-block underline">Vérifier la remise</Link>
          </Disclosure>}
        </article>;
      })}
    </div>
    {canAssign && assigning && <AffaireAssignmentDialog projectId={assigning} onClose={() => setAssigning(null)} />}
  </section>;
}
