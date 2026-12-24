"use client";

import Link from "next/link";
import { useMemo } from "react";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { RegisterCard } from "@/components/ui/register-card";
import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";
import { ALERT_RISK_STATES } from "@/lib/direction/risk";
import { takeoffExceptionsLinkHref } from "@/lib/takeoff/review-link";

import { RiskBadge } from "./RiskBadge";
import { canDecideDirectionAlert, DirectionAlertDecisionActions, DirectionAlertNoteForm, useDirectionAlertDecision } from "./DirectionAlertDecision";

type Props = {
  alerts: DirectionSyntheticAlert[];
};

const STATUS_LABEL = {
  assumed: "Assumée",
  false_positive: "Fausse alerte",
} as const;

const STATUS_VARIANT = {
  assumed: "success",
  false_positive: "neutral",
} as const;

/** Where an alert is reviewed: its latest takeoff job, else the affaire. */
export function directionAlertHref(alert: DirectionSyntheticAlert) {
  const reviewJobId = alert.latestJobId ?? alert.jobId;

  if (reviewJobId) {
    // A latest job read against the list (lot 4): the affaire's items to check in the table of items; others as today.
    return takeoffExceptionsLinkHref({ projectId: alert.projectId, jobId: reviewJobId, versionId: alert.versionId,
      reviewMode: "validation", readsList: Boolean(alert.latestJobId && alert.latestJobReadsList) });
  }

  return `/dashboard/affaires/${alert.projectId}`;
}

/** The direction dashboard's portfolio alerts, four at most, each decided in place. */
export function RiskAlertBanner({ alerts }: Readonly<Props>) {
  const decision = useDirectionAlertDecision();
  const visibleAlerts = useMemo(() => alerts.slice(0, 4), [alerts]);

  if (visibleAlerts.length === 0) {
    return null;
  }

  const count = alerts.length;
  return (
    <RegisterCard
      title="Alertes de portefeuille"
      fact={count > visibleAlerts.length ? `${visibleAlerts.length} sur ${count}` : String(count)}
    >
      <div className="divide-y divide-border-subtle border-t border-border-subtle">
        {visibleAlerts.map((alert) => {
          const editing = decision.editingStatus(alert) !== null;
          const decidable = canDecideDirectionAlert(alert);

          return (
            <article key={alert.alertKey} className="min-w-0 py-4 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
                <div className="min-w-0 flex-1 basis-80">
                  <div className="flex flex-wrap items-center gap-2">
                    <RiskBadge state={ALERT_RISK_STATES[alert.level]} size="sm" />
                    {alert.status !== "to_process" && (
                      <Badge variant={STATUS_VARIANT[alert.status]} size="sm">
                        {STATUS_LABEL[alert.status]}
                      </Badge>
                    )}
                    <span className="text-xs font-medium text-muted-foreground">
                      {alert.projectName}
                    </span>
                  </div>
                  <h3 className="mt-2 text-sm font-semibold text-foreground">
                    {alert.label}
                  </h3>
                  <ul className="mt-1 list-disc space-y-1 pl-6 text-sm text-foreground-secondary marker:text-subtle-foreground">
                    {alert.reasons.map((reason) => (
                      <li key={reason} className="break-words">
                        {reason}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="flex flex-wrap gap-2">
                  {decidable && !editing ? <DirectionAlertDecisionActions alert={alert} decision={decision} tone="outline" /> : null}
                  <Link href={directionAlertHref(alert)} className={buttonVariants({ variant: "outline", size: "sm" })}>
                    Ouvrir la revue
                  </Link>
                </div>
              </div>

              {decidable && editing ? (
                <DirectionAlertNoteForm alert={alert} decision={decision} confirmLabel="Confirmer" className="mt-4 max-w-2xl" />
              ) : null}
            </article>
          );
        })}
      </div>
    </RegisterCard>
  );
}
