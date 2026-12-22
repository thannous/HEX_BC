"use client";

import { ChevronDown } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Fragment, useContext, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { TakeoffPlanLocationDialog } from "@/components/takeoff/TakeoffPlanLocationDialog";
import { TakeoffReasonText } from "@/components/takeoff/TakeoffReasonText";
import { Disclosure } from "@/components/ui/disclosure";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import { Button, buttonVariants } from "@/components/ui/button";
import { planReadingHref } from "@/lib/affaires/hub-panels";
import { cancelTakeoffJob, isTakeoffApiError, resubmitTakeoffJob } from "@/lib/takeoff/client";
import { formatTakeoffCompletionDate } from "@/lib/takeoff/completion-outcome";
import { HAND_ANALYSIS_INTENT } from "@/lib/takeoff/hand-analysis-contracts";
import type { TakeoffRequestUnitView } from "@/lib/takeoff/launch-request-coverage";
import { recoveryLabel } from "@/lib/takeoff/reading-recovery";
import { describeTakeoffResume } from "@/lib/takeoff/operator-state";
import { PLAN_REVIEW_RETURN_JOB, planReviewHref } from "@/lib/takeoff/plan-review-navigation";
import {
  describeTakeoffRequestActivityCoverage,
  describeTakeoffRequestOrigin,
  describeTakeoffRequestPages,
  describeTakeoffRequestUnitState,
} from "@/lib/takeoff/request-activity";
import type {
  TakeoffRequestActivity as Activity,
  TakeoffRequestActivityJob,
  TakeoffRequestActivityResponse,
} from "@/lib/takeoff/request-activity-contracts";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import { describeTakeoffJobFailure } from "@/lib/takeoff/visible-status";
import { cn } from "@/lib/utils";

import { launchProfileAction } from "@/lib/takeoff/launch-profile";
import { TakeoffAssumeControls } from "./TakeoffAssumeControls";
import { TakeoffZoneShown } from "./takeoff-zone-shown";
import { FOCUS_TARGET, TakeoffAnalysisOverview } from "./TakeoffAnalysisOverview";
import { describeTakeoffRequestState, takeoffHistoryReadings } from "./TakeoffAnalysisOverviewReadings";
import type { TakeoffRequestHistory } from "./TakeoffRequestActivityHistory";
import { afterRouteFocus } from "./return-focus";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";

import "./takeoff-request-activity.css";

const TakeoffItemSendDialog = dynamic(
  () => import("@/components/takeoff/item-send/TakeoffItemSendDialog").then((module) => module.TakeoffItemSendDialog),
  { ssr: false },
);

const clock = new Intl.DateTimeFormat("fr-FR", { timeStyle: "medium", timeZone: "Europe/Paris" });
const formatClock = (value: string) => clock.format(new Date(value));

/** A plan's state as the sign before its word: read, still to come back to, failed; waiting has none. */
const UNIT_SIGNS: Record<TakeoffRequestUnitView["state"], StateSignKind | null> = {
  queued: null, running: "proposed", succeeded: "validated", failed: "blocking", canceled: null, not_started: null,
};

function describeDates(request: Activity) {
  const parts = [`demandée le ${formatTakeoffCompletionDate(request.createdAt)}`];
  if (request.closedAt) parts.push(`terminée le ${formatTakeoffCompletionDate(request.closedAt)}`);
  return parts.join(", ");
}

type LocationTarget = { setId: string; fileId: string; name: string };
type Command = { jobId: string; kind: "resubmit" | "cancel" };
type SendTarget = { jobId: string; name: string; redistribution?: boolean };

/**
 * Whether a read says this member sends a plan read against the list at all: a plan of such a request, read to its end and
 * not sent, is sendable exactly when the member writes the affaire's list (the rule `canSendItems` applies). Null when the
 * read holds no such plan.
 */
function takeoffItemSendRight(read: TakeoffRequestActivityResponse): boolean | null {
  for (const request of [read.current, ...read.history]) {
    if (request?.order !== "item_list") continue;
    for (const job of request.jobs) {
      const unit = request.units?.units.find((candidate) => candidate.jobId === job.jobId);
      if (unit?.state === "succeeded" && !job.applied && job.estimateVersionId === null) return job.canSendItems;
    }
  }
  return null;
}

/**
 * The plans of one request, in the recorded order: each one's state, its last transition, why it stopped and what the
 * member may do (by the one resume policy), « Revoir [plan] » as soon as it is read, and its building and level.
 */
function RequestUnits({ projectId, request, onLocate, onCommand, onSendItems, pending }: {
  projectId: string;
  request: Activity;
  onLocate: (target: LocationTarget) => void;
  onCommand: (command: Command) => void;
  /** A plan read against the list of items: the send of its retained items (lot 4). */
  onSendItems: (target: SendTarget) => void;
  pending: Command | null;
}) {
  const rowsId = useId();
  const [openDetails, setOpenDetails] = useState<ReadonlySet<string>>(new Set());
  const units = request.units;
  const route = useSearchParams();
  const embedded = route?.get("view") === "takeoff" && route.get("metreDetails") === "1";
  const returnQuery = embedded ? route.toString() : "";
  const returnedPlan = embedded ? route.get(PLAN_REVIEW_RETURN_JOB) : null;
  const returnedLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (!returnedPlan || !returnedLink.current) return;
    return afterRouteFocus("#dashboard-main-content, #metre", (focusOnLanding) => {
      if (focusOnLanding) returnedLink.current?.focus();
    });
  }, [returnedPlan, units?.units]);
  if (!units) return null;
  const jobs = new Map(request.jobs.map((job) => [job.jobId, job]));
  const grouped = units.format === "grouped";
  // A plan opened for measuring by hand was never read: it is said open, never « lu » nor empty of lines.
  const hand = request.intent === HAND_ANALYSIS_INTENT;

  return (
    <RegisterTableScroll label={grouped ? "Liste de l’analyse groupée" : "Liste des plans de l’analyse"} className="register-table-frame takeoff-request-units">
      {/* The register's table: one line per plan, the plan's name whole (a long one wraps rather than hide in a title),
          the state as a sign and its word (and, for a plan that stopped, why), the date in mono and the row's gestures as
          quiet buttons. The row's header is the plan's name alone; the plans of a grouped reading list on a line under it. */}
      <table className="register-table" data-register="synthese" aria-label={grouped ? "Analyse groupée" : "Plans de l’analyse"}>
        <thead>
          <tr>
            <th scope="col" data-sticky="start">Plan</th>
            <th scope="col">Pages</th>
            <th scope="col">État</th>
            <th scope="col">Date</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {units.units.map((unit) => {
            const job: TakeoffRequestActivityJob | null = jobs.get(unit.jobId) ?? null;
            const name = unit.name;
            const failure = unit.state === "failed" || ((unit.state === "canceled" || unit.state === "not_started") && unit.reasonCode)
              ? job?.failureMessage ?? describeTakeoffJobFailure(job?.errorCode ?? unit.reasonCode) : null;
            const recoverable = !grouped && unit.planFileId && job?.recovery;
            const resume = !recoverable && job?.resume ? describeTakeoffResume(job.resume) : null;
            const reviewable = unit.reviewable && job !== null;
            const busy = pending?.jobId === unit.jobId;
            const sign = UNIT_SIGNS[unit.state];
            // Why a plan stopped is said in its row; what more there is to know (a retry, the resume decision) opens.
            const notes = [
              unit.state === "queued" && unit.retryAt ? `Nouvelle tentative à partir du ${formatTakeoffCompletionDate(unit.retryAt)}.` : null,
              !hand && unit.state === "succeeded" && job && !job.applied && job.itemCount === 0
                ? "La lecture n’a retenu aucune ligne : la revue reste consultable, rien n’est à envoyer au devis." : null,
              resume,
            ].filter((note): note is string => Boolean(note));
            const detailId = `${rowsId}-${unit.key}`;
            const detailOpen = openDetails.has(unit.key);
            return (
              <Fragment key={unit.key}>
              <tr data-testid="takeoff-request-unit" data-state={unit.state}>
                <th scope="row" data-sticky="start" className="takeoff-request-unit-plan">
                  <span className="font-medium text-foreground [overflow-wrap:anywhere]">
                    {grouped ? `Analyse groupée de ${request.groupedPlans.length} plan${request.groupedPlans.length > 1 ? "s" : ""}` : name}
                  </span>
                </th>
                <td className="typo-data text-muted-foreground">{grouped ? "—" : describeTakeoffRequestPages(unit.pages)}</td>
                <td className="takeoff-request-unit-state">
                  <span className="inline-flex items-center gap-2">
                    {sign ? <StateSign kind={sign} /> : null}
                    {unit.state === "running" && job?.stage ? job.stage : describeTakeoffRequestUnitState(unit, job, hand)}
                    {/* Why the plan stopped, on the line of its signed state, read without pressing anything. */}
                    {failure ? <span className="takeoff-request-unit-reason">{job?.stage && unit.state === "failed" && `${job.stage} · `}{failure}</span> : null}
                    {notes.length > 0 ? (
                      <Button type="button" variant="ghost" size="xs" className="pointer-coarse:h-11"
                        aria-expanded={detailOpen} aria-controls={detailId} aria-label={`Détail de l’état de ${name}`}
                        onClick={() => setOpenDetails((current) => {
                          const next = new Set(current);
                          if (next.has(unit.key)) next.delete(unit.key); else next.add(unit.key);
                          return next;
                        })}>
                        Détail
                        <ChevronDown aria-hidden="true"
                          className={cn("motion-safe:transition-transform motion-safe:duration-120", detailOpen && "rotate-180")} />
                      </Button>
                    ) : null}
                  </span>
                </td>
                <td className="typo-data text-muted-foreground">
                  {/* The analysis's own last transition (created, started, ended), never a renewal of its lease. */}
                  {job?.lastTransitionAt ? (
                    <time dateTime={job.lastTransitionAt}>{formatTakeoffCompletionDate(job.lastTransitionAt)}</time>
                  ) : "—"}
                </td>
                <td>
                  <div className="flex items-center justify-end gap-1">
                    {reviewable ? (
                      <Link href={embedded && !grouped && request.order === "item_list" ? planReviewHref({ projectId, jobId: unit.jobId,
                        versionId: job.estimateVersionId, selectionKey: `request:${request.id}`, returnQuery })
                        : takeoffReviewHref({ projectId, jobId: unit.jobId, versionId: job.estimateVersionId })}
                        ref={returnedPlan === unit.jobId ? returnedLink : undefined}
                        aria-label={grouped ? undefined : `Revoir ${name}`}
                        className={buttonVariants({ variant: "ghost", size: "sm", className: "pointer-coarse:h-11" })}>
                        {grouped ? "Ouvrir la revue" : "Revoir"}
                      </Link>
                    ) : null}
                    {!grouped && unit.planFileId && job?.planSetId ? (
                      <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" aria-label={`Bâtiment et niveau de ${name}`}
                        onClick={() => onLocate({ setId: job.planSetId!, fileId: unit.planFileId!, name })}>
                        Bâtiment et niveau
                      </Button>
                    ) : null}
                    {/* A plan read against the list of items is sent item by item, from its own screen; today's formats
                        keep today's send, from their review. */}
                    {!grouped && job?.canSendItems ? (
                      <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11"
                        aria-label={`Envoyer ce plan au devis : « ${name} »`} onClick={() => onSendItems({ jobId: unit.jobId, name })}>
                        Envoyer ce plan au devis
                      </Button>
                    ) : null}
                    {!grouped && job?.canRedistributeItems ? (
                      <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11"
                        aria-label={`Redistribuer les apports de « ${name} »`}
                        onClick={() => onSendItems({ jobId: unit.jobId, name, redistribution: true })}>
                        Redistribuer
                      </Button>
                    ) : null}
                    {/* Named by the words they show, then their plan, while they run too. */}
                    {recoverable && (
                      <Link className={buttonVariants({ variant: "outline", size: "sm" })} prefetch={false}
                        href={planReadingHref(projectId, unit.jobId, true)}>
                        {recoveryLabel(recoverable)}
                      </Link>
                    )}
                    {job?.canResubmit ? (
                      <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" disabled={pending !== null}
                        aria-label={busy && pending?.kind === "resubmit" ? `Nouvelle soumission de ${name}` : `Soumettre à nouveau ${name}`}
                        onClick={() => onCommand({ jobId: unit.jobId, kind: "resubmit" })}>
                        {busy && pending?.kind === "resubmit" ? "Nouvelle soumission…" : "Soumettre à nouveau"}
                      </Button>
                    ) : null}
                    {job?.canCancel ? (
                      <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" disabled={pending !== null}
                        aria-label={busy && pending?.kind === "cancel" ? `Annulation de l’analyse de ${name}` : `Annuler l’analyse de ${name}`}
                        onClick={() => onCommand({ jobId: unit.jobId, kind: "cancel" })}>
                        {busy && pending?.kind === "cancel" ? "Annulation…" : "Annuler"}
                      </Button>
                    ) : null}
                  </div>
                </td>
              </tr>
              {grouped && request.groupedPlans.length > 0 ? (
                <tr data-testid="takeoff-request-unit-plans" className="takeoff-request-unit-detail">
                  <td colSpan={5}>
                    <ul className="space-y-1 text-sm text-foreground" aria-label="Plans de l’analyse groupée">
                      {request.groupedPlans.map((plan, index) => (
                        <li key={plan.planFileId ?? `${index}:${plan.name}`} className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                            {plan.name}
                            <span className="typo-data text-muted-foreground"> · {describeTakeoffRequestPages(plan.pages)}</span>
                          </span>
                          {plan.planFileId && job?.planSetId ? (
                            <Button type="button" variant="ghost" size="xs" className="pointer-coarse:h-11"
                              aria-label={`Bâtiment et niveau de ${plan.name}`}
                              onClick={() => onLocate({ setId: job.planSetId!, fileId: plan.planFileId!, name: plan.name })}>
                              Bâtiment et niveau
                            </Button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ) : null}
              {notes.length > 0 ? (
                <tr id={detailId} hidden={!detailOpen} data-testid="takeoff-request-unit-detail" className="takeoff-request-unit-detail">
                  <td colSpan={5}>
                    {notes.map((note) => <p key={note} className="m-0">{note}</p>)}
                  </td>
                </tr>
              ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </RegisterTableScroll>
  );
}

const OMITTED: Record<Activity["plansOmitted"][number]["reason"], string> = {
  alternate: "autre indice retenu", identical_copy: "copie identique", unsupported_format: "format non lu",
  not_requested: "lu par une analyse précédente",
  not_selected: "non lu dans cette demande",
};

/** The plans left out of an analysis listed whole, without folding, up to this many. */
const OMITTED_SHOWN = 8;

function OmittedPlans({ label, plans }: { label: string; plans: Activity["plansOmitted"] }) {
  return (
    <ul className="space-y-1" aria-label={label}>
      {plans.map((plan) => (
        <li key={`${plan.name}:${plan.reason}`} className="[overflow-wrap:anywhere]">
          {`« ${plan.name} »`} <span className="whitespace-nowrap">({OMITTED[plan.reason]})</span>
        </li>
      ))}
    </ul>
  );
}

/** What the request's units cannot say: its reason, its gesture, the plans set aside and the dossier's changes since. */
function RequestNotes({ projectId, request, onChanged }: { projectId: string; request: Activity; onChanged: () => void }) {
  const action = request.action;
  const changed = request.dossierChanged;
  const assumes = Boolean(action && (action.kind === "take_on" || action.kind === "resume") && action.label);
  const waitingReason = assumes && launchProfileAction(request.reason?.code) ? request.reason : null;
  const reason = waitingReason ? null : request.reason?.message;

  return (
    <>
      {reason ? <p className="text-sm text-foreground-secondary"><TakeoffReasonText message={reason} />
        {request.reason?.code === "ITEM_LIST_TO_PREPARE" && <> <Link className="underline"
          href={`/dashboard/affaires/${projectId}/takeoff?postes=liste#postes-a-mesurer`}>Préparer la liste des postes</Link></>}
      </p> : null}
      {action && (action.kind === "take_on" || action.kind === "resume") && action.label ? (
        <TakeoffAssumeControls key={`${request.id}:${action.mandateRevision}`} projectId={projectId} requestId={request.id}
          revision={action.mandateRevision} action={action.kind} label={action.label} busyLabel="Enregistrement…" onChanged={onChanged}
          waitingReason={waitingReason ?? undefined} />
      ) : action?.kind === "open_mac" ? (
        <p className="text-sm text-muted-foreground">Ouvrez MergeOne sur le Mac connecté pour reprendre ce métré avec votre forfait.</p>
      ) : null}
      {request.units?.unknownCalls ? (
        <p className="text-sm text-warning">
          Consommation indéterminée : {request.units.unknownCalls} appel{request.units.unknownCalls > 1 ? "s" : ""} envoyé
          {request.units.unknownCalls > 1 ? "s" : ""} sans réponse. Aucune nouvelle dépense n’est engagée pour {request.units.unknownCalls > 1 ? "eux" : "lui"}.
        </p>
      ) : null}
      {request.plansOmitted.length > 0 ? (
        // Each with why, on screen, its name whole; past eight, the others wait behind their count.
        <div className="space-y-1 text-sm text-muted-foreground">
          <p className="font-medium text-foreground-secondary">
            Plans écartés de cette analyse <span className="typo-meta">{request.plansOmitted.length}</span>
          </p>
          <OmittedPlans label="Plans écartés de cette analyse" plans={request.plansOmitted.slice(0, OMITTED_SHOWN)} />
          {request.plansOmitted.length > OMITTED_SHOWN ? (
            <Disclosure label="Autres plans écartés" count={request.plansOmitted.length - OMITTED_SHOWN}>
              <OmittedPlans label="Autres plans écartés de cette analyse" plans={request.plansOmitted.slice(OMITTED_SHOWN)} />
            </Disclosure>
          ) : null}
        </div>
      ) : null}
      {changed ? (
        <div className="rounded-card border border-warning-border bg-warning-light p-4 text-sm text-foreground-secondary" data-testid="takeoff-request-dossier-changed">
          <p className="font-medium text-foreground">Dossier modifié depuis cette analyse</p>
          {changed.added.length ? <p>Plans ajoutés, non mesurés : {changed.added.map((plan) => `« ${plan.name} »`).join(", ")}.</p> : null}
          {changed.replaced.length ? <p>Plans remplacés : {changed.replaced.map((plan) => `« ${plan.name} »`).join(", ")}.</p> : null}
          {changed.removed.length ? <p>Plans retirés : {changed.removed.map((plan) => `« ${plan.name} »`).join(", ")}.</p> : null}
          <p className="text-xs text-muted-foreground">Rien n’est relu de lui-même : une nouvelle analyse se lance depuis les options du métré.</p>
        </div>
      ) : null}
    </>
  );
}

type Props = {
  projectId: string;
  viewerKey: string;
  /** The page's one poll of the latest execution (or of the request a link names). */
  live: {
    /** This view's own answer. */
    data: TakeoffRequestActivityResponse | undefined;
    /** The previous view's answer while this view's is awaited (useTakeoffRequestActivity): shown in place, busy. */
    kept?: TakeoffRequestActivityResponse;
    error: unknown;
    isLoading: boolean;
    /** The member may not read this affaire's takeoff any more: nothing earlier is shown. */
    refused: boolean;
    refreshMs: number;
    /** The last check of the affaire's takeoff that found this answer current, when later than its read. */
    checkedAt?: string | null;
    refresh: () => void;
  };
  /** The request a link names (?request=), or the analysis whose request it opens (?job=). */
  linked: { view: "request" | "job"; target: string } | null;
  onShowLatest: () => void;
  /** After a member's action: every list of the page is read again. */
  onChanged: () => void;
  overview?: Pick<ComponentProps<typeof TakeoffAnalysisOverview>, "canManageTemplate" | "standaloneJobs" | "emptyAction" | "reviewLeads">;
  overviewOnly?: boolean;
  afterOverview?: ReactNode;
};

/**
 * The affaire's launch requests, in its activity: the latest execution, its plans as they are read, and the older
 * executions below. Readers see the states and open the reviews; only the member a decision allows sees an action. The
 * latest execution is the page's one poll; the older ones are read again only when it moves. The page holds the pages of
 * history (`history`, useTakeoffRequestHistory): which reading the card shows decides its next step.
 */
export function TakeoffRequestActivity({ projectId, viewerKey, live, history: requestHistory, linked, onShowLatest, onChanged, overview,
  overviewOnly = false, afterOverview }: Props & { history: TakeoffRequestHistory }) {
  const { read: history, pages: historyPages, setPages: setHistoryPages, offset: historyOffset, standaloneOffset } = requestHistory;
  const [locating, setLocating] = useState<LocationTarget | null>(null);
  const [sending, setSending] = useState<SendTarget | null>(null);
  const [pending, setPending] = useState<Command | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
  const zoneShown = useContext(TakeoffZoneShown);
  // The older executions follow the affaire's takeoff marker themselves (useTakeoffRequestActivity): a new request, a
  // closure, an analysis reported to the estimate.

  const runCommand = async (command: Command) => {
    setPending(command);
    setCommandError(null);
    try {
      if (command.kind === "resubmit") await resubmitTakeoffJob(command.jobId);
      else await cancelTakeoffJob(command.jobId);
      // The affaire's takeoff moved: the page's check follows the analysis queued again (or stopped) at once.
      wakeAnalysisProgress();
    } catch (error) {
      setCommandError(isTakeoffApiError(error) ? error.message
        : command.kind === "resubmit" ? "Impossible de soumettre à nouveau cette analyse." : "Impossible d’annuler cette analyse.");
    } finally {
      setPending(null);
      onChanged();
    }
  };

  if (live.refused) {
    return (
      <section className="journey-panel" aria-labelledby="takeoff-request-heading" data-testid="takeoff-request-refused">
        <header className="journey-panel-heading"><h2 id="takeoff-request-heading" tabIndex={-1} className={FOCUS_TARGET}>Analyse des plans</h2></header>
        <div className="journey-panel-body">
          <p className="text-sm text-muted-foreground" role="alert">
            {isTakeoffApiError(live.error) && live.error.message ? live.error.message : "Vous n’avez plus accès au métré de cette affaire."}
          </p>
        </div>
      </section>
    );
  }
  // While this view's answer is awaited, the previous view's stays in its place, marked busy and inert, never taken for
  // this view's: nothing moves, and nothing of it is offered as what to do now. A failed read withdraws it and says so.
  const shown = live.data ?? live.kept;
  const shownHistory = history.data ?? history.kept;
  const historyAwaiting = !linked && history.data === undefined && history.kept !== undefined;
  const awaiting = (live.data === undefined && live.kept !== undefined) || historyAwaiting;
  const current = shown?.current ?? null;
  const { olders, standaloneHistory, standaloneJobs: overviewJobs } = takeoffHistoryReadings(
    linked || history.refused ? undefined : shownHistory, overview?.standaloneJobs ?? []);
  const next = standaloneHistory ? standaloneHistory.next
    : shownHistory?.historyHasOlder ? { offset: historyOffset + 5, standaloneOffset: 0 } : null;
  const hasNewer = historyPages.length > 1;
  const readingPage = standaloneHistory && (shownHistory?.historyOffset !== historyOffset || standaloneHistory.offset !== standaloneOffset);
  const historyControls = !linked && (hasNewer || next) ? (
    <nav aria-label="Pages des analyses précédentes" className="flex flex-wrap gap-4">
      {hasNewer ? (
        <Button type="button" variant="link" size="sm" className="min-h-11 sm:min-h-9"
          onClick={() => setHistoryPages((pages) => pages.slice(0, -1))}>Plus récentes</Button>
      ) : null}
      {next ? (
        <Button type="button" variant="link" size="sm" className="min-h-11 sm:min-h-9" disabled={Boolean(readingPage)}
          onClick={() => setHistoryPages((pages) => [...pages, next])}>Plus anciennes</Button>
      ) : null}
    </nav>
  ) : null;
  const overviewControls = overviewOnly && linked ? (
    <Button type="button" variant="link" size="sm" onClick={onShowLatest}>
      Voir toutes les lectures
    </Button>
  ) : historyControls;
  const overviewPanel = overview ? (
    <TakeoffAnalysisOverview key={linked?.target ?? "latest"} projectId={projectId} viewerKey={viewerKey} current={current}
      // Loading until a read has answered, the server's first render included: the card holds its room from the first
      // paint instead of saying « Aucune analyse enregistrée. » before anything was read.
      history={olders} loading={(live.data === undefined && live.error === undefined)
        || (!linked && history.data === undefined && history.error === undefined)}
      pageControls={overviewControls} canManageTemplate={overview.canManageTemplate} standaloneJobs={overviewJobs} paginatedHistory={hasNewer}
      emptyAction={!linked && !hasNewer && live.data && history.data && !live.error && !history.error ? overview.emptyAction : null}
      // « Aucune analyse enregistrée. » only when the reads answered so, never after a failed one.
      saysEmpty={live.data !== undefined && (linked !== null || history.data !== undefined)}
      reviewLeads={overview.reviewLeads && !awaiting} compact={overviewOnly} busy={awaiting} onChanged={onChanged}
      // The reading card is all this view shows of a request: it holds the request's gesture, unless the affaire's zone
      // beside it already does. Offered on the action the database allows this member, as the request panel offers it.
      onRequestChanged={overviewOnly && !zoneShown ? onChanged : undefined} />
  ) : null;
  // A linked analysis without a request is the list's own (?job=): nothing to say here.
  const linkedRequestId = linked?.view === "request" ? linked.target : null;
  // The latest execution or a page of the older ones could not be read (and nothing of that read was): said once, in one
  // place right under the reading card, whichever branch the panel takes, with its retry. Keyed, so a change of branch
  // (the latest failing before the history answers) keeps the same alert instead of inserting it again.
  const failedRead = !linked && ((live.error !== undefined && live.data === undefined)
    || (!history.refused && history.error !== undefined && history.data === undefined)) ? (live.data === undefined ? live.error : history.error) : undefined;
  const readFailure = failedRead !== undefined ? (
    <div key="read-failure" id="takeoff-read-failure" tabIndex={-1} className={`journey-panel ${FOCUS_TARGET}`}>
      <div className="journey-panel-body space-y-2">
        <p className="text-sm text-muted-foreground" role="alert">
          {isTakeoffApiError(failedRead) && failedRead.message ? failedRead.message : "Impossible de lire les analyses de l’affaire."}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={live.refresh}>Réessayer</Button>
      </div>
    </div>
  ) : null;
  if (!current && olders.length === 0) {
    const notice = live.error && linkedRequestId ? (
      <section className="journey-panel" aria-labelledby="takeoff-request-heading">
        <header className="journey-panel-heading"><h2 id="takeoff-request-heading" tabIndex={-1} className={FOCUS_TARGET}>Analyse demandée</h2></header>
        <div className="journey-panel-body space-y-2">
          <p className="text-sm text-muted-foreground">{isTakeoffApiError(live.error) ? live.error.message : "Impossible de lire cette analyse."}</p>
          <button type="button" className="journey-text-action min-h-11 sm:min-h-9" onClick={onShowLatest}>Voir la dernière analyse de l’affaire</button>
        </div>
      </section>
    ) : linkedRequestId && live.data ? (
      <section className="journey-panel" aria-labelledby="takeoff-request-heading">
        <header className="journey-panel-heading"><h2 id="takeoff-request-heading" tabIndex={-1} className={FOCUS_TARGET}>Analyse demandée</h2></header>
        <div className="journey-panel-body space-y-2">
          <p className="text-sm text-muted-foreground">Cette analyse n’est pas visible avec votre profil, ou elle n’existe plus.</p>
          <button type="button" className="journey-text-action min-h-11 sm:min-h-9" onClick={onShowLatest}>Voir la dernière analyse de l’affaire</button>
        </div>
      </section>
    ) : null;
    return <>{overviewPanel}{readFailure}{notice}{afterOverview}</>;
  }

  if (overviewOnly) return <>{overviewPanel}{readFailure}</>;

  const coverage = current ? describeTakeoffRequestActivityCoverage(current) : null;
  // The send stays open only while the freshest read that concerns it still lets this member send that plan: the freshest
  // read naming the plan, and the freshest one saying whether the member sends at all (the current read and the history
  // are read apart, each at its own time).
  const reads = [live.data, linked || history.refused ? undefined : history.data]
    .filter((read): read is TakeoffRequestActivityResponse => read !== undefined)
    .sort((left, right) => right.observedAt.localeCompare(left.observedAt));
  const sendable = sending !== null && (() => {
    const named = reads.map((read) => [read.current, ...read.history].flatMap((request) => request?.jobs ?? [])
      .find((job) => job.jobId === sending.jobId)).find((job) => job !== undefined);
    const right = reads.map(takeoffItemSendRight).find((value) => value !== null) ?? null;
    return (sending.redistribution ? named?.canRedistributeItems : named?.canSendItems) === true && right !== false;
  })();
  const observedAt = live.checkedAt && live.data && live.checkedAt > live.data.observedAt ? live.checkedAt : live.data?.observedAt;
  const staleRead = Boolean(live.error) && Boolean(live.data);

  const requestPanel = (
    <section className="journey-panel" aria-labelledby="takeoff-request-heading" data-testid="takeoff-request-activity"
      aria-busy={awaiting || undefined}>
      <header className="journey-panel-heading">
        <h2 id="takeoff-request-heading" tabIndex={-1} className={FOCUS_TARGET}>{linked ? "Analyse demandée" : "Analyse des plans"}</h2>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-4">
          {observedAt && (staleRead || live.refreshMs > 0) ? (
            <p className={`text-xs ${staleRead ? "text-warning" : "text-muted-foreground"}`} data-testid="takeoff-request-freshness">
              {staleRead
                ? `Dernier état connu à ${formatClock(observedAt)} : la lecture suivante a échoué.`
                : `Mise à jour automatique · état de ${formatClock(observedAt)}`}
            </p>
          ) : null}
          {current ? (
            <Button type="button" variant="ghost" size="sm" onClick={live.refresh}>Actualiser</Button>
          ) : null}
        </div>
      </header>
      {current ? (
        <div className="journey-panel-body space-y-4" data-testid="takeoff-request-current" data-request-state={current.state}
          inert={awaiting}>
          {/* The request's state in one quiet line under the title: its plans say the rest. */}
          <p className="text-sm text-muted-foreground">
            {describeTakeoffRequestOrigin(current)} · {describeTakeoffRequestState(current)} · {describeDates(current)}
            {/* Announced when it changes; an arrival never moves the focus or the selection. For one plan it says that
                plan's name and state, which its row in the table below already shows: it is then only announced. */}
            <span className={current.units?.format !== "grouped" && current.units?.units.length === 1 ? "sr-only" : "block text-foreground-secondary"}
              role="status" data-testid="takeoff-request-coverage">{coverage ?? ""}</span>
          </p>
          <RequestNotes projectId={projectId} request={current} onChanged={onChanged} />
          {commandError ? <p className="text-sm text-danger" role="alert">{commandError}</p> : null}
          <RequestUnits projectId={projectId} request={current} onLocate={setLocating} onCommand={(command) => void runCommand(command)}
            onSendItems={setSending} pending={pending} />
          {linked ? (
            <button type="button" className="journey-text-action min-h-11 sm:min-h-9" onClick={onShowLatest}>
              Voir la dernière analyse de l’affaire
            </button>
          ) : null}
        </div>
      ) : null}
      {olders.length > 0 || hasNewer ? (
        <div className={`journey-panel-body space-y-2 border-t border-border ${historyAwaiting ? "opacity-55" : ""}`}
          data-testid="takeoff-request-history" aria-busy={historyAwaiting || undefined} inert={historyAwaiting}>
          <h3 className="text-sm font-semibold text-foreground">Analyses précédentes</h3>
          <ul className="divide-y divide-border-subtle">
            {olders.map((request) => (
              <li key={request.id}>
                <Disclosure label={(
                  <>
                    <span className="font-medium text-foreground">{describeTakeoffRequestOrigin(request)} · {describeTakeoffRequestState(request)}</span>
                    <span className="typo-data ml-2 text-muted-foreground">{describeDates(request)}</span>
                    {describeTakeoffRequestActivityCoverage(request) ? (
                      <span className="block text-xs text-muted-foreground">{describeTakeoffRequestActivityCoverage(request)}</span>
                    ) : null}
                  </>
                )} contentClassName="space-y-4">
                  <RequestNotes projectId={projectId} request={request} onChanged={onChanged} />
                  <RequestUnits projectId={projectId} request={request} onLocate={setLocating}
                    onCommand={(command) => void runCommand(command)} onSendItems={setSending} pending={pending} />
                </Disclosure>
              </li>
            ))}
          </ul>
          {overview ? null : historyControls}
        </div>
      ) : null}
      {locating ? (
        <TakeoffPlanLocationDialog setId={locating.setId} fileId={locating.fileId} documentName={locating.name}
          open onOpenChange={(open) => { if (!open) setLocating(null); }} onSaved={() => undefined} />
      ) : null}
      {sending && sendable ? (
        <TakeoffItemSendDialog open redistributionOnly={sending.redistribution} jobId={sending.jobId} planName={sending.name} viewerKey={viewerKey}
          onOpenChange={(open) => { if (!open) setSending(null); }} onSent={onChanged} />
      ) : null}
    </section>
  );

  return <>{overviewPanel}{readFailure}{afterOverview}{requestPanel}</>;
}
