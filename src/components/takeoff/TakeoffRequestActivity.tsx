"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState, type ComponentProps, type ReactNode } from "react";

import { TakeoffPlanLocationDialog } from "@/components/takeoff/TakeoffPlanLocationDialog";
import { Badge } from "@/components/ui/badge";
import { OneLine } from "@/components/ui/one-line";
import { Button, buttonVariants } from "@/components/ui/button";
import { cancelTakeoffJob, isTakeoffApiError, resubmitTakeoffJob } from "@/lib/takeoff/client";
import { formatTakeoffCompletionDate } from "@/lib/takeoff/completion-outcome";
import type { TakeoffRequestUnitView } from "@/lib/takeoff/launch-request-coverage";
import { describeTakeoffResume } from "@/lib/takeoff/operator-state";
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

import { useTakeoffRequestActivity } from "./useTakeoffRequestActivity";
import { describeTakeoffLaunchReasonWithKey } from "@/lib/takeoff/launch-request";
import { TakeoffAssumeControls } from "./TakeoffAssumeControls";
import { TakeoffAnalysisOverview } from "./TakeoffAnalysisOverview";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";

const TakeoffItemSendDialog = dynamic(
  () => import("@/components/takeoff/item-send/TakeoffItemSendDialog").then((module) => module.TakeoffItemSendDialog),
  { ssr: false },
);

const clock = new Intl.DateTimeFormat("fr-FR", { timeStyle: "medium", timeZone: "Europe/Paris" });
const formatClock = (value: string) => clock.format(new Date(value));

const STATE_TONE: Record<TakeoffRequestUnitView["state"], "neutral" | "info" | "success" | "danger" | "warning"> = {
  queued: "neutral", running: "info", succeeded: "success", failed: "danger", canceled: "warning", not_started: "warning",
};

/** The request's own state, for a request that has no unit to show (not admitted) or once it is closed. */
function describeRequestState(request: Activity) {
  switch (request.state) {
    case "evaluating": return "Vérification du dossier";
    case "not_eligible": return "En attente du dossier";
    case "blocked": return "Non démarrée";
    case "admitted": return "En cours";
    case "superseded": return "Remplacée par une relance";
    case "closed":
      switch (request.outcome) {
        case "success": return "Terminée";
        case "partial": return "Terminée en partie";
        case "failure": return "Échouée";
        case "canceled": return "Arrêtée";
        default: return "Close";
      }
  }
}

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
  const units = request.units;
  if (!units) return null;
  const jobs = new Map(request.jobs.map((job) => [job.jobId, job]));
  const grouped = units.format === "grouped";

  return (
    <ol className="divide-y divide-border" aria-label={grouped ? "Analyse groupée" : "Plans de l’analyse"}>
      {units.units.map((unit) => {
        const job: TakeoffRequestActivityJob | null = jobs.get(unit.jobId) ?? null;
        const name = unit.name;
        const failure = unit.state === "failed" || ((unit.state === "canceled" || unit.state === "not_started") && unit.reasonCode)
          ? job?.failureMessage ?? describeTakeoffJobFailure(job?.errorCode ?? unit.reasonCode) : null;
        const resume = job?.resume ? describeTakeoffResume(job.resume) : null;
        const reviewable = unit.reviewable && job !== null;
        const busy = pending?.jobId === unit.jobId;
        return (
          <li key={unit.key} className="space-y-2 py-4 first:pt-0 last:pb-0" data-testid="takeoff-request-unit" data-state={unit.state}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                {/* A plan file name keeps one line; the whole name is in its title. */}
                <OneLine as="p" className="font-medium text-foreground">
                  {grouped ? `Analyse groupée de ${request.groupedPlans.length} plan${request.groupedPlans.length > 1 ? "s" : ""}` : name}
                </OneLine>
                {!grouped ? (
                  <p className="text-xs text-muted-foreground">{describeTakeoffRequestPages(unit.pages)}</p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={STATE_TONE[unit.state]} size="sm">{describeTakeoffRequestUnitState(unit, job)}</Badge>
                {/* The analysis's own last transition (created, started, ended), never a renewal of its lease. */}
                {job?.lastTransitionAt ? (
                  <time dateTime={job.lastTransitionAt} className="text-xs text-muted-foreground">
                    {formatTakeoffCompletionDate(job.lastTransitionAt)}
                  </time>
                ) : null}
              </div>
            </div>
            {grouped && request.groupedPlans.length > 0 ? (
              <ul className="space-y-1 text-sm" aria-label="Plans de l’analyse groupée">
                {request.groupedPlans.map((plan, index) => (
                  <li key={plan.planFileId ?? `${index}:${plan.name}`} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex min-w-0 flex-1 items-baseline gap-1">
                      <OneLine>{plan.name}</OneLine>
                      <span className="shrink-0 text-xs text-muted-foreground"> · {describeTakeoffRequestPages(plan.pages)}</span>
                    </span>
                    {plan.planFileId && job?.planSetId ? (
                      <button type="button" className="journey-text-action min-h-11 sm:min-h-9"
                        aria-label={`Bâtiment et niveau de ${plan.name}`}
                        onClick={() => onLocate({ setId: job.planSetId!, fileId: plan.planFileId!, name: plan.name })}>
                        Bâtiment et niveau
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {unit.state === "queued" && unit.retryAt ? (
              <p className="text-xs text-muted-foreground">Nouvelle tentative à partir du {formatTakeoffCompletionDate(unit.retryAt)}.</p>
            ) : null}
            {unit.state === "succeeded" && job && !job.applied && job.itemCount === 0 ? (
              <p className="text-xs text-muted-foreground">
                La lecture n’a retenu aucune ligne : la revue reste consultable, rien n’est à envoyer au devis.
              </p>
            ) : null}
            {failure || resume ? (
              <div className="space-y-1 text-xs text-muted-foreground">
                {failure ? <p>{failure}</p> : null}
                {resume ? <p>{resume}</p> : null}
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {reviewable ? (
                <Link href={takeoffReviewHref({ projectId, jobId: unit.jobId, versionId: job.estimateVersionId })}
                  className={buttonVariants({ variant: "outline", size: "sm", className: "max-w-full" })}>
                  <OneLine className="max-w-[20rem]">{grouped ? "Ouvrir la revue" : `Revoir ${name}`}</OneLine>
                </Link>
              ) : null}
              {!grouped && unit.planFileId && job?.planSetId ? (
                <Button type="button" variant="ghost" size="sm" aria-label={`Bâtiment et niveau de ${name}`}
                  onClick={() => onLocate({ setId: job.planSetId!, fileId: unit.planFileId!, name })}>
                  Bâtiment et niveau
                </Button>
              ) : null}
              {/* A plan read against the list of items is sent item by item, from its own screen; today's formats
                  keep today's send, from their review. */}
              {!grouped && job?.canSendItems ? (
                <Button type="button" variant="outline" size="sm" aria-label={`Envoyer ce plan au devis : « ${name} »`}
                  onClick={() => onSendItems({ jobId: unit.jobId, name })}>
                  Envoyer ce plan au devis
                </Button>
              ) : null}
              {!grouped && job?.canRedistributeItems ? <Button type="button" variant="outline" size="sm"
                aria-label={`Redistribuer les apports de « ${name} »`}
                onClick={() => onSendItems({ jobId: unit.jobId, name, redistribution: true })}>
                Redistribuer les apports
              </Button> : null}
              {job?.canResubmit ? (
                <Button type="button" variant="outline" size="sm" disabled={pending !== null}
                  onClick={() => onCommand({ jobId: unit.jobId, kind: "resubmit" })}>
                  {busy && pending?.kind === "resubmit" ? "Nouvelle soumission…" : "Soumettre à nouveau"}
                </Button>
              ) : null}
              {job?.canCancel ? (
                <Button type="button" variant="outline" size="sm" disabled={pending !== null}
                  onClick={() => onCommand({ jobId: unit.jobId, kind: "cancel" })}>
                  {busy && pending?.kind === "cancel" ? "Annulation…" : "Annuler"}
                </Button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** What the request's units cannot say: its reason, its gesture, the plans set aside and the dossier's changes since. */
function RequestNotes({ projectId, request, onChanged }: { projectId: string; request: Activity; onChanged: () => void }) {
  const action = request.action;
  const changed = request.dossierChanged;
  const assumes = Boolean(action && (action.kind === "take_on" || action.kind === "resume") && action.label);
  const [viaKey, setViaKey] = useState(false);
  // Beside « Reprendre avec ma clé API », the reason does not tell the member to resume with a plan.
  const reason = request.reason
    ? (assumes && viaKey ? describeTakeoffLaunchReasonWithKey(request.reason.code) : null) ?? request.reason.message : null;
  const OMITTED: Record<Activity["plansOmitted"][number]["reason"], string> = {
    alternate: "autre indice retenu", identical_copy: "copie identique", unsupported_format: "format non lu",
    not_requested: "lu par une analyse précédente",
    not_selected: "non lu dans cette demande",
  };

  return (
    <>
      {reason ? <p className="text-sm text-foreground-secondary">{reason}
        {request.reason?.code === "ITEM_LIST_TO_PREPARE" && <> <Link className="underline"
          href={`/dashboard/affaires/${projectId}/takeoff?postes=liste#postes-a-mesurer`}>Préparer la liste des postes</Link></>}
      </p> : null}
      {action && (action.kind === "take_on" || action.kind === "resume") && action.label ? (
        <TakeoffAssumeControls key={`${request.id}:${action.mandateRevision}`} projectId={projectId} requestId={request.id}
          revision={action.mandateRevision} action={action.kind} label={action.label} busyLabel="Enregistrement…" onChanged={onChanged}
          onSource={setViaKey} />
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
        <p className="text-xs text-muted-foreground">
          Écartés de cette analyse : {request.plansOmitted.map((plan) => `« ${plan.name} » (${OMITTED[plan.reason]})`).join(", ")}.
        </p>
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

/**
 * The affaire's launch requests, in its activity: the latest execution, its plans as they are read, and the older
 * executions below. Readers see the states and open the reviews; only the member a decision allows sees an action. The
 * latest execution is the page's one poll; the older ones are read again only when it moves.
 */
export function TakeoffRequestActivity({ projectId, viewerKey, live, linked, onShowLatest, onChanged, overview, overviewOnly = false, afterOverview }: {
  projectId: string;
  viewerKey: string;
  /** The page's one poll of the latest execution (or of the request a link names). */
  live: {
    data: TakeoffRequestActivityResponse | undefined;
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
  overview?: Pick<ComponentProps<typeof TakeoffAnalysisOverview>, "canManageTemplate" | "standaloneJobs" | "emptyAction">;
  overviewOnly?: boolean;
  afterOverview?: ReactNode;
}) {
  const [historyPages, setHistoryPages] = useState([{ offset: 0, standaloneOffset: 0 }]);
  const { offset: historyOffset, standaloneOffset } = historyPages[historyPages.length - 1];
  const history = useTakeoffRequestActivity({
    viewerKey, projectId, view: "history", offset: historyOffset, poll: false, enabled: linked === null,
    includeStandaloneHistory: Boolean(overview), standaloneOffset,
  });
  const [locating, setLocating] = useState<LocationTarget | null>(null);
  const [sending, setSending] = useState<SendTarget | null>(null);
  const [pending, setPending] = useState<Command | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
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
        <header className="journey-panel-heading"><h2 id="takeoff-request-heading">Analyse des plans</h2></header>
        <div className="journey-panel-body">
          <p className="text-sm text-muted-foreground" role="alert">
            {isTakeoffApiError(live.error) && live.error.message ? live.error.message : "Vous n’avez plus accès au métré de cette affaire."}
          </p>
        </div>
      </section>
    );
  }
  const current = live.data?.current ?? null;
  const olders = linked || history.refused ? [] : history.data?.history ?? [];
  const standaloneHistory = linked || history.refused ? undefined : history.data?.standaloneHistory;
  const next = standaloneHistory ? standaloneHistory.next
    : history.data?.historyHasOlder ? { offset: historyOffset + 5, standaloneOffset: 0 } : null;
  const hasNewer = historyPages.length > 1;
  const readingPage = standaloneHistory && (history.data?.historyOffset !== historyOffset || standaloneHistory.offset !== standaloneOffset);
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
  const knownJobs = new Map(overview?.standaloneJobs.map((job) => [job.jobId, job]));
  const overviewJobs = standaloneHistory?.jobs.map((job) => ({ ...knownJobs.get(job.jobId), ...job })) ?? overview?.standaloneJobs ?? [];
  const overviewPanel = overview ? (
    <TakeoffAnalysisOverview key={linked?.target ?? "latest"} projectId={projectId} viewerKey={viewerKey} current={current}
      history={olders} describeStatus={describeRequestState} loading={live.isLoading || (!linked && history.isLoading)}
      pageControls={overviewControls} canManageTemplate={overview.canManageTemplate} standaloneJobs={overviewJobs} paginatedHistory={hasNewer}
      emptyAction={!linked && !hasNewer && live.data && history.data && !live.error && !history.error ? overview.emptyAction : null} />
  ) : null;
  // A linked analysis without a request is the list's own (?job=): nothing to say here.
  const linkedRequestId = linked?.view === "request" ? linked.target : null;
  if (!current && olders.length === 0) {
    const notice = live.error && linkedRequestId ? (
      <section className="journey-panel" aria-labelledby="takeoff-request-heading">
        <header className="journey-panel-heading"><h2 id="takeoff-request-heading">Analyse demandée</h2></header>
        <div className="journey-panel-body space-y-2">
          <p className="text-sm text-muted-foreground">{isTakeoffApiError(live.error) ? live.error.message : "Impossible de lire cette analyse."}</p>
          <button type="button" className="journey-text-action min-h-11 sm:min-h-9" onClick={onShowLatest}>Voir la dernière analyse de l’affaire</button>
        </div>
      </section>
    ) : linkedRequestId && live.data ? (
      <section className="journey-panel" aria-labelledby="takeoff-request-heading">
        <header className="journey-panel-heading"><h2 id="takeoff-request-heading">Analyse demandée</h2></header>
        <div className="journey-panel-body space-y-2">
          <p className="text-sm text-muted-foreground">Cette analyse n’est pas visible avec votre profil, ou elle n’existe plus.</p>
          <button type="button" className="journey-text-action min-h-11 sm:min-h-9" onClick={onShowLatest}>Voir la dernière analyse de l’affaire</button>
        </div>
      </section>
    ) : null;
    return <>{overviewPanel}{notice}{afterOverview}</>;
  }

  if (overviewOnly) return overviewPanel;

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
  const failedRead = Boolean(live.error) && Boolean(live.data);

  const requestPanel = (
    <section className="journey-panel" aria-labelledby="takeoff-request-heading" data-testid="takeoff-request-activity">
      <header className="journey-panel-heading">
        <h2 id="takeoff-request-heading">{linked ? "Analyse demandée" : "Analyse des plans"}</h2>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-4">
          {observedAt && (failedRead || live.refreshMs > 0) ? (
            <p className={`text-xs ${failedRead ? "text-warning" : "text-muted-foreground"}`} data-testid="takeoff-request-freshness">
              {failedRead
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
        <div className="journey-panel-body space-y-4" data-testid="takeoff-request-current" data-request-state={current.state}>
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">
              {describeTakeoffRequestOrigin(current)} · {describeRequestState(current)}
            </p>
            <p className="text-xs text-muted-foreground">{describeDates(current)}</p>
            {/* Announced when it changes; an arrival never moves the focus or the selection. */}
            <p className="text-sm text-foreground-secondary" role="status" data-testid="takeoff-request-coverage">{coverage ?? ""}</p>
          </div>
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
        <div className="journey-panel-body space-y-2 border-t border-border" data-testid="takeoff-request-history">
          <h3 className="text-sm font-semibold text-foreground">Analyses précédentes</h3>
          <ul className="divide-y divide-border">
            {olders.map((request) => (
              <li key={request.id} className="py-2">
                <details>
                  <summary className="cursor-pointer text-sm">
                    <span className="font-medium text-foreground">{describeTakeoffRequestOrigin(request)} · {describeRequestState(request)}</span>
                    <span className="ml-2 text-xs text-muted-foreground">{describeDates(request)}</span>
                    {describeTakeoffRequestActivityCoverage(request) ? (
                      <span className="block text-xs text-muted-foreground">{describeTakeoffRequestActivityCoverage(request)}</span>
                    ) : null}
                  </summary>
                  <div className="mt-4 space-y-4">
                    <RequestNotes projectId={projectId} request={request} onChanged={onChanged} />
                    <RequestUnits projectId={projectId} request={request} onLocate={setLocating}
                      onCommand={(command) => void runCommand(command)} onSendItems={setSending} pending={pending} />
                  </div>
                </details>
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

  return <>{overviewPanel}{afterOverview}{requestPanel}</>;
}
