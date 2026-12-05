"use client";

import Link from "next/link";
import { useId, useMemo } from "react";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";
import { takeoffExceptionsLinkHref } from "@/lib/takeoff/review-link";

import { canDecideDirectionAlert, DirectionAlertNoteForm, useDirectionAlertDecision } from "./DirectionAlertDecision";

type Props = {
  alerts: DirectionSyntheticAlert[];
};

const LEVEL_VARIANT = {
  info: "info",
  warning: "warning",
  critical: "danger",
} as const;

const STATUS_LABEL = {
  to_process: "À traiter",
  assumed: "Assumée",
  false_positive: "Fausse alerte",
} as const;

const STATUS_VARIANT = {
  to_process: "warning",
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
  const headingId = useId();
  const visibleAlerts = useMemo(() => alerts.slice(0, 4), [alerts]);

  if (visibleAlerts.length === 0) {
    return null;
  }

  return (
    <section
      aria-labelledby={headingId}
      data-slot="card"
      className="min-w-0 rounded-card border border-border bg-surface p-4 shadow-card sm:p-6"
    >
      <div>
        <h2 id={headingId} className="text-base font-semibold text-foreground">
          Alertes de portefeuille
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Les signaux ci-dessous regroupent les dossiers qui demandent un arbitrage clair.
        </p>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {visibleAlerts.map((alert) => {
          const editingStatus = decision.editingStatus(alert);
          const href = directionAlertHref(alert);
          const assumedTriggerKey = `${alert.alertKey}:assumed`;
          const falsePositiveTriggerKey = `${alert.alertKey}:false_positive`;
          const resetTriggerKey = `${alert.alertKey}:to_process`;

          return (
            <article
              key={alert.alertKey}
              className="min-w-0 rounded-control border border-border bg-surface-subtle p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={LEVEL_VARIANT[alert.level]} size="sm">
                      {alert.level === "critical"
                        ? "Critique"
                        : alert.level === "warning"
                          ? "Attention"
                          : "Info"}
                    </Badge>
                    <Badge variant={STATUS_VARIANT[alert.status]} size="sm">
                      {STATUS_LABEL[alert.status]}
                    </Badge>
                    <span className="text-xs font-medium text-muted-foreground">
                      {alert.projectName}
                    </span>
                  </div>

                  <div>
                    <h3 className="text-sm font-semibold text-foreground">
                      {alert.label}
                    </h3>
                    <ul className="mt-2 list-disc space-y-1 pl-6 text-sm text-foreground-secondary marker:text-subtle-foreground">
                      {alert.reasons.map((reason) => (
                        <li key={reason} className="break-words">
                          {reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                <Link href={href} className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Ouvrir la revue
                </Link>
              </div>

              {canDecideDirectionAlert(alert) ? (
                <div className="mt-4 border-t border-border pt-4">
                  {editingStatus ? (
                    <DirectionAlertNoteForm
                      alert={alert}
                      decision={decision}
                      confirmLabel={editingStatus === "assumed" ? "Confirmer l’hypothèse" : "Confirmer la fausse alerte"}
                    />
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        ref={decision.triggerRef(resetTriggerKey)}
                        disabled={decision.isPending}
                        onClick={() => decision.reset(alert, resetTriggerKey)}
                      >
                        Marquer à traiter
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        ref={decision.triggerRef(assumedTriggerKey)}
                        disabled={decision.isPending}
                        onClick={() => decision.open(alert, "assumed", assumedTriggerKey)}
                      >
                        Marquer comme assumée
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        ref={decision.triggerRef(falsePositiveTriggerKey)}
                        disabled={decision.isPending}
                        onClick={() => decision.open(alert, "false_positive", falsePositiveTriggerKey)}
                      >
                        Marquer comme fausse alerte
                      </Button>
                    </div>
                  )}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}
