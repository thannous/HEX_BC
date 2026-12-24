"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { ChartColumnIcon } from "lucide-react";
import { AffaireAssignmentDialog } from "@/components/affaires/AffaireAssignment";
import { ApprovalQueueStateActions } from "@/components/approvals/ApprovalQueueStateActions";
import { RiskBadge } from "@/components/direction/RiskBadge";
import { EmptyState } from "@/components/layout/empty-state";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { NotFilled } from "@/components/ui/not-filled";
import { RegisterCard } from "@/components/ui/register-card";
import { allows } from "@/lib/auth/role-policy";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { formatSubmissionDeadline } from "@/lib/affaires/submission-deadline";
import { riskStateOf } from "@/lib/direction/risk";
import type { DirectionPortfolioCard } from "@/lib/direction/server";
import { formatPercent } from "@/lib/format/fr";
import { formatEUR } from "@/lib/money";
import { cn } from "@/lib/utils";

/** A portfolio indicator, never an authorisation to send. Only the editor checks every prerequisite. */
function submissionSignal(card: DirectionPortfolioCard): { label: string; variant: BadgeProps["variant"]; reasons: string[] } {
  const reasons: string[] = [];
  if (card.versionStatus === "accepted") return { label: "Offre acceptée", variant: "success", reasons: [] };
  if (card.versionStatus === "sent") return { label: "Offre envoyée", variant: "info", reasons: [] };
  if (card.versionStatus === "sending") return { label: "Envoi en cours", variant: "warning", reasons: [] };
  if (card.approvalStatus === "changes_requested") reasons.push("Corrections demandées");
  if (card.coveragePercent === null) reasons.push("Couverture DPGF à vérifier");
  else if (card.coveragePercent < 65) reasons.push("Couverture DPGF inférieure à 65 %");
  if (card.openHypothesesCount) reasons.push("Hypothèses ouvertes");
  if (card.amountHtCents === 0) reasons.push("Montant HT nul, vérifier les prix");
  if (card.approvalStatus === "required") reasons.push("Validation requise");
  if (card.approvalStatus === "in_review") reasons.push("Validation en cours");
  const blocked = ["changes_requested", "required", "in_review"].includes(card.approvalStatus ?? "");
  return { label: blocked ? "Validation en attente" : "Envoi à vérifier", variant: reasons.length ? "warning" : "neutral", reasons };
}

/** The columns of the wide list: the file, its two dates, its amount and its three measures. */
const COLUMNS = "@3xl:grid @3xl:grid-cols-[minmax(0,2.2fr)_minmax(0,1.3fr)_minmax(0,1.3fr)_minmax(0,1.1fr)_4.5rem_4rem_5.5rem] @3xl:gap-x-2 @5xl:gap-x-4";

/**
 * Every file of the portfolio, most urgent first, one row each: its figures stand under one line of headers when the
 * list is wide enough, each with its own label otherwise.
 */
export function RiskPortfolioDashboard({ cards, filtered = false, pagination }: Readonly<{
  cards: DirectionPortfolioCard[];
  /** A filter is applied: an empty list then offers the way back to every file. */
  filtered?: boolean;
  /** The foot of the list, when it is read by pages. */
  pagination?: ReactNode;
}>) {
  const [assigning, setAssigning] = useState<string | null>(null);
  const canAssign = allows(useOptionalUserContext()?.profile, "assign");
  if (!cards.length) {
    return <EmptyState icon={<ChartColumnIcon aria-hidden="true" />} headingLevel={2} title="Aucun dossier dans ce périmètre"
      action={filtered ? <Link href="/dashboard/direction" className={buttonVariants({ variant: "outline", size: "sm" })}>Effacer les filtres</Link> : null} />;
  }
  return <RegisterCard flush title="Affaires par priorité">
    <div className="@container min-w-0">
      <div aria-hidden="true" className={cn("typo-meta hidden min-h-9 items-center px-6", COLUMNS)}>
        <span>Affaire</span><span>Date de remise</span><span>Cible interne</span>
        <span className="text-end">Montant HT</span><span className="text-end">Marge</span>
        <span className="text-end">DPGF</span><span className="text-end">Hypothèses</span>
      </div>
      <div className="divide-y divide-border-subtle border-t border-border-subtle">
        {cards.map((card) => {
          const submission = submissionSignal(card);
          const href = `/dashboard/affaires/${card.projectId}`;
          const reasonCount = submission.reasons.length + card.alerts.length;
          const others = submission.reasons.slice(1);
          const figures = [
            { label: "Date de remise", value: card.submissionDeadlineAt ? formatSubmissionDeadline(card.submissionDeadlineAt) : "À renseigner" },
            { label: "Cible interne", value: card.internalTargetAt ? formatSubmissionDeadline(card.internalTargetAt) : "Non calculée", quiet: true },
            { label: "Montant HT", value: formatEUR(card.amountHtCents), end: true },
            { label: "Marge", value: card.marginBp === null ? <NotFilled label="Indisponible" /> : formatPercent(card.marginBp / 100, 2), end: true },
            { label: "Couverture DPGF", value: card.coveragePercent === null ? <NotFilled label="À vérifier" /> : formatPercent(card.coveragePercent), end: true },
            { label: "Hypothèses", value: String(card.openHypothesesCount), end: true },
          ];
          return <article key={card.projectId} className="min-w-0 px-6 py-2">
            <div className={cn("py-1", COLUMNS)}>
              <div className="min-w-0">
                <h3 className="break-words text-sm font-semibold"><Link className="underline-offset-2 hover:underline" href={href}>{card.projectName}</Link></h3>
                <p className="text-xs text-muted-foreground">{card.clientName ?? "Client non renseigné"} · {card.ownerName ?? "Responsable à vérifier"}{card.lotLabels.length ? " · " + card.lotLabels.join(", ") : ""}</p>
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3 @3xl:contents">
                {figures.map(({ label, value, quiet, end }) => <div key={label} className={end ? "@3xl:text-end" : undefined}>
                  <dt className="text-xs text-muted-foreground @3xl:sr-only">{label}</dt>
                  <dd className={cn("break-words", quiet ? "text-muted-foreground" : "font-medium", end && "tabular-nums")}>{value}</dd>
                </div>)}
              </dl>
            </div>
            <div className="flex flex-wrap items-start gap-x-4">
              <div className="flex min-h-11 flex-wrap items-center gap-2">
                <RiskBadge state={riskStateOf(card.riskScore, card.alerts.map((alert) => alert.level))} score={card.riskScore} size="sm" />
                <Badge variant={submission.variant} size="sm">{submission.label}</Badge>
                {card.exceptionCount > 0 && <span className="text-sm">{card.exceptionCount} exception{card.exceptionCount > 1 ? "s" : ""}</span>}
                {card.reviewerState === "acceptable" && <Badge variant="success" size="sm">Revue terminée</Badge>}
              </div>
              {reasonCount > 0 && <Disclosure className="flex-1 basis-40" contentClassName="text-sm"
                label={submission.reasons[0] ?? card.alerts[0]?.label} count={String(reasonCount)}>
                {others.length + card.alerts.length > 0 && <ul className="mb-2 list-disc space-y-1 pl-4">
                  {others.map((reason) => <li key={reason}>{reason}</li>)}
                  {card.alerts.map((alert) => <li key={alert.alertKey}>{alert.label} · {alert.reasons.join(" ")}</li>)}
                </ul>}
                <Link href={`${href}?view=submission`} className="inline-flex items-center underline underline-offset-2 pointer-coarse:min-h-11">Vérifier la remise</Link>
              </Disclosure>}
              <div className="ms-auto flex min-h-11 items-center gap-2">
                {canAssign && <Button size="sm" variant="ghost" className="last:-me-4" onClick={() => setAssigning(card.projectId)}>Affecter le chiffrage</Button>}
                {card.cycleId && <ApprovalQueueStateActions cycleId={card.cycleId} currentState={card.reviewerState} />}
              </div>
            </div>
          </article>;
        })}
      </div>
    </div>
    {pagination}
    {canAssign && assigning && <AffaireAssignmentDialog projectId={assigning} onClose={() => setAssigning(null)} />}
  </RegisterCard>;
}
