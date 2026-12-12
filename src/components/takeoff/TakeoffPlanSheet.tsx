"use client";
import { useContext, useEffect, useRef, useState, useTransition } from "react";
import { FileText, History, MapPin, RotateCw, Ruler, Send, Split } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { IconButton } from "@/components/ui/icon-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import styles from "./TakeoffPlanSheet.module.css";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import useSWR, { useSWRConfig } from "swr";
import { Button, buttonVariants } from "@/components/ui/button";
import { cancelTakeoffJob, fetchTakeoffActivityCenter, isTakeoffApiError, resubmitTakeoffJob } from "@/lib/takeoff/client";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { PARIS_SHORT_DAY_FORMAT } from "@/lib/format/fr";
import { useLastReviewedPlan } from "./last-reviewed-plan";
import { PLAN_SHEET_PENDING, pendingPlansOnly, planReviewHref, readPlanReviewProgress, PLAN_REVIEW_RETURN_FILE, PLAN_REVIEW_RETURN_JOB } from "@/lib/takeoff/plan-review-navigation";
import { formatTakeoffObjectives } from "@/lib/takeoff/preparation";
import {
  planReadingState,
  type PlanAttempt,
  type PlanSheet,
  type PlanSheetRow,
} from "@/lib/takeoff/plan-sheet";
import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { HandAnalysisOpenControl } from "./HandAnalysisOpenControl";
import { afterRouteFocus } from "./return-focus";
import { PlanReadingProposal } from "./PlanReadingProposal";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { TakeoffZoneShown } from "./takeoff-zone-shown";
import { WaitingReading } from "./WaitingReading";
import { PlanReadingDialog } from "./PlanReadingDialog";
import { useTakeoffActivityFeed, useFollowTakeoffActivity, viewerOfKey } from "./useTakeoffActivityFeed";
import { TakeoffJobActions, TakeoffJobResumeDetails, type ActionKind } from "./TakeoffJobActions";

const TakeoffPlanLocationDialog = dynamic(() =>
  import("./TakeoffPlanLocationDialog").then((module) => module.TakeoffPlanLocationDialog),
);
const TakeoffItemSendDialog = dynamic(() =>
  import("./item-send/TakeoffItemSendDialog").then((module) => module.TakeoffItemSendDialog),
);
const shortcutClass = "pointer-coarse:h-11 pointer-coarse:w-auto pointer-coarse:px-2 pointer-coarse:text-xs";
const touchLabel = "hidden pointer-coarse:inline";
const when = (value: string) => PARIS_SHORT_DAY_FORMAT.format(new Date(value));
const states = {
  succeeded: "Analysé",
  failed: "Échoué",
  running: "En cours",
  canceled: "Arrêté",
  hand: "Mesure à la main",
};

function AttemptDetails({
  projectId,
  viewerKey,
  attempt,
}: {
  projectId: string;
  viewerKey: string;
  attempt: PlanAttempt;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<ActionKind>();
  const [commandError, setCommandError] = useState("");
  const router = useRouter();
  const { data, error, mutate } = useSWR(
    open ? ["suivi-tentative", viewerKey, projectId, attempt.id, attempt.state] : null,
    () => fetchTakeoffActivityCenter(projectId, { jobId: attempt.id, view: "tracking", limit: 1 }),
  );
  const job = data?.jobs.find((j) => j.jobId === attempt.id);
  return (
    <li className="py-2">
      <p>
        {when(attempt.createdAt)} · {states[attempt.state]}
        {attempt.reason && ` · ${attempt.reason}`}
      </p>
      <p>
        {formatTakeoffObjectives(attempt.objective)} ·{" "}
        {attempt.pages.length ? `Pages ${attempt.pages.join(", ")}` : "Toutes les pages retenues"}
        {attempt.choices &&
          (attempt.choices.itemIds ? ` · Postes sélectionnés · ${attempt.itemLabels.join(", ")}` : " · Toute la liste")}
      </p>
      {attempt.choices?.instruction && (
        <p className="whitespace-pre-wrap break-words">Consigne du chiffreur · {attempt.choices.instruction}</p>
      )}
      <Link
        className="underline"
        href={`/dashboard/affaires/${projectId}?view=takeoff&lectureAnalyse=${encodeURIComponent(attempt.requestId ? `request:${attempt.requestId}` : `job:${attempt.id}`)}`}
      >
        Consulter cette lecture
      </Link>
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>Détails de la lecture</summary>
        {job ? (
          <div>
            {job.model && <p>Modèle · {job.model}</p>}
            {job.reasoningEffort && <p>Effort · {job.reasoningEffort}</p>}
            <p>{job.itemCount} ligne(s) extraite(s)</p>
            <p>Couverture DPGF · {job.coveragePercent === null ? "Non évaluée" : `${job.coveragePercent} %`}</p>
            <TakeoffJobResumeDetails job={job} />
            {(job.resume?.action === "retry_now" || job.canCancel) && (
              <TakeoffJobActions job={job} projectId={projectId} pendingAction={pending} onAction={async (id, kind) => {
                setPending(kind);
                setCommandError("");
                try {
                  if (kind === "resubmit") await resubmitTakeoffJob(id);
                  else await cancelTakeoffJob(id);
                  wakeAnalysisProgress();
                  void mutate();
                  router.refresh();
                } catch (error) {
                  setCommandError(isTakeoffApiError(error) ? error.message : "Impossible de modifier cette tentative.");
                } finally {
                  setPending(undefined);
                }
              }} />
            )}
            {commandError && <p role="alert">{commandError}</p>}
          </div>
        ) : (
          <p>{error ? "Détails indisponibles." : "Chargement…"}</p>
        )}
      </details>
    </li>
  );
}

// Filtering the sheet is local. Keep the server-rendered list link in step without reloading the affaire.
export function PlanSheetItemsLink({ href, children, className }: { href: string; children: React.ReactNode; className: string }) {
  const search = useSearchParams();
  const url = new URL(href, "https://mergeone.invalid");
  if (pendingPlansOnly(search)) url.searchParams.set(PLAN_SHEET_PENDING, "1");
  else url.searchParams.delete(PLAN_SHEET_PENDING);
  return <NavigationLink href={url.pathname + url.search + url.hash} className={className}>{children}</NavigationLink>;
}

export function TakeoffPlanSheet({
  projectId,
  viewerKey,
  sheet,
  canLaunch,
  emptyAction,
}: {
  projectId: string;
  viewerKey: string;
  sheet: PlanSheet;
  canLaunch: boolean;
  emptyAction?: React.ReactNode;
}) {
  const router = useRouter();
  const search = useSearchParams();
  const zoneShown = useContext(TakeoffZoneShown);
  const { mutate } = useSWRConfig();
  const [dialog, setDialog] = useState<{ rows: PlanSheetRow[]; openedWith: PlanSheet; title: string; all: boolean } | null>(() => {
    if (!canLaunch) return null;
    const selection = search.get("relire");
    if (selection === "tous" && sheet.rows.length) return { openedWith: sheet, rows: sheet.rows, title: "Tout relire", all: true };
    const requested = search.get("relirePlan");
    const row = sheet.rows.find((plan) => selection ? plan.id === selection : plan.attempts.some((attempt) => attempt.id === requested));
    return row ? { openedWith: sheet, rows: [row], title: "Relancer ce plan", all: false } : null;
  });
  function closeReading() {
    setDialog(null);
    if (search.has("relirePlan") || search.has("relire")) {
      const params = new URLSearchParams(search.toString());
      params.delete("relirePlan");
      params.delete("relire");
      router.replace(`/dashboard/affaires/${projectId}/takeoff${params.size ? `?${params}` : ""}`, { scroll: false });
    }
  }
  const [sending, setSending] = useState<{ jobId: string; name: string; redistribution: boolean } | null>(null);
  const [locating, setLocating] = useState<PlanSheetRow | null>(null);
  const [notice, setNotice] = useState("");
  const table = useRef<HTMLTableElement>(null);
  const [busy, startTransition] = useTransition();
  const activity = useTakeoffActivityFeed({ ...viewerOfKey(viewerKey), projectId });
  useFollowTakeoffActivity({
    state: activity,
    marker: sheet.marker,
    busy,
    refresh: () => startTransition(() => router.refresh()),
  });
  const plans = sheet.rows.map((row) => ({ row, ...planReadingState(row.attempts) }));
  // A poste can appear on multiple plans. Count plans, never sum the per-plan totals.
  const pendingPlans = plans.filter(({ row, effective }) => effective && (row.pending ?? 0) > 0);
  const pendingOnly = pendingPlansOnly(search);
  const displayed = pendingOnly ? pendingPlans : plans;
  const pendingButton = useRef<HTMLButtonElement>(null);
  function filterPlans(pending: boolean) {
    const url = new URL(window.location.href);
    if (pending) url.searchParams.set(PLAN_SHEET_PENDING, "1");
    else url.searchParams.delete(PLAN_SHEET_PENDING);
    window.history.replaceState(null, "", url);
  }

  function handReviewHref(jobId: string) {
    return planReviewHref({ projectId, jobId, selectionKey: `job:${jobId}`, returnQuery: search.toString() });
  }

  const last = useLastReviewedPlan(viewerKey, projectId);
  const resume = last && plans.find(({ row, effective }) => effective
    ? effective.id === last.jobId && (effective.anchor?.id ?? null) === last.fileId
    : sheet.handOffered && row.hand?.state === "analysed" && row.hand.job_id === last.jobId && !last.fileId);
  const resumeHref = last && resume && planReviewHref({
    projectId, jobId: last.jobId, versionId: resume.effective?.versionId, file: resume.effective?.anchor,
    itemId: last.itemId, selectionKey: `job:${last.jobId}`, returnQuery: search.toString(),
  });
  const canLaunchPrepared = canLaunch && sheet.rows.some((row) => row.confirmed);
  const returned = search.get(PLAN_REVIEW_RETURN_JOB);
  const returnedFile = search.get(PLAN_REVIEW_RETURN_FILE);
  useEffect(() => {
    if (!returned) return;
    const link = Array.from(table.current?.querySelectorAll<HTMLAnchorElement>("a[data-job]") ?? []).find(
      (a) => a.dataset.job === returned && (!returnedFile || a.dataset.file === returnedFile),
    );
    // A completed plan can leave the filtered list while its review is open.
    const target = link ?? (pendingOnly ? pendingButton.current : null);
    if (!target) return;
    // The dashboard first moves focus to the main landmark, then to the affaire's fragment.
    return afterRouteFocus("#dashboard-main-content, #metre", (focusOnLanding) => {
      if (target.isConnected && focusOnLanding) target.focus();
    });
  }, [returned, returnedFile, pendingOnly]);
  return (
    <section className="journey-panel @container space-y-4 pt-4 [&>p]:px-cell-edge [&>a]:mx-cell-edge [&>a:last-child]:mb-4 [&>p:last-child]:pb-4" aria-labelledby="plans-metre-titre">
      <header className="flex flex-wrap items-center gap-2 px-cell-edge">
        <h2 className="text-lg font-semibold" id="plans-metre-titre">
          Plans du métré
        </h2>
        {plans.length > 0 && (
          <div role="group" aria-label="Filtrer les plans" className="flex gap-1 rounded-control bg-muted p-1">
            <Button size="sm" variant={pendingOnly ? "ghost" : "outline"} aria-pressed={!pendingOnly}
              className="gap-2 px-2 pointer-coarse:h-11" onClick={() => filterPlans(false)}>
              Tous <span className="tabular-nums">{plans.length}</span>
            </Button>
            <Button ref={pendingButton} size="sm" variant={pendingOnly ? "outline" : "ghost"} aria-pressed={pendingOnly}
              className="gap-2 px-2 pointer-coarse:h-11" onClick={() => filterPlans(true)}>
              À vérifier <span className="tabular-nums text-primary">{pendingPlans.length}</span>
            </Button>
          </div>
        )}
        {resume && resumeHref && (
          <Link href={resumeHref} prefetch={false} aria-label={`Reprendre ${resume.row.name}`}
            className={buttonVariants({ variant: "secondary", size: "sm",
              className: "min-w-0 max-w-full shrink gap-2 px-2 pointer-coarse:h-11" })}>
            <History aria-hidden /> Reprendre
            <span className="max-w-60 truncate font-medium" title={resume.row.name}>{resume.row.name}</span>
          </Link>
        )}
        {canLaunchPrepared && (
          <Button
            className="ml-auto"
            leftIcon={<RotateCw aria-hidden />}
            variant="outline"
            size="sm"
            onClick={() => setDialog({ openedWith: sheet, rows: sheet.rows, title: "Tout relire", all: true })}
          >
            Tout relire{pendingOnly && ` (${plans.length})`}
          </Button>
        )}
      </header>
      {sheet.held && !zoneShown && <WaitingReading projectId={projectId} requestId={sheet.held.requestId}
        held={sheet.held} waiting={null} onRequestChanged={() => router.refresh()} />}
      {sheet.rows.length > 0 && (!canLaunch || sheet.rows.some((row) => !row.confirmed)) && (emptyAction ??
        (sheet.canPrepare && <Link className={buttonVariants({ variant: "primary" })}
          href={affaireTakeoffZoneHref(projectId, { openOptions: true })}>Préparer le métré</Link>))}
      {notice && <p role="status">{notice}</p>}
      {!sheet.rows.length ? (
        <>
          <p>Aucun plan dans le jeu de plans du métré.</p>
          {emptyAction}
        </>
      ) : !displayed.length ? (
        <p role="status" className="pb-4 text-sm text-muted-foreground">
          Aucun plan avec des postes à vérifier.{" "}
          <Button size="sm" variant="link" onClick={() => filterPlans(false)}>Voir tous les plans</Button>
        </p>
      ) : (
        <div className={styles.frame}>
          <table ref={table} className="sheet-table w-full table-fixed text-left text-sm" aria-labelledby="plans-metre-titre">
            <thead className="border-y border-border-subtle text-xs">
              <tr>
                <th scope="col">Plan</th>
                <th scope="col">État</th>
                <th className="w-40 text-center" scope="col">Postes à vérifier</th>
                <th className="w-76 text-right" scope="col">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {displayed.map(({ row, effective, failures, running, attempted }) => {
                const send = row.attempts.find((a) => a.sendAction);
                const title = attempted ? "Relancer ce plan" : "Analyser ce plan";
                const selectionKey = effective ? `job:${effective.id}` : "";
                const review = effective
                  ? planReviewHref({
                      projectId,
                      jobId: effective.id,
                      versionId: effective.versionId,
                      file: effective.anchor,
                      selectionKey,
                      returnQuery: search.toString(),
                    })
                  : null;
                return (
                  <tr key={row.id}>
                    <th scope="row" className="font-normal">
                      <div className="flex items-start gap-2 font-semibold">
                        <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                        <span>{row.name}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        {sheet.planSetId && <Button variant="link" size="xs" className="font-medium"
                          aria-label={`Bâtiment et niveau de ${row.name}`} leftIcon={<MapPin aria-hidden />}
                          onClick={() => setLocating(row)}>Bâtiment et niveau</Button>}
                        {row.attempts.length > 0 && (
                          <details className="open:w-full">
                            <summary>Tentatives ({row.attempts.length})</summary>
                            <ol className="divide-y">
                              {row.attempts.map((a) => (
                                <AttemptDetails key={a.id} projectId={projectId} viewerKey={viewerKey} attempt={a} />
                              ))}
                            </ol>
                          </details>
                        )}
                      </div>
                    </th>
                    <td className="space-y-1 text-xs text-muted-foreground [&>span]:flex">
                      {running && <Badge variant="info" dot>En cours</Badge>}
                      {failures.length > 0 && (
                        <p className="font-medium text-danger">
                          Échoué {failures.length} fois · {failures[0].reason}
                        </p>
                      )}
                      {effective ? (
                        <Badge variant="success" dot>Analysé le {when(effective.endedAt ?? effective.createdAt)}</Badge>
                      ) : (
                        !failures.length && !running && !row.uncertainCoverage && <Badge>Jamais analysé</Badge>
                      )}
                      {row.uncertainCoverage && <p>Couverture des anciennes lectures inconnue</p>}
                      {effective?.revision && sheet.revision && sheet.revision > effective.revision && (
                        <p>Réglages modifiés depuis cette analyse</p>
                      )}
                    </td>
                    <td className="text-center">
                      <span aria-hidden className="mr-2 text-xs text-muted-foreground @[56rem]:hidden">Postes à vérifier</span>
                      {effective && row.pending !== null && row.pending > 0 ? (
                        <Badge variant="info" className="min-w-8 font-semibold tabular-nums">{row.pending}</Badge>
                      ) : (
                        <span className="text-muted-foreground">{effective ? (row.pending ?? "Indéterminé") : "—"}</span>
                      )}
                      {row.proposals.length > 0 && (
                        <details className="mt-1 text-xs open:text-left">
                          <summary>Propositions ({row.proposals.length})</summary>
                          <ul className="divide-y [&>li]:py-2 [&_button]:whitespace-normal">
                            {row.proposals.map((p) => (
                              <PlanReadingProposal
                                key={p.id}
                                projectId={projectId}
                                row={row}
                                proposal={p}
                                refresh={() => {
                                  void mutate((key) => Array.isArray(key) && (
                                    (key[0] === "item-table" && key[1] === viewerKey && key[2] === projectId) ||
                                    (key[0] === "item-history" && key[1] === projectId && key[2] === p.itemId)));
                                  router.refresh();
                                }}
                              />
                            ))}
                          </ul>
                        </details>
                      )}
                    </td>
                    <td>
                      <div className="flex flex-wrap items-center gap-1 @[56rem]:justify-end">
                        {review && effective && (
                          <Link
                            className={buttonVariants({ size: "sm", variant: "outline" })}
                            data-job={effective.id}
                            data-file={effective.anchor?.id}
                            href={review}
                            onClick={(event) => {
                              const progress = readPlanReviewProgress(viewerKey, projectId, selectionKey);
                              if (
                                !effective.anchor && progress?.jobId === effective.id &&
                                !event.metaKey &&
                                !event.ctrlKey &&
                                !event.shiftKey &&
                                !event.altKey
                              ) {
                                event.preventDefault();
                                router.push(
                                  planReviewHref({
                                    projectId,
                                    jobId: effective.id,
                                    versionId: effective.versionId,
                                    file: effective.anchor,
                                    selectionKey,
                                    returnQuery: search.toString(),
                                    itemId: progress.itemId,
                                  }),
                                );
                              }
                            }}
                          >
                            Ouvrir le plan
                          </Link>
                        )}
                        {send && (
                          <IconButton
                            icon={send.sendAction === "redistribute"
                              ? <><Split /><span className={touchLabel}>Redistribuer</span></>
                              : <><Send /><span className={touchLabel}>Envoyer au devis</span></>}
                            label={send.sendAction === "redistribute"
                              ? `Redistribuer les apports de « ${row.name} »`
                              : `Envoyer ce plan au devis : « ${row.name} »`}
                            className={shortcutClass} tooltipClassName="wrap-anywhere"
                            onClick={() =>
                              setSending({
                                jobId: send.id,
                                name: row.name,
                                redistribution: send.sendAction === "redistribute",
                              })
                            }
                          />
                        )}
                        {canLaunchPrepared ? (
                          review || running ? (
                            <IconButton className={shortcutClass} label={title} icon={<><RotateCw /><span className={touchLabel}>Relancer</span></>}
                              onClick={() => setDialog({ openedWith: sheet, rows: [row], title, all: false })} />
                          ) : (
                            <Button variant="outline" size="sm"
                              onClick={() => setDialog({ openedWith: sheet, rows: [row], title, all: false })}>
                              {title}
                            </Button>
                          )
                        ) : (!review && !send && <span className="text-sm text-muted-foreground">
                          {sheet.canPrepare || emptyAction ? "La lecture attend la préparation du métré." : "La lecture est réservée aux membres habilités."}
                        </span>)}
                        {!sheet.handOffered ? null : row.hand?.state === "analysed" && row.hand.job_id ? (
                          <Tooltip>
                            <TooltipTrigger render={<Link
                              aria-label="Mesurer ce plan à la main"
                              className={buttonVariants({ variant: "ghost", size: "icon-sm", className: shortcutClass })}
                              href={review ?? handReviewHref(row.hand.job_id)}
                            />}>
                              <Ruler aria-hidden /><span className={touchLabel}>Mesurer</span>
                            </TooltipTrigger>
                            <TooltipContent>Mesurer ce plan à la main</TooltipContent>
                          </Tooltip>
                        ) : row.hand?.state === "open" ? (
                          <HandAnalysisOpenControl
                            projectId={projectId}
                            className="max-w-full whitespace-normal"
                            plan={row.hand}
                            onOpened={({ jobId }) => router.push(handReviewHref(jobId))}
                          />
                        ) : (
                          <span>
                            <Button variant="link" size="sm" className="whitespace-normal" disabled>
                              Mesurer ce plan à la main
                            </Button>
                            <span className="block text-xs">
                              {row.hand?.reason ?? "Mesure à la main indisponible pour ce plan."}
                            </span>
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {locating && sheet.planSetId && (
        <TakeoffPlanLocationDialog open setId={sheet.planSetId} fileId={locating.id} documentName={locating.name}
          onOpenChange={(open) => { if (!open) setLocating(null); }} onSaved={() => router.refresh()} />
      )}
      {sending && (
        <TakeoffItemSendDialog
          open
          jobId={sending.jobId}
          planName={sending.name}
          viewerKey={viewerKey}
          redistributionOnly={sending.redistribution}
          onOpenChange={(open) => {
            if (!open) setSending(null);
          }}
          onSent={() => router.refresh()}
        />
      )}
      {dialog && (
        <PlanReadingDialog
          {...dialog}
          projectId={projectId}
          sheet={sheet}
          onClose={closeReading}
          onDone={(message) => {
            closeReading();
            setNotice(message);
            router.refresh();
          }}
        />
      )}
    </section>
  );
}
