"use client";

import Link from "next/link";
import { useCallback, useRef } from "react";
import useSWR from "swr";

import { Badge } from "@/components/ui/badge";
import type { BadgeProps } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { EmptyState } from "@/components/layout/empty-state";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { RegisterCard } from "@/components/ui/register-card";
import { formatFileSize } from "@/components/takeoff/PlanFileCard";
import { takeoffReadRetry, useFollowTakeoffActivity, useTakeoffActivityFeed } from "@/components/takeoff/useTakeoffActivityFeed";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { fetchTakeoffActivityCenter } from "@/lib/takeoff/activity-client";
import {
  buildTakeoffContinuitySnapshot,
  type TakeoffContinuitySnapshot,
} from "@/lib/takeoff/continuity";
import type { TakeoffActivityCenterJobRow } from "@/lib/takeoff/types";
import { isTakeoffVisibleJobInFlight } from "@/lib/takeoff/visible-status";
import { CircleHelpIcon, EllipsisIcon, PanelsTopLeftIcon, TriangleAlertIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { takeoffDpgfExceptionsHref } from "@/lib/takeoff/review-href";
import { isIntakeSyncedPlanSet } from "@/lib/takeoff/default-import-plan-set";
import { type AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";
import { AFFAIRE_TAKEOFF_ZONE_ID } from "@/lib/affaires/hub-panels";
import { affaireSectionHref } from "@/lib/affaires/sections";

type PlansMetresCardProps = {
  plans: AffaireHubPlansSummaryData | null;
  projectId: string;
  errorMessage?: string;
  /** Leads to the takeoff's zone on the affaire, where its options and gestures are: nothing is launched from here. */
  onOpenTakeoffZone?: () => void;
  hideLaunchAction?: boolean;
  /** Under the fold of the takeoff's zone: a part of its card, without the state its line says. `saidCause` is the failure
   *  the line already gives. */
  inZone?: { saidCause: string | null } | null;
  /** The card is on view (the hub keeps it mounted in sections that hide it): it reads nothing while it is not. */
  onView?: boolean;
};

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

const FE_STATUS_BADGE: Record<string, BadgeVariant> = {
  queued: "info",
  processing: "info",
  provider_pending: "info",
  completed: "success",
  review_required: "warning",
  action_required: "danger",
};

const TAKEOFF_CONTINUITY_PAGE_SIZE = 50;

function planSetSentence(source: string | null | undefined, count: number) {
  const plans = `${count} plan${count > 1 ? "s" : ""}`;
  return isIntakeSyncedPlanSet(source) ? `${plans} repris du dossier.` : `${plans} disponible${count > 1 ? "s" : ""} pour le métré.`;
}

async function fetchTakeoffContinuityJobs(
  projectId: string,
  planSetId: string | null
): Promise<{ jobs: TakeoffActivityCenterJobRow[]; marker: string | null }> {
  const jobs: TakeoffActivityCenterJobRow[] = [];
  let nextOffset = 0;
  let total = Number.POSITIVE_INFINITY;
  // The first page's marker, read before every page: a change made while the pages are read moves the next marker.
  let marker: string | null | undefined;

  while (nextOffset < total) {
    const response = await fetchTakeoffActivityCenter(projectId, {
      planSetId,
      limit: TAKEOFF_CONTINUITY_PAGE_SIZE,
      offset: nextOffset,
    });

    jobs.push(...response.jobs);
    total = response.pagination.total;
    if (marker === undefined) marker = response.activityMarker ?? null;

    if (response.jobs.length === 0) {
      break;
    }

    nextOffset += response.jobs.length;
  }

  return { jobs, marker: marker ?? null };
}

export function PlansMetresCard({
  plans,
  projectId,
  errorMessage,
  onOpenTakeoffZone,
  hideLaunchAction = false,
  inZone = null,
  onView = true,
}: PlansMetresCardProps) {
  const continuityPlanSetId =
    plans?.latestJob !== null && plans?.latestJob !== undefined
      ? (plans.latestJob.planSetId ?? plans.defaultPlanSetId ?? null)
      : (plans?.defaultPlanSetId ?? null);
  const latestJobId = plans?.latestJob?.jobId ?? null;
  const hasPlans = (plans?.planSetCount ?? 0) > 0;
  const { data: continuity, error: continuityError, mutate, isValidating } = useSWR(
    hasPlans ? ["plans-metres-continuity", projectId, continuityPlanSetId] : null,
    () => fetchTakeoffContinuityJobs(projectId, continuityPlanSetId),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: true,
      keepPreviousData: true,
      ...takeoffReadRetry,
    }
  );
  const continuityJobs = continuity?.jobs;
  // Read again when the affaire's takeoff moved, once its plans are no longer being read (a run is followed by the
  // zone; this card catches up at its end, at the first check that finds nothing read), and on a return to the tab
  // after 5 minutes. Never on a timer of its own.
  const user = useOptionalUserContext();
  const activity = useTakeoffActivityFeed({ tenantId: user?.tenantId ?? null, userId: user?.profile?.id ?? null, projectId,
    enabled: hasPlans });
  const reread = useCallback(() => { void mutate(); }, [mutate]);
  useFollowTakeoffActivity({ state: activity, marker: continuity ? continuity.marker : undefined, refresh: reread,
    busy: isValidating, enabled: hasPlans, hold: activity?.pace === "reading" || !onView, failed: continuityError !== undefined });
  const continuitySnapshot: TakeoffContinuitySnapshot | null = continuityJobs
    ? buildTakeoffContinuitySnapshot({
        jobs: continuityJobs,
        latestJobId,
      })
    : null;
  // Named after the latest analysis's resume decision (lib/takeoff/continuity.ts).
  const continuityActionLabel = continuitySnapshot?.actionLabel ?? null;

  // A closing menu gives the focus back to its trigger: after « État du métré », the takeoff's zone keeps it.
  const takeoffZoneChosen = useRef(false);

  if (errorMessage) {
    return <RegisterCard title="Plans et métrés"><Alert variant="warning">{errorMessage}</Alert></RegisterCard>;
  }

  if (!plans || plans.planSetCount === 0) {
    return (
      <RegisterCard title="Plans et métrés">
        <EmptyState variant="plain" headingLevel={3} icon={<PanelsTopLeftIcon aria-hidden="true" />}
          title="Aucun plan" description="Importez des plans PDF pour lancer le métré."
          action={<Link href={`/dashboard/affaires/${projectId}/plans`} className={buttonVariants({ variant: "outline" })}>Ajouter les plans</Link>} />
      </RegisterCard>
    );
  }

  const { latestJob } = plans;
  const badgeVariant = latestJob
    ? FE_STATUS_BADGE[latestJob.status] ?? ("neutral" as BadgeVariant)
    : null;

  const isCompletedState =
    latestJob !== null &&
    (latestJob.status === "completed" || latestJob.status === "review_required");
  const canReview =
    latestJob !== null &&
    (latestJob.status === "completed" || latestJob.status === "review_required");
  const needsAction = latestJob?.status === "action_required";
  const isQueuedOrProcessing = isTakeoffVisibleJobInFlight(latestJob?.status);

  const coverageAvailable =
    plans.coveragePercent !== null && plans.exceptionCount !== null;

  const { coveragePercent, exceptionCount } = plans;
  const summarySegments: string[] = [];
  if (plans.openQuestionsCount > 0) {
    summarySegments.push(
      `${plans.openQuestionsCount} point${plans.openQuestionsCount !== 1 ? "s" : ""} à traiter`
    );
  }
  if (isCompletedState && coveragePercent !== null && exceptionCount !== null) {
    if (coveragePercent > 0) {
      summarySegments.push(`${coveragePercent} % des postes couverts`);
    }
    if (exceptionCount > 0) {
      summarySegments.push(
        `${exceptionCount} écart${exceptionCount !== 1 ? "s" : ""} majeur${exceptionCount !== 1 ? "s" : ""}`
      );
    }
  }

  const showRegister = plans.openQuestionsCount > 0;

  const cause = needsAction && plans.failureReasonLabel && !inZone?.saidCause?.includes(plans.failureReasonLabel) ? plans.failureReasonLabel : null;
  const fact = `${plans.planSetCount} jeu${plans.planSetCount !== 1 ? "x" : ""} · ${plans.planFileCount} fichier${plans.planFileCount !== 1 ? "s" : ""} · ${formatFileSize(plans.totalSizeBytes)}`;

  const content = (
    <div className="space-y-4 text-sm">
      <div className="space-y-2">
        <p>{planSetSentence(plans.defaultPlanSetSource, plans.defaultPlanSetFileCount ?? plans.planFileCount)}</p>
        {latestJob && badgeVariant && (!inZone || cause) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {inZone ? null : <Badge variant={badgeVariant}>{latestJob.label}</Badge>}
            {cause ? <span className="text-muted-foreground">{cause}</span> : null}
          </div>
        )}
        {isCompletedState && !coverageAvailable && summarySegments.length === 0 && (
          <p className="text-muted-foreground" aria-live="polite">Couverture indisponible</p>
        )}
        {summarySegments.length > 0 && (
          <p className="flex items-center gap-2 text-muted-foreground" aria-live="polite">
            {exceptionCount !== null && exceptionCount > 0 ? <TriangleAlertIcon aria-hidden="true" className="size-4 shrink-0 text-warning" /> : null}
            <span>{summarySegments.join(" · ")}</span>
          </p>
        )}
      </div>

      {continuitySnapshot && (
        <div className="space-y-2 border-t border-border-subtle pt-4">
          <p className="font-medium">{continuitySnapshot.title}</p>
          <p className="text-muted-foreground">{continuitySnapshot.description}</p>
          <p>
            {continuitySnapshot.acquiredCount} acquis · {continuitySnapshot.waitingCount} en attente · {continuitySnapshot.actionRequiredCount} à corriger
          </p>
          <ol className="divide-y divide-border-subtle">
            {continuitySnapshot.history.map((entry) => (
              <li key={entry.jobId} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                <span className="typo-data">{entry.versionLabel}</span>
                <span>{entry.statusLabel}</span>
                {entry.carriedOverFrom ? <span className="text-muted-foreground">Repris de {entry.carriedOverFrom}</span> : null}
              </li>
            ))}
          </ol>
          {continuityActionLabel ? (
            <Link href={`/dashboard/affaires/${projectId}/takeoff`} className={buttonVariants({ variant: "outline" })}>
              {continuityActionLabel}
            </Link>
          ) : null}
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-t border-border-subtle pt-4">
        <Link href={`/dashboard/affaires/${projectId}/plans`} className={buttonVariants({ variant: "outline" })}>
          {needsAction && !hideLaunchAction ? "Vérifier les plans" : "Voir les plans"}
        </Link>
        {canReview ? (
          <Link href={takeoffDpgfExceptionsHref({ projectId, jobId: latestJob.jobId, versionId: latestJob.reviewVersionId })}
            className={buttonVariants({ variant: "outline" })}>
            {/* The zone's fold already names its own review « Revoir l’analyse »: this one opens on the DPGF's gaps. */}
            {inZone ? "Revoir les écarts DPGF" : "Revoir l’analyse"}
          </Link>
        ) : null}
        {isQueuedOrProcessing && !inZone ? (
          <Link href={`/dashboard/affaires/${projectId}/takeoff`} className={buttonVariants({ variant: "outline" })}>
            Suivre l’analyse
          </Link>
        ) : null}
        {showRegister || onOpenTakeoffZone ? (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" aria-label="Plus · Plans et métrés" />}>
              <EllipsisIcon aria-hidden="true" />Plus
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-52" finalFocus={() => {
              if (!takeoffZoneChosen.current) return true;
              takeoffZoneChosen.current = false;
              return document.getElementById(AFFAIRE_TAKEOFF_ZONE_ID);
            }}>
              {/* A way to the takeoff's zone, never a launch: it stays when the hub's hero holds the next step. */}
              {onOpenTakeoffZone ? (
                <DropdownMenuItem onSelect={() => { takeoffZoneChosen.current = true; onOpenTakeoffZone(); }}>
                  <PanelsTopLeftIcon aria-hidden="true" />État du métré
                </DropdownMenuItem>
              ) : null}
              {showRegister ? (
                <DropdownMenuItem render={<Link href={affaireSectionHref(projectId, "register")} />}>
                  <CircleHelpIcon aria-hidden="true" />Ouvrir le registre
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </div>
  );

  if (inZone) return (
    <div role="group" aria-labelledby="affaire-plans-title" className="border-t border-border-subtle pt-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id="affaire-plans-title" className="text-md font-semibold text-foreground">Plans et métrés</h3>
        <span className="typo-meta">{fact}</span>
      </div>
      {content}
    </div>
  );
  return <RegisterCard title="Plans et métrés" fact={fact}>{content}</RegisterCard>;
}
