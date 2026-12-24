"use client";

import Link from "next/link";

import { riskStateOf } from "@/lib/direction/risk";
import { missingPricesLabel } from "@/components/affaires/missing-prices";
import { NotFilled } from "@/components/ui/not-filled";
import { formatPercent } from "@/lib/format/fr";
import { formatEUR } from "@/lib/money";
import type { ApprovalQueueItem, ExceptionGroupKey, ReviewerState } from "@/lib/approvals/server";

import { ChevronRightIcon } from "lucide-react";

import { RiskBadge } from "@/components/direction/RiskBadge";
import { Badge } from "@/components/ui/badge";
import { takeoffExceptionsLinkHref } from "@/lib/takeoff/review-link";

import { ApprovalQueueStateActions } from "./ApprovalQueueStateActions";

type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger" | "brand";

const EXCEPTION_GROUP_TONES: Record<ExceptionGroupKey, BadgeTone> = {
  price: "warning",
  quantities: "danger",
  missing_proofs: "info",
  vat_conformity: "brand",
  missing_documents: "neutral",
};

const REVIEWER_STATE_BADGE: Record<ReviewerState, { label: string; variant: BadgeTone }> = {
  seen: { label: "Vu", variant: "neutral" },
  review_laurent: { label: "À revoir", variant: "warning" },
  blocking: { label: "Bloquant", variant: "danger" },
  acceptable: { label: "Acceptable", variant: "success" },
};

/** Only what sets a file apart is said: one already seen has no tag. */
const VISUAL_STATE_BADGE: Partial<Record<ApprovalQueueItem["visualState"], { label: string; variant: BadgeTone }>> = {
  new: { label: "Nouveau", variant: "info" },
  commented: { label: "Commenté", variant: "neutral" },
};

function resolveExceptionReviewJob(item: ApprovalQueueItem): { jobId: string; readsList: boolean } | null {
  if (item.latestJobId) {
    return { jobId: item.latestJobId, readsList: item.latestJobReadsList };
  }

  for (const alert of item.syntheticAlerts) {
    const reviewJobId = alert.latestJobId ?? alert.jobId;
    if (reviewJobId) {
      return { jobId: reviewJobId, readsList: Boolean(alert.latestJobId && alert.latestJobReadsList) };
    }
  }

  return null;
}

function buildCardHref(item: ApprovalQueueItem): string {
  const reviewJob = resolveExceptionReviewJob(item);

  if (reviewJob) {
    // A job read against the list (lot 4): the affaire's items to check in the table of items; others as today.
    return takeoffExceptionsLinkHref({ projectId: item.projectId, jobId: reviewJob.jobId, versionId: item.versionId,
      reviewMode: "validation", readsList: reviewJob.readsList });
  }

  return `/dashboard/affaires/${item.projectId}`;
}

export function ApprovalQueueCard({ item }: { item: ApprovalQueueItem }) {
  const href = buildCardHref(item);
  const visualState = VISUAL_STATE_BADGE[item.visualState];

  return (
    <article
      data-slot="card" className="flex min-w-0 flex-col rounded-card border border-border bg-surface p-card"
    >
      <Link
        href={href}
        className="group block flex-1 rounded-control focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      >
        <h2 className="line-clamp-2 break-words text-sm leading-snug font-semibold text-foreground">
          {item.projectName}
        </h2>

        <p className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground">
          {item.clientName && <span>{item.clientName} &middot; </span>}
          {item.versionLabel}
        </p>

        {(visualState || item.riskScore > 0) && (
          <div className="mt-2 flex flex-wrap gap-2">
            {visualState && <Badge variant={visualState.variant} size="sm">{visualState.label}</Badge>}
            {item.riskScore > 0 && (
              <RiskBadge state={riskStateOf(item.riskScore)} score={item.riskScore} size="sm" />
            )}
          </div>
        )}

        <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-foreground-secondary">
          <span className="tabular-nums">{formatEUR(item.amountHtCents)} HT</span>
          {item.marginBp !== null && (
            <span className="tabular-nums">
              Marge {item.missingPrices === 0 ? formatPercent(item.marginBp / 100) : <NotFilled label="Indisponible" />}
              {item.missingPrices ? ` · ${missingPricesLabel(item.missingPrices)}` : null}
            </span>
          )}
          {/* The tags below already count them by kind. */}
          {item.exceptionCount > 0 && item.exceptionGroups.length === 0 && (
            <span className="font-medium text-danger">
              {item.exceptionCount} exception{item.exceptionCount > 1 ? "s" : ""}
            </span>
          )}
        </div>

        {item.exceptionGroups.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {item.exceptionGroups.map((group) => (
              <Badge key={group.key} variant={EXCEPTION_GROUP_TONES[group.key]} size="sm">
                {group.label} ({group.count})
              </Badge>
            ))}
          </div>
        )}

        {item.syntheticAlerts.length > 0 && (
          <div className="mt-4 border-t border-border-subtle pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={
                  item.syntheticAlerts[0]?.level === "critical"
                    ? "danger"
                    : item.syntheticAlerts[0]?.level === "warning"
                      ? "warning"
                      : "info"
                }
                size="sm"
              >
                Alerte
              </Badge>
              {item.syntheticAlerts[0]?.status !== "to_process" && (
                <Badge variant={item.syntheticAlerts[0]?.status === "assumed" ? "success" : "neutral"} size="sm">
                  {item.syntheticAlerts[0]?.status === "assumed" ? "Assumée" : "Fausse alerte"}
                </Badge>
              )}
            </div>
            <p className="mt-2 break-words text-xs font-semibold text-foreground">
              {item.syntheticAlerts[0]?.label}
            </p>
            {item.syntheticAlerts[0]?.reasons[0] && (
              <p className="mt-1 break-words text-xs text-muted-foreground">{item.syntheticAlerts[0].reasons[0]}</p>
            )}
          </div>
        )}

        {item.submissionMessage && (
          <p className="mt-2 line-clamp-2 break-words text-xs text-muted-foreground">
            {item.submissionMessage}
          </p>
        )}

        <span className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-primary group-hover:underline">
          Ouvrir le dossier
          <ChevronRightIcon aria-hidden="true" size={14} />
        </span>
      </Link>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-border-subtle pt-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-micro text-muted-foreground">{item.requestAgeLabel}</span>
          {item.reviewerState && (
            <Badge variant={REVIEWER_STATE_BADGE[item.reviewerState].variant} size="sm">
              {REVIEWER_STATE_BADGE[item.reviewerState].label}
            </Badge>
          )}
        </div>
        <ApprovalQueueStateActions
          cycleId={item.cycleId}
          currentState={item.reviewerState}
        />
      </div>
    </article>
  );
}
