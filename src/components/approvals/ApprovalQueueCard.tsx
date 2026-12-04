"use client";

import Link from "next/link";

import { formatEUR } from "@/lib/money";
import type { ApprovalQueueItem, ExceptionGroupKey, ReviewerState } from "@/lib/approvals/server";

import { ChevronRightIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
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

function riskScoreSeverity(score: number): { variant: "danger" | "warning" | "info"; label: string } {
  if (score >= 70) return { variant: "danger", label: "Critique" };
  if (score >= 40) return { variant: "warning", label: "Attention" };
  return { variant: "info", label: "Info" };
}

const VISUAL_STATE_BORDER: Record<string, string> = {
  new: "border-l-primary border-l-4",
  commented: "border-l-success border-l-4",
  seen: "",
  resolved: "",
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
  const riskInfo = riskScoreSeverity(item.riskScore);
  const borderClass = VISUAL_STATE_BORDER[item.visualState] ?? "";
  const marginPercent = item.marginBp !== null ? (item.marginBp / 100).toFixed(1) : null;

  return (
    <article
      data-slot="card" className={cn(
        "flex min-w-0 flex-col rounded-card border border-border bg-surface p-card shadow-card",
        borderClass
      )}
    >
      <Link
        href={href}
        className="group block flex-1 rounded-control focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h2
              className={cn(
                "line-clamp-2 break-words text-sm leading-snug text-foreground",
                item.visualState === "new" ? "font-bold" : "font-semibold"
              )}
            >
              {item.projectName}
            </h2>
          </div>
          {item.riskScore > 0 && (
            <Badge variant={riskInfo.variant} size="sm" className="shrink-0">
              <span className="sr-only">Score de risque :</span>
              {item.riskScore}
              <span className="sr-only">/100 ({riskInfo.label})</span>
            </Badge>
          )}
        </div>

        <p className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground">
          {item.clientName && <span>{item.clientName} &middot; </span>}
          {item.versionLabel}
        </p>

        <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-foreground-secondary">
          <span className="tabular-nums">{formatEUR(item.amountHtCents)} HT</span>
          {marginPercent !== null && (
            <span className="tabular-nums">Marge {marginPercent} %</span>
          )}
          {item.exceptionCount > 0 && (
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
          <div className="mt-4 rounded-control border border-border bg-surface-subtle p-4">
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
                Alerte de synthèse
              </Badge>
              <Badge
                variant={
                  item.syntheticAlerts[0]?.status === "to_process"
                    ? "warning"
                    : item.syntheticAlerts[0]?.status === "assumed"
                      ? "success"
                      : "neutral"
                }
                size="sm"
              >
                {item.syntheticAlerts[0]?.status === "to_process"
                  ? "À traiter"
                  : item.syntheticAlerts[0]?.status === "assumed"
                    ? "Assumée"
                    : "Fausse alerte"}
              </Badge>
            </div>
            <p className="mt-2 break-words text-xs font-semibold text-foreground">
              {item.syntheticAlerts[0]?.label}
            </p>
            <p className="mt-1 break-words text-xs text-muted-foreground">
              {item.syntheticAlerts[0]?.reasons[0] ??
                "Ouvrez la revue pour arbitrer les signaux restants."}
            </p>
          </div>
        )}

        {item.submissionMessage && (
          <p className="mt-2 line-clamp-2 break-words text-micro italic text-muted-foreground">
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
