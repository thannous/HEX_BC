"use client";

import Link from "next/link";
import { useCallback } from "react";
import useSWR from "swr";

import { Badge } from "@/components/ui/badge";
import type { BadgeProps } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { CircleHelpIcon, PanelsTopLeftIcon, TriangleAlertIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { takeoffDpgfExceptionsHref } from "@/lib/takeoff/review-href";
import { isIntakeSyncedPlanSet } from "@/lib/takeoff/default-import-plan-set";
import { type AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";
import { affaireSectionHref } from "@/lib/affaires/sections";

type PlansMetresCardProps = {
  plans: AffaireHubPlansSummaryData | null;
  projectId: string;
  errorMessage?: string;
  /** Leads to the takeoff's zone on the affaire, where its options and gestures are: nothing is launched from here. */
  onOpenTakeoffZone?: () => void;
  hideLaunchAction?: boolean;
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
function WarningIcon() {
  return (
    <TriangleAlertIcon aria-hidden="true" className="inline-block shrink-0" size={14} />
  );
}

function QuestionIcon() {
  return (
    <CircleHelpIcon aria-hidden="true" className="inline-block shrink-0" size={14} />
  );
}

function getPlanSetContextCopy(input: {
  source: string | null | undefined;
  fileCount: number;
}) {
  if (isIntakeSyncedPlanSet(input.source)) {
    return {
      badge: "Synchronise depuis le dossier",
      summary: `${input.fileCount} plan${input.fileCount > 1 ? "s" : ""} confirme${input.fileCount > 1 ? "s" : ""} repris depuis l'intake affaire.`,
      detail: "Aucun reupload n'est nécessaire pour lancer le métré sur ces plans.",
    };
  }

  return {
    badge: null,
    summary: `${input.fileCount} plan${input.fileCount > 1 ? "s" : ""} disponible${input.fileCount > 1 ? "s" : ""} pour le métré.`,
    detail: "Vérifiez le jeu de plans retenu avant de lancer l'analyse.",
  };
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

  if (errorMessage) {
    return (
      <section data-slot="card" className="rounded-card border border-border bg-surface shadow-card p-card">
        <h2 className="mb-4 text-sm font-semibold text-foreground">
          Plans, preuves & exceptions
        </h2>
        <Alert variant="warning">
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      </section>
    );
  }

  if (!plans || plans.planSetCount === 0) {
    return (
      <section data-slot="card" className="rounded-card border border-border bg-surface shadow-card p-card">
        <h2 className="mb-4 text-sm font-semibold text-foreground">
          Plans, preuves & exceptions
        </h2>
        <div className="animate-fade-in flex flex-col items-center justify-center rounded-card border border-dashed border-border bg-surface-subtle/70 px-6 py-12 text-center">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-surface text-subtle-foreground shadow-sm ring-1 ring-border">
            <PanelsTopLeftIcon strokeWidth="1.5" aria-hidden="true" size={26} />
          </div>
          <h3 className="text-base font-semibold text-foreground">
            Importez vos plans pour lancer l&apos;analyse
          </h3>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            Les plans PDF permettent d&apos;extraire automatiquement les métrés, de les comparer au DPGF et de détecter les écarts.
          </p>
          <div className="mt-6 flex items-center gap-4">
            <Link
              href={`/dashboard/affaires/${projectId}/plans`}
              className={buttonVariants({ variant: "primary", size: "md" })}
            >
              Ajouter les plans
            </Link>
          </div>
        </div>
      </section>
    );
  }

  const { latestJob } = plans;
  const planSetContext = getPlanSetContextCopy({
    source: plans.defaultPlanSetSource,
    fileCount: plans.defaultPlanSetFileCount ?? plans.planFileCount,
  });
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
      `${plans.openQuestionsCount} point${plans.openQuestionsCount !== 1 ? "s" : ""} registre ouvert${plans.openQuestionsCount !== 1 ? "s" : ""}`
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

  return (
    <section data-slot="card" className="rounded-card border border-border bg-surface shadow-card p-card">
      <div className="mb-4 flex items-start justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">
          Plans, preuves & exceptions
        </h2>
        <span className="rounded-full bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">
          {plans.planSetCount} jeu{plans.planSetCount !== 1 ? "x" : ""}
        </span>
      </div>

      <p className="text-sm text-muted-foreground">
        {plans.planFileCount} fichier{plans.planFileCount !== 1 ? "s" : ""}{" "}
        &middot; {formatFileSize(plans.totalSizeBytes)}
      </p>

      <div className="mt-4 rounded-control border border-border bg-surface-subtle/70 px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          {planSetContext.badge ? (
            <Badge variant="info">
              {planSetContext.badge}
            </Badge>
          ) : null}
          <p className="text-sm font-medium text-foreground">
            {planSetContext.summary}
          </p>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {planSetContext.detail}
        </p>
      </div>

      {latestJob && badgeVariant && (
        <div className="mt-4 rounded-control border border-border px-4 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={badgeVariant}>
              {latestJob.label}
            </Badge>
          </div>
          {needsAction && plans.failureReasonLabel && (
            <p className="mt-1 text-xs text-muted-foreground">
              {plans.failureReasonLabel}
            </p>
          )}
        </div>
      )}

      {continuitySnapshot && (
        <div className="mt-4 rounded-control border border-border bg-surface-subtle/70 px-4 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium text-foreground">
              {continuitySnapshot.title}
            </p>
          </div>

          <p className="mt-1 text-xs leading-reading text-muted-foreground">
            {continuitySnapshot.description}
          </p>

          <div className="mt-4 flex flex-wrap gap-2 text-xs">
            <Badge variant="success">
              {continuitySnapshot.acquiredCount} acquis
            </Badge>
            <Badge variant="info">
              {continuitySnapshot.waitingCount} en attente
            </Badge>
            <Badge variant="warning">
              {continuitySnapshot.actionRequiredCount} à corriger
            </Badge>
          </div>

          <ol className="mt-4 space-y-2">
            {continuitySnapshot.history.map((entry) => (
              <li
                key={entry.jobId}
                className="rounded-control border border-border bg-surface px-4 py-2"
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-xs font-semibold uppercase tracking-widest text-subtle-foreground">
                    {entry.versionLabel}
                  </span>
                  <span className="text-sm text-foreground-secondary">
                    {entry.statusLabel}
                  </span>
                </div>
                {entry.carriedOverFrom ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Carry-over depuis {entry.carriedOverFrom}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>

          {continuityActionLabel ? (
            <div className="mt-4">
              <Link
                href={`/dashboard/affaires/${projectId}/takeoff`}
                className={cn(buttonVariants({ variant: "outline", size: "md" }))}
              >
                {continuityActionLabel}
              </Link>
            </div>
          ) : null}
        </div>
      )}

      {isCompletedState && !coverageAvailable && summarySegments.length === 0 && (
        <p
          className="mt-2 text-xs text-muted-foreground italic"
          aria-live="polite"
        >
          Couverture indisponible
        </p>
      )}
      {summarySegments.length > 0 && (
        <p
          className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
          aria-live="polite"
        >
          {exceptionCount !== null && exceptionCount > 0 && (
            <span className="inline-flex items-center gap-1 text-warning">
              <WarningIcon />
            </span>
          )}
          {plans.openQuestionsCount > 0 && (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <QuestionIcon />
            </span>
          )}
          <span>{summarySegments.join(" — ")}</span>
        </p>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <Link
          href={`/dashboard/affaires/${projectId}/plans`}
          className={cn(buttonVariants({ variant: "outline", size: "md" }))}
        >
          Voir les plans
        </Link>
        {canReview ? (
          <Link
            href={takeoffDpgfExceptionsHref({ projectId, jobId: latestJob.jobId, versionId: latestJob.reviewVersionId })}
            className={cn(buttonVariants({ variant: "outline", size: "md" }))}
          >
            Revoir l&apos;analyse
          </Link>
        ) : null}
        {plans.openQuestionsCount > 0 ? (
          <Link
            href={affaireSectionHref(projectId, "register")}
            className={cn(buttonVariants({ variant: "outline", size: "md" }))}
          >
            Ouvrir le registre
          </Link>
        ) : null}
        {needsAction && !hideLaunchAction ? (
          <Link
            href={`/dashboard/affaires/${projectId}/plans`}
            className={cn(buttonVariants({ variant: "outline", size: "md" }))}
          >
            Vérifier les plans
          </Link>
        ) : null}
        {isQueuedOrProcessing ? (
          <Link
            href={`/dashboard/affaires/${projectId}/takeoff`}
            className={cn(buttonVariants({ variant: "outline", size: "md" }))}
          >
            Suivre l&apos;analyse
          </Link>
        ) : null}
        {/* A way to the takeoff's zone, never a launch: it stays when the hub's hero holds the next step. */}
        {onOpenTakeoffZone ? (
          <button
            type="button"
            onClick={onOpenTakeoffZone}
            className={cn(buttonVariants({ variant: "outline", size: "md" }))}
          >
            État du métré
          </button>
        ) : null}
      </div>
    </section>
  );
}
